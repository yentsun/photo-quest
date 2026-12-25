/**
 * @file Regression tests for the Timeline lazy-loading lifecycle.
 *
 * Covers the four races fixed in TimelinePage/MediaGrid: the winning days
 * request clears the loader, a superseded day load cannot clear a newer
 * token, an applied range is a no-op, and a revealed collapsed empty day
 * still extends the reveal.
 */

import test from 'node:test';
import {
  canExtendDays,
  createDayLoadTracker,
  createRequestGate,
  loadTransition,
  sameRange,
  settleDaysRequest,
} from '../src/utils/timelineLoad.js';
import { gridRevealKey } from '../src/utils/gridReveal.js';

test('timeline load lifecycle', async (t) => {
  await t.test('a signal-only refresh superseding a filter load still ends with loading false', (t) => {
    const applied = { from: null, to: null, typeParam: undefined, signal: 1 };
    const gate = createRequestGate();

    /* Filter change: the effect resets the page to the loader and starts request 1. */
    const filterRun = loadTransition(null, applied);
    t.assert.deepStrictEqual(filterRun, { filtersChanged: true, signalChanged: true });
    const filterId = gate.next();
    t.assert.strictEqual(filterRun.filtersChanged, true);

    /* A signal-only refresh supersedes it while the filter request is in flight. */
    const refreshRun = loadTransition(applied, { ...applied, signal: 2 });
    t.assert.deepStrictEqual(refreshRun, { filtersChanged: false, signalChanged: true });
    const refreshId = gate.next();
    t.assert.strictEqual(gate.isCurrent(filterId), false);
    t.assert.strictEqual(gate.isCurrent(refreshId), true);

    /* The superseded filter response is ignored entirely. */
    t.assert.strictEqual(settleDaysRequest({
      mounted: true,
      isCurrent: gate.isCurrent(filterId),
      filtersChanged: filterRun.filtersChanged,
      daysLoaded: false,
      rows: [],
    }), null);

    /* The winning refresh clears the loader even though it changed no filter. */
    const settled = settleDaysRequest({
      mounted: true,
      isCurrent: gate.isCurrent(refreshId),
      filtersChanged: refreshRun.filtersChanged,
      daysLoaded: false,
      rows: [{ day: '2026-10-18', count: 2 }],
    });
    t.assert.strictEqual(settled.loading, false);
    t.assert.strictEqual(settled.error, null);
    t.assert.strictEqual(settled.loaded, true);
    t.assert.deepStrictEqual(settled.days, [{ key: '2026-10-18', count: 2 }]);
  });

  await t.test('a background refresh failure keeps loaded content and clears the loader', (t) => {
    const gate = createRequestGate();
    const id = gate.next();
    const settled = settleDaysRequest({
      mounted: true,
      isCurrent: gate.isCurrent(id),
      filtersChanged: false,
      daysLoaded: true,
      errorMessage: 'network down',
    });
    t.assert.deepStrictEqual(settled, { loading: false });
  });

  await t.test('a filter change surfaces its failure', (t) => {
    const gate = createRequestGate();
    const id = gate.next();
    const settled = settleDaysRequest({
      mounted: true,
      isCurrent: gate.isCurrent(id),
      filtersChanged: true,
      daysLoaded: false,
      errorMessage: 'network down',
    });
    t.assert.deepStrictEqual(settled, { loading: false, error: 'network down' });
  });

  await t.test('unchanged filters and signal skip the request', (t) => {
    const previous = { from: '2026-10-01', to: '2026-10-18', typeParam: 'image', signal: 3 };
    t.assert.deepStrictEqual(
      loadTransition(previous, { ...previous }),
      { filtersChanged: false, signalChanged: false },
    );
  });

  await t.test('a superseded day load does not clear a newer load token', (t) => {
    const tracker = createDayLoadTracker();
    const first = tracker.start('2026-10-18');
    t.assert.strictEqual(tracker.has('2026-10-18'), true);

    /* The component only creates a second owner after the filter reset clears
       the map; the old response then finishes against the new token. */
    tracker.clear();
    const second = tracker.start('2026-10-18');
    t.assert.notStrictEqual(second, first);

    t.assert.strictEqual(tracker.finish('2026-10-18', first), false);
    t.assert.strictEqual(tracker.has('2026-10-18'), true);

    t.assert.strictEqual(tracker.finish('2026-10-18', second), true);
    t.assert.strictEqual(tracker.has('2026-10-18'), false);
  });

  await t.test('a filter reset clears pending day tokens so days can load again', (t) => {
    const tracker = createDayLoadTracker();
    tracker.start('2026-10-18');
    tracker.clear();
    t.assert.deepStrictEqual(tracker.keys(), []);
    t.assert.strictEqual(tracker.has('2026-10-18'), false);
  });

  await t.test('a range equal to the applied range is a no-op', (t) => {
    t.assert.strictEqual(sameRange({ start: '2026-10-01', end: '2026-10-18' }, { start: '2026-10-01', end: '2026-10-18' }), true);
    t.assert.strictEqual(sameRange({ start: null, end: null }, { start: null, end: null }), true);
    t.assert.strictEqual(sameRange(undefined, { start: null, end: null }), true);
    t.assert.strictEqual(sameRange({ start: '2026-10-01', end: '2026-10-19' }, { start: '2026-10-01', end: '2026-10-18' }), false);
  });

  await t.test('visibleDayCount extends past a collapsed day with no loaded items', (t) => {
    const collapsedEmpty = { visibleDayCount: 1, dayCount: 3, lastSection: { items: [], collapsed: true } };
    t.assert.strictEqual(canExtendDays(collapsedEmpty), true);

    const emptyOpen = { visibleDayCount: 1, dayCount: 3, lastSection: { items: [], collapsed: false } };
    t.assert.strictEqual(canExtendDays(emptyOpen), false);

    const loaded = { visibleDayCount: 1, dayCount: 3, lastSection: { items: [{ id: 1 }], collapsed: false } };
    t.assert.strictEqual(canExtendDays(loaded), true);

    const allVisible = { visibleDayCount: 3, dayCount: 3, lastSection: { items: [{ id: 1 }], collapsed: false } };
    t.assert.strictEqual(canExtendDays(allVisible), false);
  });

  await t.test('sentinel reveal key changes when a collapsed empty day adds a section', (t) => {
    const before = gridRevealKey([{ key: '2026-10-18', items: [{ id: 1 }] }]);
    const after = gridRevealKey([
      { key: '2026-10-18', items: [{ id: 1 }], collapsed: false },
      { key: '2026-10-17', items: [], collapsed: true },
    ]);

    /* Item count is unchanged, so the section count must drive the re-arm. */
    t.assert.strictEqual(after.itemCount, before.itemCount);
    t.assert.notStrictEqual(after.sectionCount, before.sectionCount);
  });
});
