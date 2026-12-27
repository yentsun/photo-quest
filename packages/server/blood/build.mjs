/**
 * Build the Blood Photo Quest server into blood/bin/.
 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { bloodEnv, findBlood } from '../../shared/blood/blood-tool.mjs';

const dir = path.dirname(fileURLToPath(import.meta.url));
const binName = process.platform === 'win32' ? 'photo-quest-server.exe' : 'photo-quest-server';
const outPath = path.join(dir, 'bin', binName);
const entry = 'photo_quest_server.main';

const newestSource = Math.max(...collectBloodFiles(dir).map((file) => fs.statSync(file).mtimeMs));
if (fs.existsSync(outPath) && fs.statSync(outPath).mtimeMs >= newestSource) {
  process.exit(0);
}

fs.mkdirSync(path.dirname(outPath), { recursive: true });
console.log(`[server] Building ${binName} with Blood...`);
const result = spawnSync(findBlood(), ['build', entry, '-o', outPath], {
  cwd: dir,
  env: bloodEnv(),
  stdio: 'inherit',
});
if (result.error) {
  console.error(`[server] Failed to run Blood: ${result.error.message}`);
  process.exit(1);
}
if (result.status !== 0) {
  console.error(`[server] Blood build failed with exit code ${result.status}`);
  process.exit(result.status ?? 1);
}

function collectBloodFiles(directory) {
  const files = [];
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (['bin', '.blood', 'node_modules'].includes(entry.name)) continue;
      files.push(...collectBloodFiles(path.join(directory, entry.name)));
    } else if (entry.name.endsWith('.blood')) {
      files.push(path.join(directory, entry.name));
    }
  }
  return files;
}
