/**
 * @file Ensures the generated native projects declare the camera permission
 * the connect screen's QR scanner needs: `CAMERA` in the Android manifest and
 * `NSCameraUsageDescription` in the iOS Info.plist.
 *
 * `packages/capacitor/android/` and `ios/` are generated locally by
 * `cap add android` / `cap add ios`, so edits made there are lost on
 * regeneration. This runs after `cap sync` to add the permissions idempotently.
 */

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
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
ensureIosCameraPermission();
