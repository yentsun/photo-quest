/**
 * @file Builds a signed Android release APK or AAB.
 *
 * Signing material is read from `packages/capacitor/keystore.properties`
 * (git-ignored), so no password is committed or typed per build:
 *
 *   storeFile=release.keystore
 *   storePassword=…
 *   keyAlias=photoquest
 *   keyPassword=…
 *
 * Usage: node scripts/build-release.mjs [APK|AAB]   (default: APK)
 */

import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const pkgDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const type = (process.argv[2] ?? 'APK').toUpperCase();
if (type !== 'APK' && type !== 'AAB') {
  console.error('Usage: node scripts/build-release.mjs [APK|AAB]');
  process.exit(1);
}

/* `cap build --signing-type apksigner` looks for apksigner on PATH, but the
   Android SDK does not add build-tools there. Prepend the newest installed
   build-tools directory so the signing step works from a plain shell. */
const sdk = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT;
const apksignerName = process.platform === 'win32' ? 'apksigner.bat' : 'apksigner';
const buildTools = sdk ? path.join(sdk, 'build-tools') : null;
const apksignerDirs = buildTools && existsSync(buildTools)
  ? readdirSync(buildTools)
    .filter((version) => existsSync(path.join(buildTools, version, apksignerName)))
    .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))
  : [];
if (!apksignerDirs.length) {
  console.error('apksigner not found. Set ANDROID_HOME and install build-tools (e.g. android sdk install build-tools/35.0.0).');
  process.exit(1);
}
process.env.PATH = `${path.join(buildTools, apksignerDirs[0])}${path.delimiter}${process.env.PATH}`;

const propsPath = path.join(pkgDir, 'keystore.properties');
let props;
try {
  props = Object.fromEntries(
    readFileSync(propsPath, 'utf8')
      .split(/\r?\n/)
      .filter((line) => line.trim() && !line.trim().startsWith('#'))
      .map((line) => {
        const at = line.indexOf('=');
        return [line.slice(0, at).trim(), line.slice(at + 1).trim()];
      }),
  );
} catch {
  console.error(`Missing ${propsPath}. See the release section of the README.`);
  process.exit(1);
}

const missing = ['storeFile', 'storePassword', 'keyAlias', 'keyPassword'].filter((key) => !props[key]);
if (missing.length) {
  console.error(`keystore.properties is missing: ${missing.join(', ')}`);
  process.exit(1);
}

const keystore = path.resolve(pkgDir, props.storeFile);
const quote = (value) => `"${value}"`;

const run = (args) => {
  const result = spawnSync('pnpm', args, { cwd: pkgDir, stdio: 'inherit', shell: true });
  if (result.status !== 0) process.exit(result.status ?? 1);
};

/* Rebuild the web assets and copy them into the native project first. */
run(['--filter', '@photo-quest/capacitor', 'sync']);

run([
  'exec', 'cap', 'build', 'android',
  '--androidreleasetype', type,
  /* jarsigner produces a v1-only signature, below the v2 scheme required by
     target SDK 30+; apksigner emits v2/v3 and is the Capacitor-supported path. */
  '--signing-type', 'apksigner',
  '--keystorepath', quote(keystore),
  '--keystorepass', quote(props.storePassword),
  '--keystorealias', props.keyAlias,
  '--keystorealiaspass', quote(props.keyPassword),
]);

const output = type === 'AAB'
  ? path.join(pkgDir, 'android', 'app', 'build', 'outputs', 'bundle', 'release', 'app-release.aab')
  : path.join(pkgDir, 'android', 'app', 'build', 'outputs', 'apk', 'release', 'app-release-signed.apk');
console.log(`\nSigned ${type}: ${output}`);
