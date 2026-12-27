/**
 * Locate the Blood compiler and prepare an environment where its LLVM
 * toolchain (clang + lld-link) is visible, even when installed outside PATH.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export function findBlood() {
  if (process.env.BLOOD_BIN) return process.env.BLOOD_BIN;

  const candidates = process.platform === 'win32'
    ? [
        path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Blood', 'bin', 'blood.exe'),
        path.join(process.env.USERPROFILE || '', 'scoop', 'shims', 'blood.exe'),
      ]
    : [
        path.join(os.homedir(), '.blood', 'bin', 'blood'),
        path.join(os.homedir(), '.local', 'blood', 'blood'),
      ];

  for (const candidate of candidates) {
    if (candidate && fs.existsSync(candidate)) return candidate;
  }
  return 'blood';
}

export function bloodEnv() {
  const env = { ...process.env };
  const extra = [];

  if (process.platform === 'win32') {
    const fixed = [
      path.join(process.env.ProgramFiles || 'C:\\Program Files', 'LLVM', 'bin'),
      path.join(process.env.USERPROFILE || '', 'scoop', 'apps', 'llvm', 'current', 'bin'),
    ];
    for (const dir of fixed) {
      if (fs.existsSync(path.join(dir, 'clang.exe'))) extra.push(dir);
    }
  }

  if (extra.length > 0) {
    const pathKey = Object.keys(env).find((key) => key.toLowerCase() === 'path') || 'PATH';
    env[pathKey] = extra.join(path.delimiter) + path.delimiter + (env[pathKey] || '');
  }
  return env;
}
