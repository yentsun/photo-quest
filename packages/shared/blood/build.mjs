/**
 * Build the Blood shared-data generator and emit generated/data.js.
 *
 * The Blood package is the source of truth for constants, schemas and routes;
 * this script bridges it into the JavaScript packages until they are rewritten.
 * Pass --check to fail when the committed output is stale.
 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { bloodEnv, findBlood } from './blood-tool.mjs';

const dir = path.dirname(fileURLToPath(import.meta.url));
const sharedDir = path.join(dir, '..');
const binName = process.platform === 'win32' ? 'photo-quest-shared.exe' : 'photo-quest-shared';
const outPath = path.join(dir, 'bin', binName);
const targetPath = path.join(sharedDir, 'generated', 'data.js');
const entry = 'photo_quest_shared.main';
const check = process.argv.includes('--check');

const sources = fs.readdirSync(dir).filter((file) => file.endsWith('.blood'));
const newestSource = Math.max(...sources.map((file) => fs.statSync(path.join(dir, file)).mtimeMs));

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: dir,
    env: bloodEnv(),
    stdio: 'inherit',
    ...options,
  });
  if (result.error) {
    console.error(`[shared] Failed to run ${command}: ${result.error.message}`);
    process.exit(1);
  }
  if (result.status !== 0) {
    process.exit(result.status ?? 1);
  }
}

if (!fs.existsSync(outPath) || fs.statSync(outPath).mtimeMs < newestSource) {
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  console.log(`[shared] Building ${binName} with Blood...`);
  run(findBlood(), ['build', entry, '-o', outPath]);
}

if (check) {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'photo-quest-shared-'));
  const tempPath = path.join(tempDir, 'data.js');
  try {
    run(outPath, [tempPath]);
    const expected = fs.readFileSync(targetPath, 'utf8').replace(/\r\n/g, '\n');
    const actual = fs.readFileSync(tempPath, 'utf8').replace(/\r\n/g, '\n');
    if (expected !== actual) {
      console.error('[shared] generated/data.js is out of date; run `node packages/shared/blood/build.mjs`.');
      process.exit(1);
    }
    console.log('[shared] generated/data.js is up to date.');
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
} else {
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  console.log('[shared] Generating generated/data.js...');
  run(outPath, [targetPath]);
}
