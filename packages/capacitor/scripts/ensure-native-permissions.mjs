/**
 * @file Patches the generated native projects with the hand-written pieces
 * they need: camera permission for the connect screen QR scanner, and the
 * Android share target (intent filters + local ShareTarget plugin).
 *
 * `packages/capacitor/android/` and `ios/` are generated locally by
 * `cap add android` / `cap add ios`, so edits made there are lost on
 * regeneration. This runs after `cap sync` to apply them idempotently.
 */

import { copyFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const pkgDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function ensureAndroidCameraPermission() {
  const manifestPath = path.join(pkgDir, 'android', 'app', 'src', 'main', 'AndroidManifest.xml');
  if (!existsSync(manifestPath)) {
    /* No Android project yet (e.g. only iOS is being set up); nothing to patch. */
    return;
  }

  const manifest = readFileSync(manifestPath, 'utf8');
  if (/<uses-permission[^>]*android:name="android\.permission\.CAMERA"/.test(manifest)) {
    return;
  }

  if (!manifest.includes('</manifest>')) {
    console.error(`Could not add CAMERA permission: </manifest> not found in ${manifestPath}`);
    process.exit(1);
  }

  const updated = manifest.replace(
    '</manifest>',
    '    <!-- Camera access for scanning the desktop server QR code -->\n    <uses-permission android:name="android.permission.CAMERA" />\n</manifest>',
  );
  writeFileSync(manifestPath, updated);
  console.log('Added CAMERA permission to AndroidManifest.xml');
}

function buildShareIntentFilters(indent) {
  const inner = `${indent}    `;
  return [
    `${indent}<intent-filter>`,
    `${inner}<action android:name="android.intent.action.SEND" />`,
    `${inner}<category android:name="android.intent.category.DEFAULT" />`,
    `${inner}<data android:mimeType="image/*" />`,
    `${inner}<data android:mimeType="video/*" />`,
    `${inner}<data android:mimeType="text/plain" />`,
    `${indent}</intent-filter>`,
    `${indent}<intent-filter>`,
    `${inner}<action android:name="android.intent.action.SEND_MULTIPLE" />`,
    `${inner}<category android:name="android.intent.category.DEFAULT" />`,
    `${inner}<data android:mimeType="image/*" />`,
    `${inner}<data android:mimeType="video/*" />`,
    `${indent}</intent-filter>`,
  ].join('\n');
}

function ensureAndroidShareTarget() {
  const androidDir = path.join(pkgDir, 'android');
  const manifestPath = path.join(androidDir, 'app', 'src', 'main', 'AndroidManifest.xml');
  if (!existsSync(manifestPath)) return;

  const manifest = readFileSync(manifestPath, 'utf8');
  if (!manifest.includes('android.intent.action.SEND')) {
    const closing = /^([ \t]*)<\/activity>/m.exec(manifest);
    if (!closing) {
      console.error(`Could not add share intent filters: </activity> not found in ${manifestPath}`);
      process.exit(1);
    }
    const filters = buildShareIntentFilters(`${closing[1]}    `);
    const updated = manifest.replace(
      closing[0],
      `${filters}\n${closing[0]}`,
    );
    writeFileSync(manifestPath, updated);
    console.log('Added share intent filters to AndroidManifest.xml');
  }

  const javaDir = path.join(androidDir, 'app', 'src', 'main', 'java', 'com', 'photoquest', 'app');
  if (!existsSync(javaDir)) {
    console.error(`Could not install share plugin: ${javaDir} not found`);
    process.exit(1);
  }
  const nativeDir = path.join(pkgDir, 'native', 'android');
  for (const file of ['MainActivity.java', 'ShareTargetPlugin.java']) {
    const source = path.join(nativeDir, file);
    const target = path.join(javaDir, file);
    const sourceContent = readFileSync(source, 'utf8');
    const targetContent = existsSync(target) ? readFileSync(target, 'utf8') : null;
    if (sourceContent !== targetContent) {
      copyFileSync(source, target);
      console.log(`Updated ${file}`);
    }
  }
}

function ensureIosCameraPermission() {
  const plistPath = path.join(pkgDir, 'ios', 'App', 'App', 'Info.plist');
  if (!existsSync(plistPath)) {
    /* No iOS project yet; nothing to patch. */
    return;
  }

  const plist = readFileSync(plistPath, 'utf8');
  if (plist.includes('<key>NSCameraUsageDescription</key>')) {
    return;
  }

  /* Insert into the top-level dict, before its closing tag, preserving indent. */
  const closing = /(\r?\n)([ \t]*)<\/dict>(\s*<\/plist>\s*)$/;
  const match = closing.exec(plist);
  if (!match) {
    console.error(`Could not add NSCameraUsageDescription: top-level </dict> not found in ${plistPath}`);
    process.exit(1);
  }
  const [, nl, indent, tail] = match;
  const entry = [
    `${indent}\t<key>NSCameraUsageDescription</key>`,
    `${indent}\t<string>Scan the QR code shown in Photo Quest on your desktop.</string>`,
  ].join(nl);
  const updated = plist.replace(
    closing,
    () => `${nl}${entry}${nl}${indent}</dict>${tail}`,
  );
  writeFileSync(plistPath, updated);
  console.log('Added NSCameraUsageDescription to Info.plist');
}

ensureAndroidCameraPermission();
ensureAndroidShareTarget();
ensureIosCameraPermission();
