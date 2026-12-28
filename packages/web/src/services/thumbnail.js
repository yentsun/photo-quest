/**
 * @file Client-side preview thumbnail generation and IndexedDB cache.
 *
 * Thumbnails are rendered in the browser from media the API already serves —
 * `/image/:id` for images (EXIF-rotated by the server) and `/stream/:id` for
 * videos — and cached as Blobs in the `thumbs` store of the shared
 * `media-browser` IndexedDB database (see services/idb.js). Nothing is written
 * to the server disk.
 *
 * The generator is bounded by a small semaphore: many grids mount at once and
 * video frame extraction is CPU-bound.
 */

import { apiRoutes } from '@photo-quest/shared';
import { getApiBase, resolveApiUrl } from '../config/apiBase.js';
import {
  thumbCacheKey,
  thumbDimensions,
  thumbKeyMatchesId,
  thumbTimeForMedia,
} from '../utils/thumbnail.js';
import {
  idbGetThumb,
  idbPutThumb,
  idbDeleteThumbsWhere,
} from './idb.js';

/** Maximum parallel decodes. */
const MAX_GENERATORS = 3;

/**
 * Upper bound on a single preview job. `extractVideoFrame` waits on media
 * events (`loadeddata` / `seeked`) that never fire for a codec the browser
 * cannot decode or a server that ignores Range requests; without this bound
 * one stalled job would hold a semaphore slot forever and block every later
 * preview.
 */
const GENERATOR_TIMEOUT_MS = 8000;

let activeGenerators = 0;
const queue = [];
const inFlight = new Map();
const objectUrls = new Map();

/** Run a generator job through the bounded semaphore, bounded by a timeout. */
function enqueue(fn) {
  return new Promise((resolve, reject) => {
    const run = () => {
      let settled = false;
      const finish = (ok, value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        activeGenerators--;
        next();
        if (ok) resolve(value);
        else reject(value);
      };
      const timer = setTimeout(
        () => finish(false, new Error('Preview generation timed out')),
        GENERATOR_TIMEOUT_MS,
      );
      activeGenerators++;
      fn().then(
        (result) => finish(true, result),
        (err) => finish(false, err),
      ).catch((err) => finish(false, err));
    };
    const next = () => {
      if (queue.length > 0) queue.shift()();
    };
    if (activeGenerators < MAX_GENERATORS) run();
    else queue.push(run);
  });
}

/** Canvas-encode helper (async in modern browsers; fallback for older ones). */
function canvasToBlob(canvas) {
  return new Promise((resolve) => {
    if (canvas.toBlob) {
      canvas.toBlob((blob) => resolve(blob), 'image/jpeg', 0.82);
    } else {
      const data = canvas.toDataURL('image/jpeg', 0.82);
      const bytes = atob(data.split(',')[1]);
      const buffer = new Uint8Array(bytes.length);
      for (let i = 0; i < bytes.length; i++) buffer[i] = bytes.charCodeAt(i);
      resolve(new Blob([buffer], { type: 'image/jpeg' }));
    }
  });
}

/** Draw a loaded image/video frame into a downscaled canvas and encode it. */
async function frameToBlob(source, width, height) {
  const size = thumbDimensions(width, height);
  const canvas = document.createElement('canvas');
  canvas.width = size.width;
  canvas.height = size.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas is unavailable');
  ctx.drawImage(source, 0, 0, size.width, size.height);
  const blob = await canvasToBlob(canvas);
  if (!blob) throw new Error('Could not encode preview');
  return blob;
}

/** Load an image URL and return its decoded element. */
function loadImage(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    /* Cross-origin servers allow CORS; the attribute is only needed then. */
    if (getApiBase()) img.crossOrigin = 'anonymous';
    img.decoding = 'async';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Image could not be loaded'));
    img.src = url;
  });
}

