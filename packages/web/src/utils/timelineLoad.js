/**
 * @file Pure load-state helpers for the Timeline page.
 *
 * The timeline fetches day totals on filter changes and data-change signals,
 * and fetches each day's items independently. The bookkeeping that decides
 * whether a request runs, wins a race, or may reveal more days lives here so
 * it can be tested with `node --test` without a React or DOM harness.
 */

/** Whether two date ranges describe the same applied range (`null` for unset). */
export function sameRange(next, applied) {
  return (next?.start ?? null) === (applied?.start ?? null)
    && (next?.end ?? null) === (applied?.end ?? null);
}

/**
 * Compare the timeline's current filters against the last request.
 *
 * @param {{ from: string|null, to: string|null, typeParam?: string, signal: number }|null} previous
 * @param {{ from: string|null, to: string|null, typeParam?: string, signal: number }} current
 * @returns {{ filtersChanged: boolean, signalChanged: boolean }}
 */
export function loadTransition(previous, current) {
  const filtersChanged = !previous
    || previous.from !== current.from
    || previous.to !== current.to
    || previous.typeParam !== current.typeParam;
  const signalChanged = !previous || previous.signal !== current.signal;
  return { filtersChanged, signalChanged };
}

/**
 * Per-day loading tokens. A newer request for the same day owns a different
 * token, so a superseded response can still release its own claim without
 * clearing the flag of the request that replaced it.
 *
 * @param {Map<string, Object>} [initial]
 */
export function createDayLoadTracker(initial = new Map()) {
  const tokens = initial;
  return {
    has(key) { return tokens.has(key); },
    start(key) {
      const token = {};
      tokens.set(key, token);
      return token;
    },
    /* True when this request still owns the day's loading flag (and released it). */
    finish(key, token) {
      if (tokens.get(key) !== token) return false;
      tokens.delete(key);
      return true;
    },
    clear() { tokens.clear(); },
    keys() { return [...tokens.keys()]; },
  };
}

/**
 * Whether the page sentinel may reveal another day. Revealing a sparse or
 * collapsed day that has no loaded items must still continue the reveal, so
 * the last visible section only blocks extension when it has neither items
 * nor a collapsed state to represent it.
 *
 * @param {{ visibleDayCount: number, dayCount: number, lastSection?: { items?: Object[], collapsed?: boolean } }} state
 */
export function canExtendDays({ visibleDayCount, dayCount, lastSection }) {
  return visibleDayCount < dayCount
    && Boolean(lastSection)
    && ((lastSection.items?.length ?? 0) > 0 || Boolean(lastSection.collapsed));
}
