/** Build and start the Blood Photo Quest server. */

import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = path.dirname(fileURLToPath(import.meta.url));
const packageDir = path.join(dir, '..');
const build = spawnSync(process.execPath, [path.join(dir, 'build.mjs')], { stdio: 'inherit' });
if (build.status !== 0) process.exit(build.status ?? 1);

const binName = process.platform === 'win32' ? 'photo-quest-server.exe' : 'photo-quest-server';
const result = spawnSync(path.join(dir, 'bin', binName), [], {
  cwd: packageDir,
  stdio: 'inherit',
});
process.exit(result.status ?? 1);
