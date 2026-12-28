/**
 * @file Tests for choosing which servers the connect screen lists.
 */

import test from 'node:test';
import { selectConnectCandidates } from '../src/utils/connectCandidates.js';

const NET = { port: 7837, local: 'http://localhost:7837', canonical: 'http://192.168.1.50:7837' };

test('selectConnectCandidates', async (t) => {
  await t.test('hides unreachable loopback hints in the native app', (t) => {
    const result = selectConnectCandidates({
      native: true,
      known: [],
      probed: [{ url: 'http://localhost:7837/', net: null }],
    });
    t.assert.deepStrictEqual(result, []);
  });

  await t.test('lists saved servers offline but drops unreachable loopback saved entries in native', (t) => {
    const result = selectConnectCandidates({
      native: true,
      known: ['http://localhost:7837/', 'http://192.168.1.50:7837/'],
      probed: [
        { url: 'http://localhost:7837/', net: null },
        { url: 'http://192.168.1.50:7837/', net: null },
      ],
    });
    t.assert.deepStrictEqual(result, [
      { url: 'http://192.168.1.50:7837/', reachable: false },
    ]);
  });

  await t.test('puts reachable servers first and reaches reachable loopback via adb reverse', (t) => {
    const result = selectConnectCandidates({
      native: true,
      known: ['http://192.168.1.60:7837/'],
      probed: [
        { url: 'http://192.168.1.50:7837/', net: NET },
        { url: 'http://192.168.1.60:7837/', net: null },
        { url: 'http://localhost:7837/', net: NET },
      ],
    });
    t.assert.deepStrictEqual(result, [
      { url: 'http://192.168.1.50:7837/', reachable: true },
      { url: 'http://localhost:7837/', reachable: true },
      { url: 'http://192.168.1.60:7837/', reachable: false },
    ]);
  });

  await t.test('keeps the page origin reachable and saved servers offline outside native', (t) => {
    const result = selectConnectCandidates({
      native: false,
      known: ['http://192.168.1.60:7837/'],
      probed: [
        { url: 'http://192.168.1.49:7837/', net: NET },
        { url: 'http://192.168.1.60:7837/', net: null },
        { url: 'http://localhost:7837/', net: null },
      ],
    });
    t.assert.deepStrictEqual(result, [
      { url: 'http://192.168.1.49:7837/', reachable: true },
      { url: 'http://192.168.1.60:7837/', reachable: false },
    ]);
  });

  await t.test('dedupes and normalizes URLs', (t) => {
    const result = selectConnectCandidates({
      native: true,
      known: [],
      probed: [
        { url: 'http://192.168.1.50:7837/media', net: NET },
        { url: 'http://192.168.1.50:7837/', net: null },
      ],
    });
    t.assert.deepStrictEqual(result, [
      { url: 'http://192.168.1.50:7837/', reachable: true },
    ]);
  });
});
