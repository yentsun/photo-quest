/**
 * @file Tests for POST /media/upload.
 */

import test from 'node:test';
import { Readable } from 'node:stream';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import endpoint_post_upload, { sanitizeFileName } from '../endpoints/39_post_media_upload.js';

function mockRes() {
  const res = { _status: 200, _body: null };
  res.writeHead = (status) => { res._status = status; };
  res.end = (body) => { res._body = body ? JSON.parse(body) : null; };
  return res;
}

async function setup() {
  const uploadDir = mkdtempSync(path.join(os.tmpdir(), 'pqs-upload-'));
  process.env.UPLOAD_DIR = uploadDir;
  const routes = [];
  const imported = [];
  const kojo = {
    ops: {
      addHttpRoute: (config, handler) => routes.push({ ...config, handler }),
      importUploadedFile: async (filePath) => { imported.push(filePath); return { scanId: 7, total: 1 }; },
    },
  };
  await endpoint_post_upload(kojo, { info() {}, error() {}, debug() {} });
  return { uploadDir, routes, imported };
}

function rawReq(url, bytes, contentType = 'application/octet-stream') {
  const req = Readable.from([bytes]);
  req.method = 'POST';
  req.url = url;
  req.headers = { host: 'localhost', 'content-type': contentType };
  return req;
}

test('POST /media/upload raw body saves file and queues only that file for import', async (t) => {
  const { uploadDir, routes, imported } = await setup();
  try {
    const route = routes.find(r => r.pathname === '/media/upload');
    const res = mockRes();
    await route.handler(rawReq('/media/upload?fileName=beach%20photo.jpg', Buffer.from('jpeg-bytes'), 'image/jpeg'), res);

    t.assert.strictEqual(res._status, 200);
    t.assert.strictEqual(res._body.fileName, 'beach photo.jpg');
    t.assert.strictEqual(res._body.scanId, 7);
    t.assert.strictEqual(imported[0], path.join(uploadDir, 'beach photo.jpg'));
    t.assert.strictEqual(readFileSync(path.join(uploadDir, 'beach photo.jpg'), 'utf8'), 'jpeg-bytes');
  } finally {
    rmSync(uploadDir, { recursive: true, force: true });
  }
});

test('POST /media/upload keeps existing file and adds a numeric suffix', async (t) => {
  const { uploadDir, routes } = await setup();
  try {
    const route = routes.find(r => r.pathname === '/media/upload');
    await route.handler(rawReq('/media/upload?fileName=clip.mp4', Buffer.from('one')), mockRes());
    const res = mockRes();
    await route.handler(rawReq('/media/upload?fileName=clip.mp4', Buffer.from('two')), res);

    t.assert.strictEqual(res._body.fileName, 'clip (1).mp4');
    t.assert.deepStrictEqual(readdirSync(uploadDir).sort(), ['clip (1).mp4', 'clip.mp4']);
    t.assert.strictEqual(readFileSync(path.join(uploadDir, 'clip.mp4'), 'utf8'), 'one');
  } finally {
    rmSync(uploadDir, { recursive: true, force: true });
  }
});

test('POST /media/upload rejects unsupported extensions and missing filename', async (t) => {
  const { uploadDir, routes } = await setup();
  try {
    const route = routes.find(r => r.pathname === '/media/upload');
    const badType = mockRes();
    await route.handler(rawReq('/media/upload?fileName=notes.txt', Buffer.from('x')), badType);
    t.assert.strictEqual(badType._status, 400);

    const noName = mockRes();
    await route.handler(rawReq('/media/upload', Buffer.from('x')), noName);
    t.assert.strictEqual(noName._status, 400);
  } finally {
    rmSync(uploadDir, { recursive: true, force: true });
  }
});

test('POST /media/upload accepts JSON base64 bodies', async (t) => {
  const { uploadDir, routes } = await setup();
  try {
    const route = routes.find(r => r.pathname === '/media/upload');
    const req = rawReq('/media/upload', Buffer.from(JSON.stringify({
      fileName: 'pic.png',
      data: Buffer.from('png-bytes').toString('base64'),
    })), 'application/json');
    const res = mockRes();
    await route.handler(req, res);
    t.assert.strictEqual(res._status, 200);
    t.assert.strictEqual(readFileSync(path.join(uploadDir, 'pic.png'), 'utf8'), 'png-bytes');
  } finally {
    rmSync(uploadDir, { recursive: true, force: true });
  }
});

test('sanitizeFileName strips paths and reserved characters', (t) => {
  t.assert.strictEqual(sanitizeFileName('../../evil.jpg'), 'evil.jpg');
  t.assert.strictEqual(sanitizeFileName('D:\\Photos\\a:b?.png'), 'a_b_.png');
  t.assert.strictEqual(sanitizeFileName('.hidden.mp4'), 'hidden.mp4');
});
