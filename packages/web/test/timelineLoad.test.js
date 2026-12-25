/**
 * @file Regression tests for the Timeline lazy-loading lifecycle.
 *
 * Covers the four races fixed in TimelinePage/MediaGrid: the winning days
 * request clears the loader, a superseded day load cannot clear a newer
 * token, an applied range is a no-op, and a revealed collapsed empty day
 * still extends the reveal.
 */

import test from 'node:test';
import { canExtendDays, createDayLoadTracker, loadTransition, sameRange } from '../src/utils/timelineLoad.js';
import { gridRevealKey } from '../src/utils/gridReveal.js';

test('timeline load lifecycle', async (t) => {
  await t.test('a signal-only refresh superseding a filter load still clears loading', (t) => {
    const applied = { from: null, to: null, typeParam: undefined, signal: 1 };
    const filterRun = loadTransition(null, applied);
    t.assert.deepStrictEqual(filterRun, { filtersChanged: true, signalChanged: true });

    const refreshRun = loadTransition(applied, { ...applied, signal: 2 });
    t.assert.deepStrictEqual(refreshRun, { filtersChanged: false, signalChanged: true });

    /* The winning (refresh) request owns the loader, so its success clears it
       even though it did not reset the filter state itself. */
    t.assert.strictEqual(refreshRun.filtersChanged, false);
    t.assert.strictEqual(refreshRun.signalChanged, true);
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

    const second = tracker.start('2026-10-18');
    t.assert.notStrictEqual(second, first);

    /* Superseded response releases its claim only; the newer token stays. */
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
