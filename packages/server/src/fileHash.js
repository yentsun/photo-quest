/**
 * @file Full-content file hashing shared by the scan pipeline, legacy hash
 * backfill and duplicate verification.
 *
 * `media.hash` is a truncated SHA-256 of the ENTIRE file, so a matching hash
 * means exact byte-for-byte identity. Before issue #58 the pipeline hashed only
 * the first 64 KB plus the file size; those legacy fingerprints are re-hashed
 * with this algorithm (issue #63).
 *
 * The read + SHA-256 work runs in a small Blood helper process
 * (`packages/server/blood`) so multi-MB videos never block the Node event
 * loop. The helper streams one JSON request per stdin line and emits a `P`
 * progress line after each chunk read, letting this module enforce the idle
 * timeout by aborting only a helper that stops making progress.
 */

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** Number of hex characters stored in `media.hash`. */
export const HASH_LENGTH = 32;

/** Error code used when a read stream stops making progress. */
export const FILE_READ_TIMEOUT = 'FILE_READ_TIMEOUT';

const HELPER_NAME = process.platform === 'win32' ? 'photo-quest-hash.exe' : 'photo-quest-hash';
const HELPER_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'blood', 'bin');

function resolveHelperBinary() {
  return process.env.PHOTO_QUEST_HASH_BIN || path.join(HELPER_DIR, HELPER_NAME);
}

/** Reference/unreference the worker process and its stdio pipes. */
function setHandleRef(proc, on) {
  const method = on ? 'ref' : 'unref';
  for (const handle of [proc, proc.stdin, proc.stdout, proc.stderr]) {
    if (handle && typeof handle[method] === 'function') handle[method]();
  }
}

let worker = null;
let active = null;
const queue = [];

function createWorker() {
  const binary = resolveHelperBinary();
  if (!fs.existsSync(binary)) {
    throw new Error(
      `Hash helper not found at ${binary}. Run "pnpm --filter @photo-quest/server run build:hash".`
    );
  }

  const proc = spawn(binary, [], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  let buffered = '';
  proc.stderrText = '';
  proc.stdin.setDefaultEncoding('utf8');
  proc.stdout.setEncoding('utf8');
  proc.stderr.setEncoding('utf8');

  proc.stdout.on('data', (chunk) => {
    if (proc !== worker) return;
    buffered += chunk;
    let newline;
    while ((newline = buffered.indexOf('\n')) !== -1) {
      const line = buffered.slice(0, newline).replace(/\r$/, '');
      buffered = buffered.slice(newline + 1);
      handleWorkerLine(proc, line);
    }
  });
  proc.stderr.on('data', (chunk) => {
    proc.stderrText = (proc.stderrText + chunk).slice(-4096);
  });
  proc.stdin.on('error', () => { /* surfaced through process exit or write callback */ });
  proc.on('error', (err) => failWorker(proc, err));
  proc.on('exit', (code, signal) => {
    const stderr = proc.stderrText.trim();
    const reason = code !== null ? `code ${code}` : signal ? `signal ${signal}` : 'unknown status';
    failWorker(proc, new Error(`Hash helper exited (${reason})${stderr ? `: ${stderr}` : ''}`));
  });

  setHandleRef(proc, false);
  return proc;
}

function ensureWorker() {
  if (worker && worker.exitCode === null && !worker.killed) return worker;
  worker = createWorker();
  return worker;
}

function failWorker(proc, err) {
  if (proc !== worker) return;
  worker = null;
  if (active && active.proc === proc) {
    clearTimeout(active.timer);
    const item = active;
    active = null;
    item.reject(err);
  }
  pump();
}

function failActive(proc, err) {
  if (proc !== worker || !active || active.proc !== proc) return;
  clearTimeout(active.timer);
  const item = active;
  active = null;
  item.reject(err);
  if (queue.length === 0) setHandleRef(proc, false);
  pump();
}

function scheduleIdleTimeout(proc) {
  if (!active || active.proc !== proc) return;
  clearTimeout(active.timer);
  active.timer = setTimeout(() => {
    if (proc !== worker || !active || active.proc !== proc) return;
    clearTimeout(active.timer);
    const item = active;
    active = null;
    worker = null;
    try { proc.kill(); } catch { /* already gone */ }
    const error = new Error('File read timed out');
    error.code = FILE_READ_TIMEOUT;
    item.reject(error);
    pump();
  }, active.timeoutMs);
  active.timer.unref?.();
}

function handleWorkerLine(proc, line) {
  if (proc !== worker || !active || active.proc !== proc) return;

  if (line === 'P') {
    scheduleIdleTimeout(proc);
    return;
  }

  if (line.startsWith('H:')) {
    const hash = line.slice(2);
    if (hash.length !== HASH_LENGTH || !/^[0-9a-f]+$/.test(hash)) {
      failActive(proc, new Error(`Hash helper returned an invalid digest: ${line}`));
      return;
    }
    clearTimeout(active.timer);
    const item = active;
    active = null;
    item.resolve(hash);
    if (queue.length === 0) setHandleRef(proc, false);
    pump();
    return;
  }

  if (line.startsWith('E:')) {
    const detail = line.slice(2).trim();
    failActive(proc, new Error(`${detail || 'Failed to read file'}: ${active.filePath}`));
    return;
  }

  failActive(proc, new Error(`Unexpected response from hash helper: ${line}`));
}

function pump() {
  if (active || queue.length === 0) return;

  const item = queue.shift();
  let proc;
  try {
    proc = ensureWorker();
  } catch (err) {
    item.reject(err);
    if (queue.length > 0) queueMicrotask(pump);
    return;
  }

  active = { ...item, proc, timer: null };
  setHandleRef(proc, true);
  scheduleIdleTimeout(proc);

  try {
    proc.stdin.write(JSON.stringify({ path: item.filePath }) + '\n', (err) => {
      if (err && proc === worker && active?.proc === proc) failWorker(proc, err);
    });
  } catch (err) {
    failWorker(proc, err);
  }
}

/**
 * Compute a content hash for a file through the Blood helper.
 *
 * Uses the full file contents so a matching hash is exact identity. Async with
 * an idle timeout to avoid hanging on cloud-synced files: a large file may
 * legitimately take longer than `timeoutMs` overall, so the timer resets on
 * every progress line and only fires when the helper stops making progress.
 *
 * @param {string} filePath - Absolute path to the file.
 * @param {number} [timeoutMs] - Idle timeout between chunks.
 * @returns {Promise<string>} First 32 hex chars of the SHA-256 digest.
 */
function hashFileWithBlood(filePath, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    queue.push({ filePath, timeoutMs, resolve, reject });
    pump();
  });
}

/**
 * Native hashing backend. Exposed as an object so tests can stub a stalled
 * helper at this seam without mocking filesystem streams.
 */
export const hashBackend = { hashFile: hashFileWithBlood };

export async function computeFileHash(filePath, timeoutMs = 5000) {
  return hashBackend.hashFile(filePath, timeoutMs);
}

process.once('exit', () => {
  if (!worker) return;
  try { worker.kill(); } catch { /* already gone */ }
});
