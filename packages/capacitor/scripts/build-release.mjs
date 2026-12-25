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
import { existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const pkgDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const type = (process.argv[2] ?? 'APK').toUpperCase();
if (type !== 'APK' && type !== 'AAB') {
  console.error('Usage: node scripts/build-release.mjs [APK|AAB]');
  process.exit(1);
}

/* APKs sign through the Capacitor CLI's apksigner path (v2/v3, required by
   target SDK 30+). AABs must not: the CLI hard-codes jarsigner with SHA-1,
   which Google Play now rejects, so the bundle is signed below with SHA-256. */

/* jarsigner lives in the JDK; Gradle also needs JAVA_HOME, so prepend its
   bin directory before the check below. */
const javaBin = process.env.JAVA_HOME ? path.join(process.env.JAVA_HOME, 'bin') : null;
if (javaBin && existsSync(javaBin)) {
  process.env.PATH = `${javaBin}${path.delimiter}${process.env.PATH}`;
}

const onPath = (name) => (process.env.PATH || '')
  .split(path.delimiter)
  .some((dir) => dir && existsSync(path.join(dir, name)));

if (type === 'APK') {
  /* The Android SDK does not put build-tools on PATH, and `cap build` looks
     there for apksigner. Prepend the newest installed build-tools directory. */
  const sdk = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT;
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
} else if (!onPath(process.platform === 'win32' ? 'jarsigner.exe' : 'jarsigner')) {
  console.error('jarsigner not found. Set JAVA_HOME to a JDK 21 install or add its bin directory to PATH.');
  process.exit(1);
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

const androidDir = path.join(pkgDir, 'android');
if (!existsSync(androidDir)) {
  console.error('The android project is missing. Run pnpm --filter @photo-quest/capacitor exec cap add android first.');
  process.exit(1);
}

/* `android/` is git-ignored and its template pins versionCode 1, but every
   Play upload must raise it. Set both version fields from package.json, so
   bumping the app version is the only step. */
const gradlePath = path.join(androidDir, 'app', 'build.gradle');
const { version: appVersion } = JSON.parse(readFileSync(path.join(pkgDir, 'package.json'), 'utf8'));
if (!appVersion) {
  console.error('packages/capacitor/package.json has no "version" to derive the versionCode from.');
  process.exit(1);
}
const [vMajor, vMinor, vPatch] = appVersion.split('-')[0].split('.').map(Number);
if (![vMajor, vMinor, vPatch].every(Number.isInteger) || vMinor >= 100 || vPatch >= 100) {
  console.error(`Cannot derive versionCode from "${appVersion}" (need MAJOR.MINOR.PATCH with MINOR and PATCH below 100).`);
  process.exit(1);
}
const versionCode = vMajor * 10000 + vMinor * 100 + vPatch;
const gradle = readFileSync(gradlePath, 'utf8').replace(
  /(versionCode\s+)\d+|versionName\s+"[^"]*"/g,
  (match) => (match.startsWith('versionCode') ? `versionCode ${versionCode}` : `versionName "${appVersion}"`),
);
if (!gradle.includes(`versionCode ${versionCode}`) || !gradle.includes(`versionName "${appVersion}"`)) {
  console.error('Could not set versionCode/versionName in android/app/build.gradle — the template layout changed.');
  process.exit(1);
}
writeFileSync(gradlePath, gradle);

/* Regenerate the native icon and splash resources from the committed
   artwork, so a freshly generated android project never ships the default
   Capacitor icon. */
const assetsCli = path.join(pkgDir, 'node_modules', '@capacitor', 'assets', 'bin', 'capacitor-assets');
if (!existsSync(assetsCli)) {
  console.error('capacitor-assets is not installed. Run pnpm install first.');
  process.exit(1);
}
const assets = spawnSync(process.execPath, [assetsCli, 'generate', '--android'], { cwd: pkgDir, stdio: 'inherit' });
if (assets.status !== 0) process.exit(assets.status ?? 1);

/* Rebuild the web assets and copy them into the native project first. Prefer
   the pnpm entry point over a shell so no arguments are re-parsed. */
const pnpmJs = process.env.npm_execpath;
const sync = pnpmJs && /pnpm/.test(pnpmJs)
  ? spawnSync(process.execPath, [pnpmJs, '--filter', '@photo-quest/capacitor', 'sync'], { cwd: pkgDir, stdio: 'inherit' })
  : spawnSync('pnpm', ['--filter', '@photo-quest/capacitor', 'sync'], { cwd: pkgDir, stdio: 'inherit', shell: true });
if (sync.status !== 0) process.exit(sync.status ?? 1);

const cli = path.join(pkgDir, 'node_modules', '@capacitor', 'cli', 'bin', 'capacitor');
if (type === 'APK' && !existsSync(cli)) {
  console.error('Capacitor CLI is not installed. Run pnpm install first.');
  process.exit(1);
}

/* No product flavor is configured; adding one changes these paths — the
   Capacitor CLI nests flavor output directories and file names. */
const output = type === 'AAB'
  ? path.join(pkgDir, 'android', 'app', 'build', 'outputs', 'bundle', 'release', 'app-release-signed.aab')
  : path.join(pkgDir, 'android', 'app', 'build', 'outputs', 'apk', 'release', 'app-release-signed.apk');
/* A failed earlier attempt can leave a zero-byte signed file behind. */
rmSync(output, { force: true });

const runStep = (cmd, args, opts) => {
  const step = spawnSync(cmd, args, { cwd: pkgDir, stdio: 'inherit', ...opts });
  if (step.error) {
    console.error(step.error.message);
    process.exit(1);
  }
  if (step.status !== 0) process.exit(step.status ?? 1);
};

if (type === 'APK') {
  /* Invoke the CLI through Node, without a shell: passwords and paths must not
     be subject to quoting or variable expansion. */
  runStep(process.execPath, [
    cli, 'build', 'android',
    '--androidreleasetype', 'APK',
    '--signing-type', 'apksigner',
    '--keystorepath', keystore,
    '--keystorepass', props.storePassword,
    '--keystorealias', props.keyAlias,
    '--keystorealiaspass', props.keyPassword,
  ]);
} else {
  /* Node refuses to spawn .bat files directly since CVE-2024-27980, so route
     through cmd.exe. The arguments are static; nothing is re-parsed. */
  const gradlew = process.platform === 'win32'
    ? ['cmd.exe', ['/c', path.join(androidDir, 'gradlew.bat')]]
    : [path.join(androidDir, 'gradlew')];
  runStep(gradlew[0], [...gradlew[1], ':app:bundleRelease'], { cwd: androidDir });
  runStep('jarsigner', [
    '-keystore', keystore,
    '-storepass', props.storePassword,
    '-keypass', props.keyPassword,
    '-sigalg', 'SHA256withRSA',
    '-digestalg', 'SHA-256',
    '-signedjar', output,
    path.join(path.dirname(output), 'app-release.aab'),
    props.keyAlias,
  ]);
}

console.log(`\nSigned ${type}: ${output}`);
