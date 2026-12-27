/**
 * @file Tests for full-content file hashing through the Blood helper.
 */

import test from 'node:test';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { computeFileHash, FILE_READ_TIMEOUT, HASH_LENGTH } from '../src/fileHash.js';

function sha256Prefix(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex').slice(0, HASH_LENGTH);
}

/** Create a path whose read blocks until the test ends. */
async function createStalledPath(root) {
  if (process.platform === 'win32') {
    const pipePath = `\\\\.\\pipe\\photo-quest-stall-${process.pid}-${Date.now()}`;
    const server = net.createServer(() => { /* keep the connection open */ });
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(pipePath, resolve);
    });
    return {
      filePath: pipePath,
      cleanup: () => new Promise((resolve) => server.close(resolve)),
    };
  }

  const fifoPath = path.join(root, 'stalled.fifo');
  const result = spawnSync('mkfifo', [fifoPath]);
  if (result.status !== 0) {
    throw new Error(`mkfifo failed: ${result.stderr?.toString() ?? result.error?.message}`);
  }
  return { filePath: fifoPath, cleanup: () => {} };
}

test('computeFileHash hashes full contents and truncates to HASH_LENGTH', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'file-hash-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const contents = Buffer.alloc(2 * 1024 * 1024 + 123);
  for (let i = 0; i < contents.length; i++) contents[i] = (i * 31 + 7) & 0xff;
  const filePath = path.join(root, 'video.bin');
  fs.writeFileSync(filePath, contents);

  const hash = await computeFileHash(filePath);
  t.assert.strictEqual(hash, sha256Prefix(contents));
  t.assert.strictEqual(hash.length, HASH_LENGTH);
});

test('computeFileHash rejects a stalled read with FILE_READ_TIMEOUT and recovers', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'file-hash-stall-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const stalled = await createStalledPath(root);
  t.after(stalled.cleanup);

  await t.assert.rejects(
    () => computeFileHash(stalled.filePath, 50),
    err => err.code === FILE_READ_TIMEOUT
  );

  /* The timed-out helper is killed; the next request must spawn a fresh one. */
  const okPath = path.join(root, 'ok.bin');
  fs.writeFileSync(okPath, 'hello');
  t.assert.strictEqual(await computeFileHash(okPath), '2cf24dba5fb0a30e26e83b2ac5b9e29e');
});

test('computeFileHash reports a missing file without poisoning the helper', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'file-hash-missing-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  await t.assert.rejects(
    () => computeFileHash(path.join(root, 'missing.bin')),
    /failed to read file/i
  );

  const filePath = path.join(root, 'after.bin');
  fs.writeFileSync(filePath, 'hello');
  t.assert.strictEqual(await computeFileHash(filePath), '2cf24dba5fb0a30e26e83b2ac5b9e29e');
});
