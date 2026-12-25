/**
 * @file Tests for the local date/name sort used by Folder page and viewer lists.
 */

import test from 'node:test';
import { applySort } from '../src/utils/mediaSort.js';

test('mediaSort', async (t) => {
  await t.test('date sort keeps an empty date_taken ahead of dated rows like SQLite COALESCE', (t) => {
    const items = [
      { id: 1, title: 'b', path: '/a/row1.jpg', date_taken: '', created_at: '2026-10-19 08:00:00' },
      { id: 2, title: 'd', path: '/a/row2.jpg', date_taken: '2026-10-18T10:00:00.000Z', created_at: '2026-10-19 08:00:00' },
      { id: 3, title: 'c', path: '/a/row0.jpg', date_taken: '2026-10-20T10:00:00.000Z', created_at: '2026-10-19 08:00:00' },
    ];
    const sorted = applySort(items, 'date');
    t.assert.deepStrictEqual(sorted.map(m => m.id), [3, 2, 1]);
  });

  await t.test('date sort falls back to created_at only when date_taken is null', (t) => {
    const items = [
      { id: 1, title: 'old', path: '/a/old.jpg', date_taken: null, created_at: '2026-10-17 08:00:00' },
      { id: 2, title: 'newer', path: '/a/new.jpg', date_taken: null, created_at: '2026-10-19 08:00:00' },
    ];
    const sorted = applySort(items, 'date');
    t.assert.deepStrictEqual(sorted.map(m => m.id), [2, 1]);
  });

  await t.test('date sort breaks ties by reverse path order', (t) => {
    const items = [
      { id: 1, title: 'x', path: '/a/b.jpg', date_taken: '2026-10-19T10:00:00.000Z' },
      { id: 2, title: 'y', path: '/a/c.jpg', date_taken: '2026-10-19T10:00:00.000Z' },
    ];
    const sorted = applySort(items, 'date');
    t.assert.deepStrictEqual(sorted.map(m => m.id), [2, 1]);
  });

  await t.test('filename sort is natural and case-insensitive', (t) => {
    const items = [
      { id: 1, title: 'IMG_10' },
      { id: 2, title: 'img_2' },
    ];
    const sorted = applySort(items, 'filename');
    t.assert.deepStrictEqual(sorted.map(m => m.id), [2, 1]);
  });
});
