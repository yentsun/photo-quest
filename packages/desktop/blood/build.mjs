/** Build the Blood Photo Quest desktop shell and bundle its resources. */

import { spawnSync, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { bloodEnv, findBlood } from '../../shared/blood/blood-tool.mjs';

const dir = path.dirname(fileURLToPath(import.meta.url));
const packageDir = path.join(dir, '..');
const repoRoot = path.join(packageDir, '..', '..');
const resourcesDir = path.join(packageDir, 'resources');
const binName = process.platform === 'win32' ? 'photo-quest.exe' : 'photo-quest';
const outPath = path.join(resourcesDir, binName);

const newestSource = Math.max(...collectBloodFiles(dir).map((file) => fs.statSync(file).mtimeMs));
fs.mkdirSync(resourcesDir, { recursive: true });

if (!fs.existsSync(outPath) || fs.statSync(outPath).mtimeMs < newestSource) {
  console.log(`[desktop] Building ${binName} with Blood...`);
  const result = spawnSync(findBlood(), ['build', 'photo_quest_desktop.main', '-o', outPath], {
    cwd: dir,
    env: bloodEnv(),
    stdio: 'inherit',
  });
  if (result.error) {
    console.error(`[desktop] Failed to run Blood: ${result.error.message}`);
    process.exit(1);
  }
  if (result.status !== 0) {
    console.error(`[desktop] Blood build failed with exit code ${result.status}`);
    process.exit(result.status ?? 1);
  }
}

// Server + shared assets the desktop supervisor launches.
const serverBin = path.join(repoRoot, 'packages', 'server', 'blood', 'build.mjs');
execFileSync(process.execPath, [serverBin], { cwd: repoRoot, stdio: 'inherit' });
const serverName = process.platform === 'win32' ? 'photo-quest-server.exe' : 'photo-quest-server';
fs.copyFileSync(path.join(repoRoot, 'packages', 'server', 'blood', 'bin', serverName), path.join(resourcesDir, serverName));

const webBuild = path.join(repoRoot, 'packages', 'web', 'blood', 'build.mjs');
execFileSync(process.execPath, [webBuild], { cwd: repoRoot, stdio: 'inherit' });

const revision = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: repoRoot }).toString().trim();
fs.writeFileSync(path.join(resourcesDir, 'revision.txt'), revision);
console.log(`[desktop] Resources ready in ${resourcesDir} (${revision})`);

function collectBloodFiles(directory) {
  const files = [];
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (['bin', '.blood', 'node_modules', 'resources'].includes(entry.name)) continue;
      files.push(...collectBloodFiles(path.join(directory, entry.name)));
    } else if (entry.name.endsWith('.blood')) {
      files.push(path.join(directory, entry.name));
    }
  }
  return files;
}
