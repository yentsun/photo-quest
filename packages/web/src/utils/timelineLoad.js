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
 */
export function createDayLoadTracker() {
  const tokens = new Map();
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

/**
 * Issue the next days request id. `isCurrent(id)` reports whether that id is
 * still the latest one, so a superseded response can be ignored.
 */
export function createRequestGate() {
  let latest = 0;
  return {
    next() {
      latest += 1;
      return latest;
    },
    current() { return latest; },
    isCurrent(requestId) { return requestId === latest; },
  };
}

/**
 * Apply a settled days request to the timeline's visible state.
 *
 * `state` carries the flags captured when the request was issued (`filtersChanged`,
 * `daysLoaded`, `mounted`) and the outcome (`rows` or `errorMessage`). Returns
 * the fields the caller should commit, `null` when the request is stale or
 * unmounted, and only `{ loading: false }` when a background refresh failure
 * must not replace loaded content.
 *
 * @param {{ mounted: boolean, isCurrent: boolean, filtersChanged: boolean, daysLoaded: boolean, rows?: Object[], errorMessage?: string }} state
 * @returns {{ loading?: boolean, error?: string|null, days?: Object[], loaded?: boolean } | null}
 */
export function settleDaysRequest({ mounted, isCurrent, filtersChanged, daysLoaded, rows, errorMessage }) {
  if (!mounted || !isCurrent) return null;

  if (errorMessage !== undefined) {
    /* An error replaces whatever is on screen, so only surface it when the
       current filters have no loaded result yet or the user changed them. */
    return filtersChanged || !daysLoaded
      ? { loading: false, error: errorMessage }
      : { loading: false };
  }

  return {
    loaded: true,
    days: (rows ?? []).map(row => ({ key: row.day, count: row.count })),
    error: null,
    loading: false,
  };
}
