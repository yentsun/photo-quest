/**
 * @file POST /media/upload -- Accept media files shared or picked on a mobile
 * client and add them to the library.
 *
 * Kojo endpoint: registers route via the addHttpRoute op.
 *
 * Two body forms are accepted:
 *  - Raw binary body with the filename in `?fileName=...` (the mobile share
 *    target streams the file directly, avoiding base64 overhead). The request
 *    Content-Type is stored alongside the file only for reference; the media
 *    type is derived from the extension when scanned.
 *  - JSON `{ fileName, data }` with `data` as a base64 string (kept for simple
 *    clients that cannot stream).
 *
 * Files are written to UPLOAD_DIR (default: ~/PhotoQuest/Uploads), keeping
 * existing files intact by adding a numeric suffix when a name collides, and
 * the directory is scanned so the new item appears in the library.
 */

import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { SUPPORTED_EXTENSIONS } from '@photo-quest/shared';
import { json, parseBody } from '../src/http.js';

/** Directory that receives uploaded media. */
export function getUploadDir() {
  return process.env.UPLOAD_DIR || path.join(os.homedir(), 'PhotoQuest', 'Uploads');
}

/**
 * Strip directory components and characters invalid on Windows/Linux so a
 * shared display name cannot escape the upload directory. Exported for tests.
 */
export function sanitizeFileName(rawName) {
  const base = path.basename(String(rawName || '').replace(/\\/g, '/'));
  return base
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')
    .replace(/^\.+/, '')
    .trim();
}

/** Pick a non-colliding path for `fileName` in `dir`. */
function uniquePath(dir, fileName) {
  const ext = path.extname(fileName);
  const stem = fileName.slice(0, fileName.length - ext.length);
  let candidate = path.join(dir, fileName);
  let counter = 1;
  while (fs.existsSync(candidate)) {
    candidate = path.join(dir, `${stem} (${counter})${ext}`);
    counter++;
  }
  return candidate;
}

function validateFileName(rawName) {
  const name = sanitizeFileName(rawName);
  if (!name) return { error: 'Missing "fileName"' };
  const ext = path.extname(name).toLowerCase();
  if (!SUPPORTED_EXTENSIONS.includes(ext)) {
    return { error: `Unsupported media file type: ${ext || '(none)'}` };
  }
  return { name };
}

/**
 * Read a raw request body into a temporary file path. Small enough to stream
 * directly; no buffering of large videos in memory.
 */
async function writeRawBody(req, filePath) {
  const out = fs.createWriteStream(filePath, { flags: 'wx' });
  let bytes = 0;
  req.on('data', (chunk) => { bytes += chunk.length; });
  await pipeline(req, out);
  return bytes;
}

export default async (kojo, logger) => {
  kojo.ops.addHttpRoute({
    method: 'POST',
    pathname: '/media/upload',
  }, async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const contentType = String(req.headers['content-type'] || '').toLowerCase();
    const isJson = contentType.includes('application/json');
    let rawName = url.searchParams.get('fileName') || req.headers['x-file-name'] || '';
    let jsonBuffer = null;
    let jsonFileName = '';

    if (isJson) {
      try {
        const body = await parseBody(req);
        if (!body) return json(res, 400, { error: 'Missing request body' });
        jsonFileName = body.fileName || '';
        if (!body.data) return json(res, 400, { error: 'Missing required field: data' });
        jsonBuffer = Buffer.from(String(body.data), 'base64');
      } catch (err) {
        return json(res, 400, { error: err.message || 'Invalid JSON' });
      }
    }

    const validation = validateFileName(rawName || jsonFileName);
    if (validation.error) return json(res, 400, { error: validation.error });
    const fileName = validation.name;

    const uploadDir = getUploadDir();
    try {
      await fsp.mkdir(uploadDir, { recursive: true });
    } catch (err) {
      logger.error(`[POST /media/upload] mkdir failed: ${err.message}`);
      return json(res, 500, { error: 'Could not create upload directory' });
    }

    const targetPath = uniquePath(uploadDir, fileName);
    let bytesWritten = 0;

    try {
      if (isJson) {
        if (jsonBuffer.length === 0) return json(res, 400, { error: 'Empty file' });
        await fsp.writeFile(targetPath, jsonBuffer, { flag: 'wx' });
        bytesWritten = jsonBuffer.length;
      } else {
        bytesWritten = await writeRawBody(req, targetPath);
        if (bytesWritten === 0) {
          await fsp.rm(targetPath, { force: true });
          return json(res, 400, { error: 'Empty file' });
        }
      }
    } catch (err) {
      await fsp.rm(targetPath, { force: true }).catch(() => {});
      if (err.code === 'EEXIST') {
        return json(res, 409, { error: 'File already exists' });
      }
      logger.error(`[POST /media/upload] write failed: ${err.message}`);
      return json(res, 500, { error: 'Could not save uploaded file' });
    }

    try {
      const result = await kojo.ops.scanMedia(uploadDir);
      logger.info(`[POST /media/upload] ${path.basename(targetPath)} (${(bytesWritten / 1024).toFixed(1)} KB)`);
      json(res, 200, {
        ok: true,
        fileName: path.basename(targetPath),
        path: targetPath,
        scanId: result?.scanId,
        total: result?.total ?? 0,
      });
    } catch (err) {
      logger.error(`[POST /media/upload] scan failed: ${err.message}`);
      json(res, 500, { error: `File saved but scanning failed: ${err.message}` });
    }
  });
};
