/** Run the Blood unit tests for the Photo Quest desktop shell. */

import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { bloodEnv, findBlood } from '../../shared/blood/blood-tool.mjs';

const dir = path.dirname(fileURLToPath(import.meta.url));
const result = spawnSync(findBlood(), ['test', 'photo_quest_desktop'], {
  cwd: path.join(dir, '..', '..'),
  env: bloodEnv(),
  stdio: 'inherit',
});
if (result.error) {
  console.error(`[desktop] Failed to run Blood: ${result.error.message}`);
  process.exit(1);
}
process.exit(result.status ?? 0);
