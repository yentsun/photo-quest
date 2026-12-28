/**
 * @file Client-side sorting for Folder page and viewer navigation lists.
 *
 * Sorts filename by title and date by
 * `COALESCE(date_taken, created_at) DESC, path DESC`. `??` keeps an empty
 * `date_taken` as `''` instead of falling back to `created_at`, matching
 * SQLite COALESCE (and `idbGetMedia` / `dayKeyForMedia`) for the date sort.
 */

function byName(a, b) {
  return a.title.localeCompare(b.title, undefined, { numeric: true, sensitivity: 'base' });
}

export function applySort(items, sort = 'filename') {
  let result;
  if (sort === 'filename') {
    result = items.slice().sort(byName);
  } else {
    result = items.slice().sort((a, b) => {
      const aDate = a.date_taken ?? a.created_at ?? '';
      const bDate = b.date_taken ?? b.created_at ?? '';
      const dateCompare = bDate.localeCompare(aDate);
      if (dateCompare !== 0) return dateCompare;
      const pathA = a.path || '', pathB = b.path || '';
      return pathB.localeCompare(pathA);
    });
  }
  const coverIdx = result.findIndex(m => /cover/i.test(m.title));
  if (coverIdx > 0) result.unshift(result.splice(coverIdx, 1)[0]);
  return result;
}
