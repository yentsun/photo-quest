/** Build the Blood Capacitor mobile helper and prepare the native wrapper. */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { bloodEnv, findBlood } from '../../shared/blood/blood-tool.mjs';

const dir = path.dirname(fileURLToPath(import.meta.url));
const packageDir = path.join(dir, '..');
const binName = process.platform === 'win32' ? 'photo-quest-capacitor.exe' : 'photo-quest-capacitor';
const outPath = path.join(dir, 'bin', binName);
const newestSource = Math.max(...collectBloodFiles(dir).map((file) => fs.statSync(file).mtimeMs));
fs.mkdirSync(path.dirname(outPath), { recursive: true });
if (!fs.existsSync(outPath) || fs.statSync(outPath).mtimeMs < newestSource) {
  const result = spawnSync(findBlood(), ['build', 'photo_quest_capacitor.main', '-o', outPath], {
    cwd: dir,
    env: bloodEnv(),
    stdio: 'inherit',
  });
  if (result.error || result.status !== 0) process.exit(result.status ?? 1);
}
console.log(`[capacitor] Built ${outPath}`);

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
