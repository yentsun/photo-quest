/**
 * @file Chooses which servers the connect screen lists.
 *
 * Probed addresses are only surfaced when a real Photo Quest server answered,
 * except for saved connections: those stay listed (with an offline state) so a
 * previously used server can be retried. In the native app the bundled UI host
 * and the server's own `localhost` address are meaningless from the phone, so
 * unreachable loopback entries are never shown.
 */

import { normalizeServerUrl, isLoopbackServerUrl } from '../services/serverPool.js';

/**
 * @typedef {Object} ProbedServer
 * @property {string} url - Candidate base URL that was probed.
 * @property {Object|null} net - Validated `/network` payload, or null when unreachable.
 *
 * @typedef {Object} ConnectCandidate
 * @property {string} url - Normalized base origin with trailing slash.
 * @property {boolean} reachable - Whether a Photo Quest server answered on this probe.
 */

/**
 * @param {Object} options
 * @param {ProbedServer[]} [options.probed] - Probed candidate addresses.
 * @param {string[]} [options.known] - Saved server addresses.
 * @param {boolean} [options.native] - True inside the Capacitor app shell.
 * @returns {ConnectCandidate[]} Deduped candidates, reachable first.
 */
export function selectConnectCandidates({ probed = [], known = [], native = false } = {}) {
  const knownSet = new Set();
  for (const value of known) {
    const url = normalizeServerUrl(value);
    if (url) knownSet.add(url);
  }

  const byUrl = new Map();
  const add = (url, reachable) => {
    const normalized = normalizeServerUrl(url);
    if (!normalized) return;
    const existing = byUrl.get(normalized);
    if (existing) {
      existing.reachable = existing.reachable || reachable;
      return;
    }
    byUrl.set(normalized, { url: normalized, reachable });
  };

  for (const entry of probed) {
    const url = normalizeServerUrl(entry?.url);
    if (!url) continue;
    if (entry.net) {
      add(url, true);
      continue;
    }
    if (!knownSet.has(url)) continue;
    if (native && isLoopbackServerUrl(url)) continue;
    add(url, false);
  }

  for (const url of knownSet) {
    if (byUrl.has(url)) continue;
    if (native && isLoopbackServerUrl(url)) continue;
    add(url, false);
  }

  return [...byUrl.values()].sort((a, b) => Number(b.reachable) - Number(a.reachable));
}
