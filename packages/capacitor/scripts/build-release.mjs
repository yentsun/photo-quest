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
import { existsSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const pkgDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const type = (process.argv[2] ?? 'APK').toUpperCase();
if (type !== 'APK' && type !== 'AAB') {
  console.error('Usage: node scripts/build-release.mjs [APK|AAB]');
  process.exit(1);
}

/* APKs need apksigner (v2/v3, required by target SDK 30+); bundles are JARs
   and must go through jarsigner instead. */
const signer = type === 'AAB' ? 'jarsigner' : 'apksigner';

/* The Android SDK does not put build-tools on PATH, and `cap build` looks
   there for apksigner. Prepend the newest installed build-tools directory. */
const sdk = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT;
if (type === 'APK') {
  const apksignerName = process.platform === 'win32' ? 'apksigner.bat' : 'apksigner';
  const buildTools = sdk ? path.join(sdk, 'build-tools') : null;
  const apksignerDirs = buildTools && existsSync(buildTools)
    ? readdirSync(buildTools)
      .filter((version) => !version.includes('-') && existsSync(path.join(buildTools, version, apksignerName)))
      .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))
    : [];
  if (!apksignerDirs.length) {
    console.error('apksigner not found. Set ANDROID_HOME and install build-tools (e.g. android sdk install build-tools/35.0.0).');
    process.exit(1);
  }
  process.env.PATH = `${path.join(buildTools, apksignerDirs[0])}${path.delimiter}${process.env.PATH}`;
}

/* jarsigner lives in the JDK; Gradle also needs JAVA_HOME, but make sure the
   signing step can resolve jarsigner from a plain shell. */
const javaBin = process.env.JAVA_HOME ? path.join(process.env.JAVA_HOME, 'bin') : null;
if (javaBin && existsSync(javaBin)) {
  process.env.PATH = `${javaBin}${path.delimiter}${process.env.PATH}`;
}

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

/* Rebuild the web assets and copy them into the native project first. Prefer
   the pnpm entry point over a shell so no arguments are re-parsed. */
const pnpmJs = process.env.npm_execpath;
const sync = pnpmJs && /pnpm/.test(pnpmJs)
  ? spawnSync(process.execPath, [pnpmJs, '--filter', '@photo-quest/capacitor', 'sync'], { cwd: pkgDir, stdio: 'inherit' })
  : spawnSync('pnpm', ['--filter', '@photo-quest/capacitor', 'sync'], { cwd: pkgDir, stdio: 'inherit', shell: true });
if (sync.status !== 0) process.exit(sync.status ?? 1);

const cli = path.join(pkgDir, 'node_modules', '@capacitor', 'cli', 'bin', 'capacitor');
if (!existsSync(cli)) {
  console.error('Capacitor CLI is not installed. Run pnpm install first.');
  process.exit(1);
}

const output = type === 'AAB'
  ? path.join(pkgDir, 'android', 'app', 'build', 'outputs', 'bundle', 'release', 'app-release-signed.aab')
  : path.join(pkgDir, 'android', 'app', 'build', 'outputs', 'apk', 'release', 'app-release-signed.apk');
/* A failed earlier attempt can leave a zero-byte signed file behind. */
rmSync(output, { force: true });

/* Invoke the CLI through Node, without a shell: passwords and paths must not
   be subject to quoting or variable expansion. */
const build = spawnSync(process.execPath, [
  cli, 'build', 'android',
  '--androidreleasetype', type,
  '--signing-type', signer,
  '--keystorepath', keystore,
  '--keystorepass', props.storePassword,
  '--keystorealias', props.keyAlias,
  '--keystorealiaspass', props.keyPassword,
], { cwd: pkgDir, stdio: 'inherit' });
if (build.status !== 0) process.exit(build.status ?? 1);

console.log(`\nSigned ${type}: ${output}`);
