/**
 * @file Scan a directory for media files using a database-backed import queue.
 *
 * Kojo op: accessed as `kojo.ops.scanMedia(dirPath)`.
 *
 * Media import uses a db-based queue. Files are discovered and queued
 * individually, progress is reported via SSE, and interrupted imports resume
 * automatically on restart.
 *
 * Two-phase approach:
 *  1. Discovery — walk the directory, insert each file into `import_queue`,
 *     create a `scans` record with the total count.
 *  2. Processing — work through queued items one at a time (hash, dedup,
 *     insert media, create probe job), broadcasting progress via SSE.
 *
 * @param {string} dirPath - Absolute path to the directory to scan.
 * @returns {{ scanId: number, total: number }}
 */

import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';
import { SUPPORTED_EXTENSIONS, IMAGE_EXTENSIONS, MEDIA_TYPE, MEDIA_STATUS, SCAN_STATUS, IMPORT_STATUS, HASH_VERSION } from '@photo-quest/shared';
import { broadcastSse } from '../src/sse.js';
import { DB_PATH } from '../src/db.js';
import { isMediaFile } from '../src/mediaFile.js';
import { computeFileHash } from '../src/fileHash.js';
import { getCaptureDate } from '../src/mediaDate.js';
import { startHashBackfill } from '../src/hashBackfill.js';
import { startHealthScan } from './listFailed.js';

const WORKER_PATH = process.env.SCAN_WORKER_PATH
  || path.join(path.dirname(fileURLToPath(import.meta.url)), '../src/scanWorker.js');

/**
 * Process a single import queue item: hash, dedup, insert media record.
 * Exported for testing.
 */
