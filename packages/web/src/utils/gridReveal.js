/**
 * @file Reveal-sentinel keys for MediaGrid.
 *
 * The page sentinel observer is re-armed when its dependencies change. Both
 * the item count and the section count must be included: a revealed collapsed
 * or sparse day adds a section without adding items, and an observer that
 * stays inside the viewport margin never fires again.
 */

export function gridRevealKey(groups) {
  const itemCount = groups.reduce((sum, group) => sum + (group.items?.length ?? 0), 0);
  return { itemCount, sectionCount: groups.length };
}
