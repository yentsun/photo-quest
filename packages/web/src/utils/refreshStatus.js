/**
 * @file Persistence for the last library Refresh outcome.
 *
 * A Refresh is a client-driven loop over folders, and the server keeps no
 * record that a full pass finished. Keeping the summary locally lets the
 * Folders header show the outcome after a reload — or the next day — so a
 * refresh started before logging off can be confirmed.
 */

const STORAGE_KEY = 'photo-quest:last-refresh';

export function saveLastRefresh(summary) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(summary));
  } catch { /* Private mode or quota: the in-memory copy still renders. */ }
}

export function loadLastRefresh() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return typeof parsed?.finishedAt === 'number' ? parsed : null;
  } catch {
    return null;
  }
}

export function formatRefreshAge(finishedAt, now = Date.now()) {
  const seconds = Math.max(0, Math.floor((now - finishedAt) / 1000));
  if (seconds < 60) return 'just now';
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  return new Date(finishedAt).toLocaleDateString();
}
