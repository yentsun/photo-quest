/**
 * @file Pure helpers for client-side preview thumbnails.
 *
 * Kept free of browser APIs so they can be unit-tested in Node (the
 * generation and caching live in `services/thumbnail.js`).
 */

/** Default preview width in CSS pixels; matches the retired server resize. */
export const THUMB_WIDTH = 400;

/**
 * Deterministic cache key for one preview.
 *
 * The server origin is part of the key because the same browser profile can
 * point at a different Photo Quest server (Connections screen), whose media
 * ids are unrelated to this one's. `time` distinguishes a custom video frame
 * from the first frame; `null` and `0` stay distinct because the server used
 * to treat an explicit `?time=0` differently from no time at all.
 *
 * @param {number|string} id
 * @param {number|null} [time]
 * @param {string} [base] - API base origin ('' for same-origin).
 * @returns {string}
 */
export function thumbCacheKey(id, time = null, base = '') {
  const frame = time == null ? '' : `_${Number(time)}`;
  return `${base || 'same-origin'}:${Number(id)}${frame}`;
}

/**
 * Scale a source frame down to `maxWidth`, preserving aspect ratio and never
 * enlarging a smaller source.
 *
 * @param {number} width
 * @param {number} height
 * @param {number} [maxWidth]
 * @returns {{ width: number, height: number }}
 */
export function thumbDimensions(width, height, maxWidth = THUMB_WIDTH) {
  if (!(width > 0) || !(height > 0)) return { width: 1, height: 1 };
  if (width <= maxWidth) return { width: Math.round(width), height: Math.round(height) };
  return {
    width: maxWidth,
    height: Math.max(1, Math.round((height * maxWidth) / width)),
  };
}

/**
 * Whether `key` belongs to the given media id (`<base>:<id>` or
 * `<base>:<id>_<time>`), without confusing id 1 with id 10.
 *
 * @param {string} key
 * @param {number|string} id
 * @returns {boolean}
 */
export function thumbKeyMatchesId(key, id) {
  const tail = String(key).slice(String(key).lastIndexOf(':') + 1);
  return tail === String(Number(id)) || tail.startsWith(`${Number(id)}_`);
}

/**
 * The frame time to capture for a media item, or null for the first frame.
 * Only videos carry a custom frame; images ignore `thumbnail_time`.
 *
 * @param {{ type?: string, thumbnail_time?: number|null }|null|undefined} media
 * @returns {number|null}
 */
export function thumbTimeForMedia(media) {
  if (!media) return null;
  const isImage = media.type === 'image';
  if (isImage || media.thumbnail_time == null) return null;
  const time = Number(media.thumbnail_time);
  return Number.isFinite(time) && time >= 0 ? time : null;
}
