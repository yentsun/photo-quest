/**
 * Build the Blood file-hashing helper into blood/bin/.
 *
 * The server spawns this executable and keeps it alive as a line-oriented
 * worker; see packages/server/src/fileHash.js.
 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { bloodEnv, findBlood } from '../../shared/blood/blood-tool.mjs';

const dir = path.dirname(fileURLToPath(import.meta.url));
const binName = process.platform === 'win32' ? 'photo-quest-hash.exe' : 'photo-quest-hash';
const outPath = path.join(dir, 'bin', binName);
const entry = 'photo_quest_hash.main';

const sources = fs.readdirSync(dir).filter((file) => file.endsWith('.blood'));
const newestSource = Math.max(...sources.map((file) => fs.statSync(path.join(dir, file)).mtimeMs));

if (fs.existsSync(outPath) && fs.statSync(outPath).mtimeMs >= newestSource) {
  process.exit(0);
}

fs.mkdirSync(path.dirname(outPath), { recursive: true });
console.log(`[hash] Building ${binName} with Blood...`);

const result = spawnSync(findBlood(), ['build', entry, '-o', outPath], {
  cwd: dir,
  env: bloodEnv(),
  stdio: 'inherit',
});

if (result.error) {
  console.error(`[hash] Failed to run Blood: ${result.error.message}`);
  process.exit(1);
}
if (result.status !== 0) {
  console.error(`[hash] Blood build failed with exit code ${result.status}`);
  process.exit(result.status ?? 1);
}