/** Seek a hidden video element to `time` and capture that frame. */
async function extractVideoFrame(url, time) {
  const video = document.createElement('video');
  video.preload = 'auto';
  video.muted = true;
  video.playsInline = true;
  if (getApiBase()) video.crossOrigin = 'anonymous';

  try {
    await new Promise((resolve, reject) => {
      let metadataSeen = false;
      let finished = false;

      const cleanup = () => {
        video.removeEventListener('loadedmetadata', onMetadata);
        video.removeEventListener('loadeddata', onData);
        video.removeEventListener('seeked', onSeeked);
        video.removeEventListener('error', onError);
        video.removeEventListener('abort', onError);
      };

      const finish = (err) => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        cleanup();
        if (err) reject(err);
        else resolve();
      };

      const onError = () => finish(new Error('Video could not be decoded'));

      /* No custom frame: the first decoded frame is the preview. */
      const onData = () => {
        if (time != null) return;
        finish();
      };

      const onMetadata = () => {
        metadataSeen = true;
        if (time == null) return;
        const duration = video.duration;
        const target = Number.isFinite(duration) && duration > 0
          ? Math.min(Math.max(0, time), Math.max(0, duration - 0.05))
          : Math.max(0, time);
        try {
          video.currentTime = target;
        } catch {
          finish(new Error('Video could not seek'));
        }
      };

      const onSeeked = () => {
        if (video.readyState < 2) return;
        finish();
      };

      const timer = setTimeout(
        () => finish(new Error('Video preview timed out')),
        GENERATOR_TIMEOUT_MS,
      );

      video.addEventListener('loadedmetadata', onMetadata);
      video.addEventListener('loadeddata', onData);
      video.addEventListener('seeked', onSeeked);
      video.addEventListener('error', onError);
      video.addEventListener('abort', onError);
      /* Cached metadata can arrive before listeners are attached. */
      if (video.readyState >= 1 && !metadataSeen) onMetadata();

      video.src = url;
      video.load();
    });

    if (!video.videoWidth || !video.videoHeight) throw new Error('Video has no frame');
    return await frameToBlob(video, video.videoWidth, video.videoHeight);
  } finally {
    video.removeAttribute('src');
    video.load();
  }
}

/** Cached object URL for a blob, created once per page session. */
function urlFor(key, blob) {
  let url = objectUrls.get(key);
  if (!url) {
    url = URL.createObjectURL(blob);
    objectUrls.set(key, url);
  }
  return url;
}

/**
 * Resolve a preview for one media item.
 *
 * Cached blobs are returned without any network work. On a miss, the source is
 * fetched from the API, decoded and downscaled to the preview size, then
 * persisted in IndexedDB. Concurrent requests for the same key share one job.
 *
 * @param {{ id: number|string, type?: string, thumbnail_time?: number|null }} media
 * @returns {Promise<{ blob: Blob, url: string }>}
 */
export async function getThumbnail(media) {
  const id = Number(media.id);
  if (!id) throw new Error('Media id is required');
  const isImage = media.type === 'image';
  const time = thumbTimeForMedia(media);
  const key = thumbCacheKey(id, time, getApiBase());

  const cached = await idbGetThumb(key);
  if (cached) return { blob: cached, url: urlFor(key, cached) };

  let pending = inFlight.get(key);
  if (!pending) {
    pending = enqueue(async () => {
      const sourceUrl = resolveApiUrl(
        isImage ? apiRoutes.image.replace(':id', id) : apiRoutes.stream.replace(':id', id),
      );
      let blob;
      if (isImage) {
        const img = await loadImage(sourceUrl);
        blob = await frameToBlob(img, img.naturalWidth, img.naturalHeight);
      } else {
        blob = await extractVideoFrame(sourceUrl, time);
      }
      await idbPutThumb(key, blob);
      return blob;
    }).finally(() => inFlight.delete(key));
    inFlight.set(key, pending);
  }

  const blob = await pending;
  return { blob, url: urlFor(key, blob) };
}

/** Drop every cached frame for a media id (e.g. after delete or merge). */
export async function evictThumbnails(ids = []) {
  const wanted = ids.map(Number).filter(Number.isFinite);
  if (wanted.length === 0) return;
  await idbDeleteThumbsWhere((key) => wanted.some((id) => thumbKeyMatchesId(key, id)));
  for (const [key, url] of objectUrls) {
    if (wanted.some((id) => thumbKeyMatchesId(key, id))) {
      try { URL.revokeObjectURL(url); } catch { /* ignore */ }
      objectUrls.delete(key);
    }
  }
}

/** Release session object URLs without touching IndexedDB (clean cache UI). */
export function releaseThumbnailUrls() {
  for (const url of objectUrls.values()) {
    try { URL.revokeObjectURL(url); } catch { /* ignore */ }
  }
  objectUrls.clear();
}
