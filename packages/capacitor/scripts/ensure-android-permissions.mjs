/**
 * @file Ensures the generated Android manifest declares the camera permission
 * the connect screen's QR scanner needs.
 *
 * `packages/capacitor/android/` is generated locally by `cap add android`, so
 * edits made there are lost on regeneration. This runs after `cap sync` to add
 * the permission idempotently.
 */

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const pkgDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const manifestPath = path.join(pkgDir, 'android', 'app', 'src', 'main', 'AndroidManifest.xml');

if (!existsSync(manifestPath)) {
  /* No Android project yet (e.g. only iOS is being set up); nothing to patch. */
  process.exit(0);
}

const manifest = readFileSync(manifestPath, 'utf8');
if (/<uses-permission[^>]*android:name="android\.permission\.CAMERA"/.test(manifest)) {
  process.exit(0);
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
