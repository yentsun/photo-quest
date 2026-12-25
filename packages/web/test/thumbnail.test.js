/**
 * @file Tests for the pure client-side thumbnail helpers (issue #71).
 */

import test from 'node:test';
import {
  THUMB_WIDTH,
  thumbCacheKey,
  thumbDimensions,
  thumbKeyMatchesId,
  thumbTimeForMedia,
} from '../src/utils/thumbnail.js';

test('thumbnail helpers', async (t) => {
  await t.test('thumbDimensions caps width and preserves aspect ratio', (t) => {
    t.assert.deepStrictEqual(thumbDimensions(4000, 3000), {
      width: THUMB_WIDTH,
      height: (3000 * THUMB_WIDTH) / 4000,
    });
  });

  await t.test('thumbDimensions never enlarges a smaller source', (t) => {
    t.assert.deepStrictEqual(thumbDimensions(320, 240), { width: 320, height: 240 });
  });

  await t.test('thumbDimensions degrades invalid sizes to 1x1', (t) => {
    t.assert.deepStrictEqual(thumbDimensions(0, 0), { width: 1, height: 1 });
    t.assert.deepStrictEqual(thumbDimensions(NaN, 100), { width: 1, height: 1 });
  });

  await t.test('thumbCacheKey separates frame times and servers', (t) => {
    t.assert.notStrictEqual(thumbCacheKey(7, null, ''), thumbCacheKey(7, 0, ''));
    t.assert.notStrictEqual(thumbCacheKey(7, null, ''), thumbCacheKey(7, null, 'http://lan:7837'));
    t.assert.strictEqual(thumbCacheKey(7, 12.5, ''), thumbCacheKey('7', 12.5, ''));
  });

  await t.test('thumbKeyMatchesId matches only the exact media id', (t) => {
    t.assert.strictEqual(thumbKeyMatchesId('same-origin:1', 1), true);
    t.assert.strictEqual(thumbKeyMatchesId('same-origin:1_12.5', 1), true);
    t.assert.strictEqual(thumbKeyMatchesId('same-origin:10', 1), false);
    t.assert.strictEqual(thumbKeyMatchesId('same-origin:10_12.5', 1), false);
    t.assert.strictEqual(thumbKeyMatchesId('http://lan:7837:2_5', 2), true);
  });

  await t.test('thumbTimeForMedia ignores images and rejects bad times', (t) => {
    t.assert.strictEqual(thumbTimeForMedia(null), null);
    t.assert.strictEqual(thumbTimeForMedia({ type: 'image', thumbnail_time: 5 }), null);
    t.assert.strictEqual(thumbTimeForMedia({ type: 'video' }), null);
    t.assert.strictEqual(thumbTimeForMedia({ type: 'video', thumbnail_time: 12.5 }), 12.5);
    t.assert.strictEqual(thumbTimeForMedia({ type: 'video', thumbnail_time: 0 }), 0);
    t.assert.strictEqual(thumbTimeForMedia({ type: 'video', thumbnail_time: -1 }), null);
  });
});