export async function processOneItem(db, itemId, filePath, logger) {
  const ext = path.extname(filePath).toLowerCase();
  logger.debug(`itemId=${itemId} ext=${ext} path=${filePath}`);

  if (!isMediaFile(filePath)) {
    logger.debug(`unsupported file "${filePath}", marking failed`);
    db.prepare(
      'UPDATE import_queue SET status = ?, error = ? WHERE id = ?'
    ).run(IMPORT_STATUS.FAILED, 'Unsupported file type', itemId);
    return;
  }

  const title = path.basename(filePath, ext);
  const folder = path.dirname(filePath);
  const isImage = IMAGE_EXTENSIONS.includes(ext);
  const mediaType = isImage ? MEDIA_TYPE.IMAGE : MEDIA_TYPE.VIDEO;
  /* Videos are playable as-is (the browser streams the original); transcoding
     is an explicit, on-demand action, so nothing is queued at scan time. */
  const status = MEDIA_STATUS.READY;
  logger.debug(`type=${mediaType} status=${status} title="${title}"`);

  if (!fs.existsSync(filePath)) {
    logger.debug(`file not found on disk, marking failed`);
    db.prepare(
      'UPDATE import_queue SET status = ?, error = ? WHERE id = ?'
    ).run(IMPORT_STATUS.FAILED, 'File not found', itemId);
    return;
  }

  const fileStat = fs.statSync(filePath);
  const dateTaken = await getCaptureDate(filePath, mediaType, fileStat.mtime);

  const existing = db.prepare('SELECT id FROM media WHERE path = ? AND hidden = 0').get(filePath);
  if (existing) {
    logger.debug(`fast-path: already in library as id=${existing.id}, refreshing date_taken`);
    db.prepare('UPDATE media SET date_taken = ? WHERE id = ?').run(dateTaken, existing.id);
    db.prepare('UPDATE import_queue SET status = ? WHERE id = ?').run(IMPORT_STATUS.COMPLETED, itemId);
    return;
  }

  /* Transcode outputs are derived artifacts, not user media. Importing them as
     their own records creates bogus "duplicates" whose removal would delete the
     original record's playable file, so skip any file another record claims as
     its transcoded_path. */
  const derived = db.prepare('SELECT id FROM media WHERE transcoded_path = ?').get(filePath);
  if (derived) {
    logger.debug(`skipping transcode output of media id=${derived.id}: ${filePath}`);
    db.prepare('UPDATE import_queue SET status = ? WHERE id = ?').run(IMPORT_STATUS.COMPLETED, itemId);
    return;
  }

  logger.debug(`computing hash for ${filePath}`);
  const hash = await computeFileHash(filePath);
  logger.debug(`hash=${hash}`);

  db.prepare('INSERT OR IGNORE INTO folders (path) VALUES (?)').run(folder);

  const hidden = db.prepare('SELECT id FROM media WHERE hash = ? AND hidden = 1').get(hash);

  if (hidden) {
    logger.debug(`restoring hidden media id=${hidden.id} with same hash`);
    db.prepare(
      `UPDATE media SET path = ?, folder = ?, hidden = 0, date_taken = ?,
       hash_version = ?, updated_at = datetime('now') WHERE id = ?`
    ).run(filePath, folder, dateTaken, HASH_VERSION, hidden.id);
    logger.debug(`Restored media id=${hidden.id} at ${filePath}`);
  } else {
    const exists = db.prepare('SELECT id FROM media WHERE path = ?').get(filePath);

    if (exists) {
      logger.debug(`path exists with id=${exists.id}, patching hash`);
      db.prepare('UPDATE media SET hash = ?, hash_version = ?, date_taken = ? WHERE path = ? AND (hash IS NULL OR date_taken IS NULL)').run(hash, HASH_VERSION, dateTaken, filePath);
    } else {
      logger.debug(`inserting new media record`);
      const result = db.prepare(
        `INSERT INTO media (path, title, type, folder, status, hash, hash_version, date_taken)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(filePath, title, mediaType, folder, status, hash, HASH_VERSION, dateTaken);
      logger.debug(`inserted media id=${result.lastInsertRowid}`);
    }
  }

  db.prepare(
    'UPDATE import_queue SET status = ? WHERE id = ?'
  ).run(IMPORT_STATUS.COMPLETED, itemId);
  logger.debug(`completed itemId=${itemId}`);
}

/** The single active scan worker, or null when idle. */
let activeWorker = null;

/**
 * Abort controllers for scans currently in the discovery (disk-walk) phase,
 * keyed by scan id. The cancel endpoint aborts these so the synchronous-ish
 * walk can be interrupted between directory reads. Discovery is the phase that
 * previously ran on the request thread and blocked the event loop, making
 * `/scans/:id/cancel` unserviceable.
 */
const discoveryAborts = new Map();

/** Terminate the worker immediately. No-op if idle. */
export function terminateAllScanWorkers() {
  if (activeWorker) {
    activeWorker.terminate();
    activeWorker = null;
  }
}

/**
 * Abort any scan still in the discovery (disk-walk) phase.
 * No-op if no discovery is in progress. Called by the cancel endpoint so the
 * walk stops promptly rather than finishing the entire tree first.
 */
export function abortDiscoveryWalk() {
  for (const controller of discoveryAborts.values()) {
    controller.abort();
  }
  discoveryAborts.clear();
}

/**
 * Ensure the single worker thread is running.
 * If it is already running it will naturally pick up items from the new
 * scan that were just added to import_queue — no second thread needed.
 *
 * Set `SCAN_WORKER_DISABLED=1` to suppress it. Tests drive the queue
 * synchronously and must not spawn a worker, which would open the real
 * `DB_PATH` database rather than their in-memory one.
 */
function ensureScanWorker(logger) {
  if (process.env.SCAN_WORKER_DISABLED === '1') {
    logger.debug('scan worker disabled (SCAN_WORKER_DISABLED)');
    return;
  }
  if (activeWorker) return;

  const worker = new Worker(WORKER_PATH, { workerData: { dbPath: DB_PATH } });
  activeWorker = worker;

  worker.on('message', (msg) => {
    if (msg.type === 'sse') broadcastSse(msg.event);
    if (msg.type === 'log') logger[msg.level]?.(msg.msg);
  });
  worker.on('error', (err) => {
    activeWorker = null;
    logger.warn(`Scan worker error: ${err.message}`);
  });
  worker.on('exit', () => { activeWorker = null; });
}

/**
 * Resume any incomplete scans found in the database.
 * Called at boot time to satisfy the resume requirement.
 */
export function resumeIncompleteScans(kojo, logger) {
  const db = kojo.get('db');
  const scans = db.prepare(
    'SELECT id FROM scans WHERE status IN (?, ?)'
  ).all(SCAN_STATUS.DISCOVERING, SCAN_STATUS.IMPORTING);

  if (scans.length === 0) return;

  /* Cancel all stale scans rather than resuming them. With path-based
     deduplication, rescans are fast — the user can re-trigger if needed.
     Resuming accumulates workers on every restart and was the cause of
     dozens of redundant workers spawning. */
  const stmt = db.prepare('UPDATE scans SET status = ? WHERE id = ?');
  for (const scan of scans) {
    stmt.run(SCAN_STATUS.CANCELLED, scan.id);
  }
  logger.info(`Cancelled ${scans.length} incomplete scan(s) from previous session`);
}

/**
 * Create folder records for the scan root and all intermediate directories.
 * This ensures the full folder hierarchy is navigable, not just leaf dirs.
 */
function createFolderHierarchy(db, scanRoot, files) {
  const dirs = new Set();
  dirs.add(scanRoot);

  for (const filePath of files) {
    let current = path.dirname(filePath);
    while (current.length >= scanRoot.length && current !== path.dirname(current)) {
      dirs.add(current);
      if (current === scanRoot) break;
      current = path.dirname(current);
    }
  }

  const insertFolder = db.prepare('INSERT OR IGNORE INTO folders (path) VALUES (?)');
  for (const dir of dirs) {
    insertFolder.run(dir);
  }
}

export default async function (dirPath) {
  const [kojo, logger] = this;
  const db = kojo.get('db');
  const t0 = performance.now();

  logger.debug(`dirPath="${dirPath}"`);
  dirPath = dirPath.replace(/^["']+|["']+$/g, '').trim();
  /* Normalise separators so the subtree prefix (built from dirPath with
     path.sep) matches the OS-normalised paths produced by path.join in
     findMediaFiles. Without this, a forward-slash dirPath on Windows would
     miss every stored path and re-queue the whole subtree (issue #40). */
  dirPath = path.normalize(dirPath);
  logger.debug(`trimmed dirPath="${dirPath}"`);

  if (!fs.existsSync(dirPath)) {
    logger.debug(`directory not found: ${dirPath}`);
    throw new Error(`Directory not found: ${dirPath}`);
  }

  const stat = fs.statSync(dirPath);
  if (!stat.isDirectory()) {
    logger.debug(`path is not a directory: ${dirPath}`);
    throw new Error(`Not a directory: ${dirPath}`);
  }

  /* Create the scan record up-front so the cancel endpoint can always find it
     by id and stop discovery, even while the (previously synchronous) disk
     walk is still running. Previously the record was only created after the
     walk, which left the walk uncancellable and blocked the event loop. */
  const scanResult = db.prepare(
    'INSERT INTO scans (dir_path, total, status) VALUES (?, 0, ?)'
  ).run(dirPath, SCAN_STATUS.DISCOVERING);
  const scanId = scanResult.lastInsertRowid;
  const scanStatusStmt = db.prepare('SELECT status FROM scans WHERE id = ?');

  const abortController = new AbortController();
  discoveryAborts.set(scanId, abortController);

  broadcastSse({ type: 'scan_started', scanId, dirPath });

  logger.debug(`walking directory tree (scan ${scanId})`);
  let files;
  const tWalk = performance.now();
  const walkStats = { directories: 0, files: 0 };
  const reportWalk = makeProgressReporter(scanId, 'discovering');
  try {
    files = await findMediaFiles(
      dirPath,
      abortController.signal,
      walkStats,
      () => reportWalk({ directories: walkStats.directories, files: walkStats.files }),
    );
    reportWalk({ directories: walkStats.directories, files: walkStats.files }, true);
  } catch (err) {
    if (err?.name === 'AbortError') {
      db.prepare('UPDATE scans SET status = ? WHERE id = ?').run(SCAN_STATUS.CANCELLED, scanId);
      /* The cancel endpoint already broadcasts import_cancelled after
         abortDiscoveryWalk(); don't emit a second event for the same scan. */
      logger.info(`discovery aborted: ${dirPath}`);
      return { scanId, total: 0, cancelled: true };
    }
    /* A cancel can race the failed read; keep the cancelled status. */
    if (scanStatusStmt.get(scanId)?.status === SCAN_STATUS.CANCELLED) {
      logger.info(`discovery stopped for cancelled scan ${scanId}`);
      return { scanId, total: 0, cancelled: true };
    }
    failScan(db, scanId, err);
    throw err;
  } finally {
    discoveryAborts.delete(scanId);
  }
  logger.debug(`discovered ${files.length} media files on disk`);
  console.log(`[DBG][scan] WALK ${(performance.now() - tWalk).toFixed(0)}ms files=${files.length} dir=${dirPath}`);

  createFolderHierarchy(db, dirPath, files);

  /* Scope the path-diff to just this scanned subtree instead of loading every
     media path in the library (issue #40). Uses an index-usable prefix range:
     `path >= dirPrefix AND path < dirPrefix + maxChar`, which is wildcard-safe
     (`_`/`%` matched literally) and case-sensitive, consistent with the exact
     Set.has below. The exclusive upper bound sorts below siblings like
     `foo-bar` (since the separator `<` the next char), so only true
     descendants match. The .ts cleanup loop also benefits: it no longer
     iterates unrelated rows. */
  const dirPrefix = dirPath.endsWith(path.sep) ? dirPath : dirPath + path.sep;
  /* Highest Unicode code point — exclusive upper bound for the prefix range. */
  const dirPrefixUpper = dirPrefix + '\u{10FFFF}';

  const tRows = performance.now();
  const existingRows = db.prepare(
    'SELECT id, path, type FROM media WHERE hidden = 0 AND path >= ? AND path < ?'
  ).all(dirPrefix, dirPrefixUpper);
  const existingPaths = new Set(existingRows.map(r => r.path));
  console.log(`[DBG][scan] LOAD-SUBTREE-ROWS ${(performance.now() - tRows).toFixed(0)}ms rows=${existingRows.length}`);
  const newFiles = files.filter(f => !existingPaths.has(f));

  /* Remove records for files under this directory that were previously
     mis-detected as MPEG-TS videos but are actually text (.ts source files).
     Runs before the empty-directory early return so a directory whose only
     non-media files remain still gets cleaned up. Uses a case-insensitive
     (NOCASE) range so a stale record whose stored casing differs from this
     scan's dirPath is still found. */
  const deleteMediaStmt = db.prepare('DELETE FROM media WHERE id = ?');
  const tsStaleRows = db.prepare(
    'SELECT id, path FROM media WHERE hidden = 0 AND path COLLATE NOCASE >= ? AND path COLLATE NOCASE < ?'
  ).all(dirPrefix, dirPrefixUpper);
  let removed = 0;
  for (const row of tsStaleRows) {
    if (!row.path.toLowerCase().endsWith('.ts')) continue;
    if (isMediaFile(row.path)) continue;
    /* Safety net: never drop a record the user has interacted with, in case
       the text sniff ever misfires on a real transport stream. */
    const guarded = db.prepare(
      'SELECT 1 FROM media WHERE id = ? AND (likes > 0 OR tags != \'[]\' OR transcoded_path IS NOT NULL OR type = \'image\')'
    ).get(row.id);
    if (guarded) continue;
    deleteMediaStmt.run(row.id);
    removed++;
  }
  if (removed > 0) logger.info(`Scan: removed ${removed} stale non-media record(s)`);

  /* Every Refresh recomputes dates for existing files. Metadata is preferred,
     then timestamped filenames, then the filesystem modification time. */
  if (existingRows.length > 0) {
    const tRefreshDates = performance.now();
    const updateDateStmt = db.prepare(
      'UPDATE media SET date_taken = ? WHERE id = ? AND hidden = 0'
    );
    const reportDates = makeProgressReporter(scanId, 'refreshing_dates');
    const dateTotal = existingRows.length;
    reportDates({ processed: 0, total: dateTotal }, true);
    let refreshed = 0;
    for (let i = 0; i < existingRows.length; i++) {
      /* Cancelling marks the scan row, so a date refresh can stop within one
         file instead of holding the request open until the whole folder ends. */
      if (scanStatusStmt.get(scanId)?.status === SCAN_STATUS.CANCELLED) {
        logger.info(`Scan ${scanId} cancelled during date refresh`);
        return { scanId, total: 0, cancelled: true };
      }
      const row = existingRows[i];
      try {
        const fileStat = await fsp.stat(row.path);
        const dateTaken = await getCaptureDate(row.path, row.type, fileStat.mtime);
        updateDateStmt.run(dateTaken, row.id);
        refreshed++;
      } catch { /* The file may have vanished; preserve its prior date. */ }
      reportDates({ processed: i + 1, total: dateTotal });
    }
    reportDates({ processed: dateTotal, total: dateTotal }, true);
    console.log(`[DBG][scan] REFRESH-DATES ${(performance.now() - tRefreshDates).toFixed(0)}ms rows=${existingRows.length} refreshed=${refreshed}`);
  }

  if (scanStatusStmt.get(scanId)?.status === SCAN_STATUS.CANCELLED) {
    logger.info(`Scan ${scanId} cancelled before import`);
    return { scanId, total: 0, cancelled: true };
  }

  /* Legacy hash reindexing and the file-health sweep are intentionally
     user-triggered with Refresh, not automatic boot tasks. Both yield between
     batches and ignore concurrent Refresh calls. Refresh also prunes records
     whose file has vanished (cleanOrphans). */
  startHashBackfill(kojo, logger);
  startHealthScan(kojo, logger, { cleanOrphans: true });

  logger.info(`Scan: ${dirPath} — ${files.length} on disk, ${newFiles.length} new`);

  /* Nothing new to import — mark complete and skip the worker entirely. */
  if (newFiles.length === 0) {
    logger.debug(`no new files found, nothing to do`);
    db.prepare('UPDATE scans SET status = ? WHERE id = ?').run(SCAN_STATUS.COMPLETED, scanId);
    broadcastSse({ type: 'import_complete', scanId, total: 0, processed: 0 });
    console.log(`[DBG][scan] TOTAL ${(performance.now() - t0).toFixed(0)}ms (no new files)`);
    return { scanId, total: 0 };
  }

  /* Queue only new files. Existing files are untouched — they are not
     re-queued, which previously re-processed the whole library on refresh. */
  const insertStmt = db.prepare(
    'INSERT INTO import_queue (scan_id, path, status) VALUES (?, ?, ?)'
  );
  db.exec('BEGIN');
  for (const filePath of newFiles) {
    insertStmt.run(scanId, filePath, IMPORT_STATUS.PENDING);
  }
  db.exec('COMMIT');

  db.prepare('UPDATE scans SET status = ?, total = ? WHERE id = ?').run(SCAN_STATUS.IMPORTING, newFiles.length, scanId);

  broadcastSse({ type: 'import_started', scanId, total: newFiles.length, processed: 0 });

  /* Phase 2: Ensure the single worker thread is running — it will pick up
     the new scan's items along with any other queued work. */
  ensureScanWorker(logger);

  console.log(`[DBG][scan] TOTAL ${(performance.now() - t0).toFixed(0)}ms new=${newFiles.length}`);
  return { scanId, total: newFiles.length };
}

/**
 * Queue one already-written upload file for import without walking or
 * refreshing the whole upload directory.
 *
 * Used by POST /media/upload: each upload queues only its own file, so
 * repeated/multi-item uploads do not rescan existing uploads, re-probe their
 * capture dates, or start the library-wide maintenance sweeps.
 *
 * @param {Object} kojo
 * @param {Object} logger
 * @param {string} filePath - Absolute path to the uploaded file on disk.
 * @returns {{ scanId: number, total: number }}
 */
export function importUploadedFile(kojo, logger, filePath) {
  const db = kojo.get('db');
  const dirPath = path.dirname(filePath);
  const scanResult = db.prepare(
    'INSERT INTO scans (dir_path, total, status) VALUES (?, 0, ?)'
  ).run(dirPath, SCAN_STATUS.DISCOVERING);
  const scanId = scanResult.lastInsertRowid;

  broadcastSse({ type: 'scan_started', scanId, dirPath });
  createFolderHierarchy(db, dirPath, [filePath]);

  const existing = db.prepare(
    'SELECT id FROM media WHERE path = ? AND hidden = 0'
  ).get(filePath);
  if (existing) {
    db.prepare('UPDATE scans SET status = ? WHERE id = ?')
      .run(SCAN_STATUS.COMPLETED, scanId);
    broadcastSse({ type: 'import_complete', scanId, total: 0, processed: 0 });
    return { scanId, total: 0 };
  }

  db.prepare(
    'INSERT INTO import_queue (scan_id, path, status) VALUES (?, ?, ?)'
  ).run(scanId, filePath, IMPORT_STATUS.PENDING);
  db.prepare('UPDATE scans SET status = ?, total = ? WHERE id = ?')
    .run(SCAN_STATUS.IMPORTING, 1, scanId);
  broadcastSse({ type: 'import_started', scanId, total: 1, processed: 0 });
  ensureScanWorker(logger);

  logger.info(`Upload queued for import: ${filePath}`);
  return { scanId, total: 1 };
}

/**
 * Mark a scan failed and tell clients to stop tracking it. Without the event,
 * a scan that fails after `scan_started` remains in the toaster forever.
 */
export function failScan(db, scanId, err) {
  db.prepare('UPDATE scans SET status = ? WHERE id = ?').run(SCAN_STATUS.FAILED, scanId);
  broadcastSse({ type: 'scan_failed', scanId, error: err?.message || String(err) });
}

/**
 * Build a throttled SSE progress reporter for one scan phase.
 *
 * Directory walks and date refreshes can touch thousands of entries; sending
 * every step would flood the SSE channel. The first and final reports always
 * go out, intermediate ones at most every 250 ms.
 */
function makeProgressReporter(scanId, phase, intervalMs = 250) {
  let lastSent = null;
  return (payload, force = false) => {
    const now = performance.now();
    if (!force && lastSent !== null && now - lastSent < intervalMs) return;
    lastSent = now;
    broadcastSse({ type: 'scan_progress', scanId, phase, ...payload });
  };
}

/**
 * Recursively find all files with a supported media extension.
 *
 * Async so the walk yields to the event loop between directory reads — the
 * previous synchronous `readdirSync` recursion blocked the request thread for
 * the whole walk, making the scan uncancellable and the server unresponsive.
 * Aborts cooperatively *after* each directory read by throwing an AbortError.
 *
 * `stats` accumulates directories visited and media files seen so the caller
 * can broadcast discovery progress; `onProgress` fires after each directory.
 */
async function findMediaFiles(dirPath, signal, stats, onProgress) {
  const results = [];
  const entries = await fsp.readdir(dirPath, { withFileTypes: true });
  if (stats) stats.directories++;

  for (const entry of entries) {
    if (signal?.aborted) throw new DOMException('Scan aborted', 'AbortError');
    const fullPath = path.join(dirPath, entry.name);

    if (entry.isDirectory()) {
      results.push(...await findMediaFiles(fullPath, signal, stats, onProgress));
    } else if (isMediaFile(fullPath)) {
      results.push(fullPath);
      if (stats) stats.files++;
    }
  }

  onProgress?.();
  return results;
}
