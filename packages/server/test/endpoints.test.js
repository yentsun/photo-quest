/**
 * @file Integration tests for HTTP endpoints.
 *
 * Tests endpoint handlers directly with mock req/res objects.
 */

import test from 'node:test';
import { Writable } from 'node:stream';
import { DatabaseSync as Database } from 'node:sqlite';
import { CREATE_MEDIA_TABLE, CREATE_JOBS_TABLE, CREATE_FOLDERS_TABLE } from '@photo-quest/shared';
import config from '@photo-quest/shared/config.js';

// Import endpoint handlers
import endpoint_get_media from '../endpoints/10_get_media.js';
import endpoint_get_media_id from '../endpoints/20_get_media_id.js';
import endpoint_get_media_id_duplicates from '../endpoints/21_get_media_id_duplicates.js';
import endpoint_get_duplicates from '../endpoints/93_get_duplicates.js';
import endpoint_get_failed from '../endpoints/96_get_failed.js';
import endpoint_post_failed_repair from '../endpoints/97_post_failed_repair.js';
import endpoint_post_duplicates_merge from '../endpoints/94_post_duplicates_merge.js';
import endpoint_post_duplicates_delete from '../endpoints/95_post_duplicates_delete.js';
import endpoint_patch_like from '../endpoints/25_patch_media_id_like.js';
import endpoint_delete_likes from '../endpoints/26_delete_media_id_likes.js';
import endpoint_post_scan from '../endpoints/30_post_media_scan.js';
import endpoint_post_add from '../endpoints/35_post_media_add.js';
import endpoint_delete from '../endpoints/40_delete_media_id.js';
import endpoint_delete_folder from '../endpoints/45_delete_media_folder.js';
import endpoint_patch_folder from '../endpoints/16_patch_folder_id.js';
import endpoint_patch_media_thumbnail from '../endpoints/17_patch_media_id_thumbnail.js';
import endpoint_patch_media_effect from '../endpoints/31_patch_media_id_effect.js';
import endpoint_get_storage from '../endpoints/85_get_storage.js';
import endpoint_get_storage_backup from '../endpoints/86_get_storage_backup.js';
import endpoint_get_storage_manifest from '../endpoints/87_get_storage_manifest.js';

let db;
let kojo;
let routes;
let lastListMediaOpts;

/* ------------------------------------------------------------------ */
/*  Setup                                                              */
/* ------------------------------------------------------------------ */

async function setup() {
  db = new Database(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec(CREATE_MEDIA_TABLE);
  db.exec(CREATE_JOBS_TABLE);
  db.exec(CREATE_FOLDERS_TABLE);
  /* The real database gains `tags` through a migration (see src/db.js), so the
     fixture needs it too for endpoints that read the column. */
  db.exec("ALTER TABLE media ADD COLUMN tags TEXT NOT NULL DEFAULT '[]'");
  db.exec('ALTER TABLE media ADD COLUMN effect_config TEXT');

  routes = [];
  lastListMediaOpts = null;

  kojo = {
    get: (key) => {
      if (key === 'db') return db;
      if (key === 'routes') return routes;
    },
    set: () => {},
    ops: {
      addHttpRoute: (config, handler) => {
        routes.push({ ...config, handler });
      },
      listMedia: function(opts = {}) {
        lastListMediaOpts = opts;
        if (opts.daysOnly) {
          return {
            days: [
              { day: '2026-10-02', count: 3 },
              { day: '2026-10-01', count: 2 },
            ],
          };
        }
        const { total } = db.prepare('SELECT COUNT(*) AS total FROM media').get();
        const items = db.prepare('SELECT * FROM media ORDER BY created_at DESC').all();
        return { items, total };
      },
      listMediaIds: function() {
        return db.prepare('SELECT id FROM media WHERE hidden = 0 ORDER BY id').all().map(r => r.id);
      },
      listDuplicates: function({ countOnly = false } = {}) {
        const rows = db.prepare(`
          SELECT * FROM media
          WHERE hidden = 0 AND hash IS NOT NULL AND hash != ''
            AND hash IN (
              SELECT hash FROM media WHERE hidden = 0 AND hash IS NOT NULL AND hash != ''
              GROUP BY hash HAVING COUNT(*) > 1
            )
          ORDER BY hash
        `).all();
        const groupsByHash = new Map();
        for (const row of rows) {
          const g = groupsByHash.get(row.hash) || { hash: row.hash, items: [] };
          g.items.push(row);
          groupsByHash.set(row.hash, g);
        }
        const groups = [...groupsByHash.values()].map(g => ({ ...g, count: g.items.length, ids: g.items.map(item => item.id) }));
        if (countOnly) {
          let copyCount = 0;
          for (const g of groups) copyCount += g.count - 1;
          return { groupCount: groups.length, copyCount };
        }
        return { groups };
      },
      mergeDuplicates: function({ ids }) {
        if (!Array.isArray(ids) || ids.length < 2) return { error: 'ids are required', status: 400 };
        const items = db.prepare(`SELECT * FROM media WHERE id IN (${ids.map(() => '?').join(', ')}) AND hidden = 0`).all(...ids);
        if (items.length !== ids.length) return { error: 'No duplicate group for these ids', status: 400 };
        return { media: items[0], merged: items.length - 1, removedIds: items.slice(1).map(i => i.id), deletedFiles: items.length - 1 };
      },
      deleteDuplicates: function({ ids }) {
        if (!Array.isArray(ids) || ids.length < 2) return { error: 'ids are required', status: 400 };
        const items = db.prepare(`SELECT id FROM media WHERE id IN (${ids.map(() => '?').join(', ')}) AND hidden = 0`).all(...ids);
        return { deleted: items.length, removedIds: items.map(i => i.id), deletedFiles: items.length };
      },
      getMediaById: function(id) {
        return db.prepare('SELECT * FROM media WHERE id = ?').get(Number(id)) || null;
      },
      updateEffect: function(id, config) {
        const json = config == null ? null : JSON.stringify(config);
        const result = db.prepare("UPDATE media SET effect_config = ?, updated_at = datetime('now') WHERE id = ?").run(json, Number(id));
        if (result.changes === 0) return null;
        const media = db.prepare('SELECT * FROM media WHERE id = ?').get(Number(id));
        media.effect_config = media.effect_config ? JSON.parse(media.effect_config) : null;
        return media;
      },
      getMediaDuplicates: function(id) {
        const media = db.prepare('SELECT id, hash FROM media WHERE id = ? AND hidden = 0').get(Number(id));
        if (!media || !media.hash) return { hash: null, ids: [], count: 0, items: [] };
        const items = db.prepare('SELECT * FROM media WHERE hidden = 0 AND hash = ?').all(media.hash);
        if (items.length < 2) return { hash: media.hash, ids: [], count: 0, items: [] };
        return { hash: media.hash, ids: items.map(i => i.id), count: items.length, items };
      },
      listFailed: function({ countOnly = false, limit, offset } = {}) {
        /* The endpoint tests have no real files on disk, so a row counts as
           failed when its status is 'error' (keeps the mock deterministic). */
        const rows = db.prepare("SELECT * FROM media WHERE hidden = 0 AND status = 'error'").all();
        const byKey = new Map();
        for (const row of rows) {
          const key = row.hash || `id:${row.id}`;
          const g = byKey.get(key) || { key, hash: row.hash, failedIds: [], items: [] };
          g.failedIds.push(row.id);
          g.items.push({ ...row, health: 'error' });
          byKey.set(key, g);
        }
        const groups = [...byKey.values()].map(g => ({ ...g, failedCount: g.failedIds.length, siblingCount: 0 }));
        if (countOnly) return { groupCount: groups.length, failedCount: rows.length };
        const safeLimit = limit > 0 ? limit : 25;
        const safeOffset = offset >= 0 ? offset : 0;
        return { groups: groups.slice(safeOffset, safeOffset + safeLimit), groupCount: groups.length, failedCount: rows.length };
      },
      repairFailed: function({ ids, all = false } = {}) {
        const targets = all
          ? db.prepare("SELECT id FROM media WHERE hidden = 0 AND status = 'error'").all()
          : (ids || []).map(id => ({ id }));
        return { repaired: targets.length, restored: targets.length, requeued: 0, unrepairable: 0, results: [] };
      },
      likeMedia: function(id, count = 1) {
        const existing = db.prepare('SELECT likes FROM media WHERE id = ?').get(Number(id));
        if (!existing) return null;
        const newlyLiked = existing.likes === 0;
        db.prepare('UPDATE media SET likes = likes + ? WHERE id = ?').run(Number(count) || 1, Number(id));
        const media = this.getMediaById(id);
        if (newlyLiked) {
          const { total } = db.prepare('SELECT COUNT(*) AS total FROM media WHERE hidden = 0 AND likes > 0').get();
          media.likedCount = total;
        }
        return media;
      },
      removeMedia: function(id) {
        const result = db.prepare('DELETE FROM media WHERE id = ?').run(Number(id));
        return { deleted: result.changes > 0 };
      },
      resetLikes: function(id) {
        const existing = db.prepare('SELECT likes FROM media WHERE id = ?').get(Number(id));
        if (!existing) return null;
        const wasLiked = (existing.likes || 0) > 0;
        db.prepare("UPDATE media SET likes = 0, updated_at = datetime('now') WHERE id = ?").run(Number(id));
        const media = this.getMediaById(id);
        if (wasLiked) {
          const { total } = db.prepare('SELECT COUNT(*) AS total FROM media WHERE hidden = 0 AND likes > 0').get();
          media.likedCount = total;
        }
        return media;
      },
      addMedia: function(folderId, folderName, files) {
        let added = 0;
        for (const file of files) {
          const ext = file.name.match(/\.[^.]+$/)?.[0]?.toLowerCase() || '';
          const title = file.name.replace(/\.[^.]+$/, '');
          const isImage = ['.jpg', '.jpeg', '.png', '.gif', '.webp'].includes(ext);
          const mediaPath = `${folderId}:${file.path}`;

          const result = db.prepare(
            'INSERT OR IGNORE INTO media (path, title, type, folder, status) VALUES (?, ?, ?, ?, ?)'
          ).run(mediaPath, title, isImage ? 'image' : 'video', folderName, 'ready');
          if (result.changes > 0) added++;
        }
        return { added };
      },

    },
  };

  const logger = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} };

  // Register endpoints
  await endpoint_get_media(kojo, logger);
  await endpoint_get_media_id(kojo, logger);
  await endpoint_get_media_id_duplicates(kojo, logger);
  await endpoint_get_duplicates(kojo, logger);
  await endpoint_get_failed(kojo, logger);
  await endpoint_post_failed_repair(kojo, logger);
  await endpoint_post_duplicates_merge(kojo, logger);
  await endpoint_post_duplicates_delete(kojo, logger);
  await endpoint_patch_like(kojo, logger);
  await endpoint_delete_likes(kojo, logger);
  await endpoint_post_add(kojo, logger);
  await endpoint_delete(kojo, logger);
  await endpoint_delete_folder(kojo, logger);
  await endpoint_patch_folder(kojo, logger);
  await endpoint_patch_media_thumbnail(kojo, logger);
  await endpoint_patch_media_effect(kojo, logger);
  await endpoint_get_storage(kojo, logger);
  await endpoint_get_storage_backup(kojo, logger);
  await endpoint_get_storage_manifest(kojo, logger);
}

function mockRes() {
  const res = {
    _status: null,
    _headers: {},
    _body: null,
    writeHead(status, headers = {}) {
      res._status = status;
      Object.assign(res._headers, headers);
    },
    setHeader(key, val) {
      res._headers[key] = val;
    },
    end(data) {
      res._body = data ? JSON.parse(data) : null;
    },
  };
  return res;
}

/** Response mock that captures a raw (non-JSON) body. */
function mockRawRes() {
  const res = {
    _status: null,
    _headers: {},
    _body: null,
    writeHead(status, headers = {}) {
      res._status = status;
      Object.assign(res._headers, headers);
    },
    setHeader(key, val) {
      res._headers[key] = val;
    },
    end(data) {
      res._body = data ?? null;
    },
  };
  return res;
}

/** Writable response mock for handlers that stream a file. */
function mockStreamRes() {
  const res = new Writable({
    write(chunk, _encoding, callback) {
      res._chunks.push(Buffer.from(chunk));
      callback();
    },
  });
  res._chunks = [];
  res._status = null;
  res._headers = {};
  res.writeHead = (status, headers = {}) => {
    res._status = status;
    Object.assign(res._headers, headers);
  };
  res.setHeader = (key, val) => { res._headers[key] = val; };
  return res;
}

function mockReq(method, path, body = null, params = {}) {
  const listeners = {};
  return {
    method,
    url: path,
    headers: { host: `localhost:${config.serverPort}` },
    params,
    on(event, cb) { listeners[event] = cb; },
    emit() {
      if (body) listeners.data?.(Buffer.from(JSON.stringify(body)));
      listeners.end?.();
    },
  };
}

function findRoute(method, pathname) {
  return routes.find(r => r.method === method && r.pathname === pathname);
}

/* ------------------------------------------------------------------ */
/*  Tests                                                              */
/* ------------------------------------------------------------------ */

test('GET /media', async (t) => {
  await setup();

  await t.test('returns empty result initially', async () => {
    const route = findRoute('GET', '/media');
    const req = mockReq('GET', '/media');
    const res = mockRes();

    await route.handler(req, res);

    t.assert.strictEqual(res._status, 200);
    t.assert.deepStrictEqual(res._body.items, []);
    t.assert.strictEqual(res._body.total, 0);
  });

  await t.test('returns added items', async () => {
    // Add items directly
    db.exec("INSERT INTO media (path, title, type, status) VALUES ('test.jpg', 'Test', 'image', 'ready')");

    const route = findRoute('GET', '/media');
    const req = mockReq('GET', '/media');
    const res = mockRes();

    await route.handler(req, res);

    t.assert.strictEqual(res._status, 200);
    t.assert.strictEqual(res._body.items.length, 1);
    t.assert.strictEqual(res._body.items[0].title, 'Test');
    t.assert.strictEqual(res._body.total, 1);
  });

  await t.test('?ids=1 returns just the visible media ids', async () => {
    const route = findRoute('GET', '/media');
    const req = mockReq('GET', '/media?ids=1');
    const res = mockRes();

    await route.handler(req, res);

    t.assert.strictEqual(res._status, 200);
    t.assert.ok(Array.isArray(res._body.ids));
    t.assert.strictEqual(res._body.ids.length, 1);
    t.assert.strictEqual('items' in res._body, false);
  });

  await t.test('forwards the date range and paging params', async () => {
    const route = findRoute('GET', '/media');
    const req = mockReq('GET', '/media?from=2026-10-01&to=2026-10-31&limit=60&offset=120');
    const res = mockRes();

    await route.handler(req, res);

    t.assert.strictEqual(res._status, 200);
    t.assert.strictEqual(lastListMediaOpts.from, '2026-10-01');
    t.assert.strictEqual(lastListMediaOpts.to, '2026-10-31');
    t.assert.strictEqual(lastListMediaOpts.limit, 60);
    t.assert.strictEqual(lastListMediaOpts.offset, 120);
  });

  await t.test('?days=1 returns per-day totals for the same filters', async () => {
    const route = findRoute('GET', '/media');
    const req = mockReq('GET', '/media?days=1&from=2026-10-01&to=2026-10-02&type=image');
    const res = mockRes();

    await route.handler(req, res);

    t.assert.strictEqual(res._status, 200);
    t.assert.deepStrictEqual(res._body.days, [
      { day: '2026-10-02', count: 3 },
      { day: '2026-10-01', count: 2 },
    ]);
    t.assert.strictEqual(lastListMediaOpts.daysOnly, true);
    t.assert.strictEqual(lastListMediaOpts.from, '2026-10-01');
    t.assert.strictEqual(lastListMediaOpts.to, '2026-10-02');
    t.assert.strictEqual(lastListMediaOpts.type, 'image');
  });

  await t.test('?undated=1 asks for rows without a parseable day', async () => {
    const route = findRoute('GET', '/media');
    const req = mockReq('GET', '/media?undated=1&limit=60&offset=0');
    const res = mockRes();

    await route.handler(req, res);

    t.assert.strictEqual(res._status, 200);
    t.assert.strictEqual(lastListMediaOpts.undated, true);
    t.assert.strictEqual(lastListMediaOpts.from, undefined);
    t.assert.strictEqual(lastListMediaOpts.limit, 60);
    t.assert.strictEqual(lastListMediaOpts.offset, 0);
  });
});

test('GET /media/:id', async (t) => {
  await setup();

  await t.test('returns 404 for non-existent', async () => {
    const route = findRoute('GET', '/media/:id');
    const req = mockReq('GET', '/media/999');
    const res = mockRes();

    await route.handler(req, res, { id: '999' });

    t.assert.strictEqual(res._status, 404);
  });

  await t.test('returns specific item', async () => {
    const { lastInsertRowid: id } = db.prepare("INSERT INTO media (path, title, type, status) VALUES ('x.jpg', 'X', 'image', 'ready')").run();

    const route = findRoute('GET', '/media/:id');
    const req = mockReq('GET', `/media/${id}`);
    const res = mockRes();

    await route.handler(req, res, { id: String(id) });

    t.assert.strictEqual(res._status, 200);
    t.assert.strictEqual(res._body.title, 'X');
  });
});

test('GET /media/:id/duplicates', async (t) => {
  await setup();

  await t.test('returns no copies for an item without duplicates', async () => {
    const { lastInsertRowid: id } = db.prepare("INSERT INTO media (path, title, type, status, hash) VALUES ('/solo.jpg', 'Solo', 'image', 'ready', 'solo')").run();

    const route = findRoute('GET', '/media/:id/duplicates');
    const req = mockReq('GET', `/media/${id}/duplicates`);
    const res = mockRes();

    await route.handler(req, res, { id: String(id) });

    t.assert.strictEqual(res._status, 200);
    t.assert.strictEqual(res._body.count, 0);
    t.assert.deepStrictEqual(res._body.ids, []);
  });

  await t.test('returns every copy for a duplicated item', async () => {
    const a = db.prepare("INSERT INTO media (path, title, type, status, hash) VALUES ('/dup-a.jpg', 'A', 'image', 'ready', 'same')").run().lastInsertRowid;
    const b = db.prepare("INSERT INTO media (path, title, type, status, hash) VALUES ('/dup-b.jpg', 'B', 'image', 'ready', 'same')").run().lastInsertRowid;

    const route = findRoute('GET', '/media/:id/duplicates');
    const req = mockReq('GET', `/media/${a}/duplicates`);
    const res = mockRes();

    await route.handler(req, res, { id: String(a) });

    t.assert.strictEqual(res._status, 200);
    t.assert.strictEqual(res._body.count, 2);
    t.assert.deepStrictEqual([...res._body.ids].sort((x, y) => x - y), [a, b]);
  });
});

test('PATCH /media/:id/like', async (t) => {
  await setup();

  await t.test('increments like count', async () => {
    const { lastInsertRowid: id } = db.prepare("INSERT INTO media (path, title, type, status, likes) VALUES ('like.jpg', 'Like', 'image', 'ready', 0)").run();

    const route = findRoute('PATCH', '/media/:id/like');
    const req = mockReq('PATCH', `/media/${id}/like`);
    const res = mockRes();

    await route.handler(req, res, { id: String(id) });

    t.assert.strictEqual(res._status, 200);
    t.assert.strictEqual(res._body.likes, 1);
    t.assert.strictEqual(res._body.likedCount, 1);

    // Like again
    const res2 = mockRes();
    await route.handler(req, res2, { id: String(id) });
    t.assert.strictEqual(res2._body.likes, 2);
    t.assert.strictEqual('likedCount' in res2._body, false);
  });

  await t.test('?count=N adds N likes in one request', async () => {
    const { lastInsertRowid: id } = db.prepare("INSERT INTO media (path, title, type, status, likes) VALUES ('batch.jpg', 'Batch', 'image', 'ready', 0)").run();

    const route = findRoute('PATCH', '/media/:id/like');
    const req = mockReq('PATCH', `/media/${id}/like?count=5`);
    const res = mockRes();

    await route.handler(req, res, { id: String(id) });

    t.assert.strictEqual(res._status, 200);
    t.assert.strictEqual(res._body.likes, 5);
    t.assert.strictEqual(typeof res._body.likedCount, 'number');
  });

  await t.test('returns 404 for non-existent', async () => {
    const route = findRoute('PATCH', '/media/:id/like');
    const req = mockReq('PATCH', '/media/99999/like');
    const res = mockRes();

    await route.handler(req, res, { id: '99999' });

    t.assert.strictEqual(res._status, 404);
  });
});

test('DELETE /media/:id/likes', async (t) => {
  await setup();

  await t.test('resets the like count to zero', async () => {
    const { lastInsertRowid: id } = db.prepare("INSERT INTO media (path, title, type, status, likes) VALUES ('reset.jpg', 'Reset', 'image', 'ready', 7)").run();

    const route = findRoute('DELETE', '/media/:id/likes');
    const req = mockReq('DELETE', `/media/${id}/likes`);
    const res = mockRes();

    await route.handler(req, res, { id: String(id) });

    t.assert.strictEqual(res._status, 200);
    t.assert.strictEqual(res._body.likes, 0);
    t.assert.strictEqual(res._body.likedCount, 0);
  });

  await t.test('returns 404 for non-existent', async () => {
    const route = findRoute('DELETE', '/media/:id/likes');
    const req = mockReq('DELETE', '/media/99999/likes');
    const res = mockRes();

    await route.handler(req, res, { id: '99999' });

    t.assert.strictEqual(res._status, 404);
  });
});

test('POST /media/add', async (t) => {
  await setup();

  await t.test('adds media items', async () => {
    const route = findRoute('POST', '/media/add');
    const req = mockReq('POST', '/media/add', {
      folderId: 'folder-123',
      folderName: 'Photos',
      files: [
        { name: 'a.jpg', path: 'a.jpg' },
        { name: 'b.mp4', path: 'b.mp4' },
      ],
    });
    const res = mockRes();

    const promise = route.handler(req, res);
    req.emit();
    await promise;

    t.assert.strictEqual(res._status, 200);
    t.assert.strictEqual(res._body.added, 2);
  });

  await t.test('validates required fields', async () => {
    const route = findRoute('POST', '/media/add');
    const req = mockReq('POST', '/media/add', { folderId: 'test' });
    const res = mockRes();

    const promise = route.handler(req, res);
    req.emit();
    await promise;

    t.assert.strictEqual(res._status, 400);
  });
});

test('DELETE /media/:id', async (t) => {
  await setup();

  await t.test('removes item', async () => {
    const { lastInsertRowid: id } = db.prepare("INSERT INTO media (path, title, type, status) VALUES ('del.jpg', 'Del', 'image', 'ready')").run();

    const route = findRoute('DELETE', '/media/:id');
    const req = mockReq('DELETE', `/media/${id}`);
    const res = mockRes();

    await route.handler(req, res, { id: String(id) });

    t.assert.strictEqual(res._status, 200);
    t.assert.strictEqual(res._body.deleted, true);
  });

  await t.test('returns 404 for non-existent', async () => {
    const route = findRoute('DELETE', '/media/:id');
    const req = mockReq('DELETE', '/media/99999');
    const res = mockRes();

    await route.handler(req, res, { id: '99999' });

    t.assert.strictEqual(res._status, 404);
  });
});

test('DELETE /media/folder/:id', async (t) => {
  await setup();

  await t.test('returns 404 for non-existent folder', async () => {
    const route = findRoute('DELETE', '/media/folder/:id');
    const req = mockReq('DELETE', '/media/folder/999');
    const res = mockRes();

    await route.handler(req, res, { id: '999' });

    t.assert.strictEqual(res._status, 404);
  });

  await t.test('hides media in the folder', async () => {
    db.prepare("INSERT INTO folders (path) VALUES (?)").run('D:\\photos');
    const folderId = db.prepare("SELECT id FROM folders WHERE path = ?").get('D:\\photos').id;
    db.prepare("INSERT INTO media (path, title, type, status, folder) VALUES (?, ?, ?, ?, ?)").run('D:\\photos\\a.jpg', 'A', 'image', 'ready', 'D:\\photos');
    db.prepare("INSERT INTO media (path, title, type, status, folder) VALUES (?, ?, ?, ?, ?)").run('D:\\photos\\b.jpg', 'B', 'image', 'ready', 'D:\\photos');

    const route = findRoute('DELETE', '/media/folder/:id');
    const req = mockReq('DELETE', `/media/folder/${folderId}`);
    const res = mockRes();

    await route.handler(req, res, { id: String(folderId) });

    t.assert.strictEqual(res._status, 200);
    t.assert.strictEqual(res._body.hidden, 2);

    /* Verify media is hidden. */
    const visible = db.prepare("SELECT COUNT(*) as c FROM media WHERE folder = ? AND hidden = 0").get('D:\\photos');
    t.assert.strictEqual(visible.c, 0);
  });

  await t.test('hides media in subfolders too', async () => {
    db.prepare("INSERT INTO folders (path) VALUES (?)").run('D:\\root');
    db.prepare("INSERT INTO folders (path) VALUES (?)").run('D:\\root\\sub');
    db.prepare("INSERT INTO folders (path) VALUES (?)").run('D:\\root\\sub\\deep');
    const folderId = db.prepare("SELECT id FROM folders WHERE path = ?").get('D:\\root').id;

    db.prepare("INSERT INTO media (path, title, type, status, folder) VALUES (?, ?, ?, ?, ?)").run('D:\\root\\a.jpg', 'A', 'image', 'ready', 'D:\\root');
    db.prepare("INSERT INTO media (path, title, type, status, folder) VALUES (?, ?, ?, ?, ?)").run('D:\\root\\sub\\b.jpg', 'B', 'image', 'ready', 'D:\\root\\sub');
    db.prepare("INSERT INTO media (path, title, type, status, folder) VALUES (?, ?, ?, ?, ?)").run('D:\\root\\sub\\deep\\c.jpg', 'C', 'image', 'ready', 'D:\\root\\sub\\deep');

    const route = findRoute('DELETE', '/media/folder/:id');
    const req = mockReq('DELETE', `/media/folder/${folderId}`);
    const res = mockRes();

    await route.handler(req, res, { id: String(folderId) });

    t.assert.strictEqual(res._status, 200);
    t.assert.strictEqual(res._body.hidden, 3);

    /* All three should be hidden. */
    const visible = db.prepare("SELECT COUNT(*) as c FROM media WHERE (folder = ? OR folder LIKE ?) AND hidden = 0").get('D:\\root', 'D:\\root\\%');
    t.assert.strictEqual(visible.c, 0);
  });

  await t.test('does not hide media in unrelated folders', async () => {
    db.prepare("INSERT INTO folders (path) VALUES (?)").run('D:\\target');
    db.prepare("INSERT INTO folders (path) VALUES (?)").run('D:\\other');
    const targetId = db.prepare("SELECT id FROM folders WHERE path = ?").get('D:\\target').id;

    db.prepare("INSERT INTO media (path, title, type, status, folder) VALUES (?, ?, ?, ?, ?)").run('D:\\target\\a.jpg', 'A', 'image', 'ready', 'D:\\target');
    db.prepare("INSERT INTO media (path, title, type, status, folder) VALUES (?, ?, ?, ?, ?)").run('D:\\other\\b.jpg', 'B', 'image', 'ready', 'D:\\other');

    const route = findRoute('DELETE', '/media/folder/:id');
    const req = mockReq('DELETE', `/media/folder/${targetId}`);
    const res = mockRes();

    await route.handler(req, res, { id: String(targetId) });

    t.assert.strictEqual(res._body.hidden, 1);

    /* Other folder's media should still be visible. */
    const other = db.prepare("SELECT hidden FROM media WHERE folder = ?").get('D:\\other');
    t.assert.strictEqual(other.hidden, 0);
  });
});

test('PATCH /folders/:id', async (t) => {
  await setup();

  await t.test('sets a folder thumbnail from media in the same folder', async (t) => {
    db.prepare("INSERT INTO folders (path) VALUES (?)").run('D:\\photos');
    const folderId = db.prepare("SELECT id FROM folders WHERE path = ?").get('D:\\photos').id;
    const { lastInsertRowid: mediaId } = db.prepare("INSERT INTO media (path, title, type, status, folder) VALUES (?, ?, ?, ?, ?)").run('D:\\photos\\thumb.jpg', 'Thumb', 'image', 'ready', 'D:\\photos');

    const route = findRoute('PATCH', '/folders/:id');
    const req = mockReq('PATCH', `/folders/${folderId}`, { thumbnailMediaId: mediaId });
    const res = mockRes();

    const promise = route.handler(req, res, { id: String(folderId) });
    req.emit();
    await promise;

    t.assert.strictEqual(res._status, 200);
    t.assert.strictEqual(res._body.thumbnailMediaId, mediaId);

    const row = db.prepare('SELECT thumbnail_media_id FROM folders WHERE id = ?').get(folderId);
    t.assert.strictEqual(row.thumbnail_media_id, mediaId);
  });

  await t.test('rejects thumbnail from a different folder', async (t) => {
    db.prepare("INSERT INTO folders (path) VALUES (?)").run('D:\\reject');
    db.prepare("INSERT INTO folders (path) VALUES (?)").run('D:\\other');
    const folderId = db.prepare("SELECT id FROM folders WHERE path = ?").get('D:\\reject').id;
    const { lastInsertRowid: mediaId } = db.prepare("INSERT INTO media (path, title, type, status, folder) VALUES (?, ?, ?, ?, ?)").run('D:\\other\\thumb.jpg', 'Thumb', 'image', 'ready', 'D:\\other');

    const route = findRoute('PATCH', '/folders/:id');
    const req = mockReq('PATCH', `/folders/${folderId}`, { thumbnailMediaId: mediaId });
    const res = mockRes();

    const promise = route.handler(req, res, { id: String(folderId) });
    req.emit();
    await promise;

    t.assert.strictEqual(res._status, 400);
  });

  await t.test('renames folder without changing thumbnail', async (t) => {
    db.prepare("INSERT INTO folders (path, name) VALUES (?, ?)").run('D:\\rename', 'Old');
    const folderId = db.prepare("SELECT id FROM folders WHERE path = ?").get('D:\\rename').id;

    const route = findRoute('PATCH', '/folders/:id');
    const req = mockReq('PATCH', `/folders/${folderId}`, { name: 'New' });
    const res = mockRes();

    const promise = route.handler(req, res, { id: String(folderId) });
    req.emit();
    await promise;

    t.assert.strictEqual(res._status, 200);
    t.assert.strictEqual(res._body.name, 'New');
    t.assert.strictEqual(res._body.thumbnailMediaId, null);
  });

  await t.test('sets a video thumbnail with a time offset', async (t) => {
    db.prepare("INSERT INTO folders (path) VALUES (?)").run('D:\\time');
    const folderId = db.prepare("SELECT id FROM folders WHERE path = ?").get('D:\\time').id;
    const { lastInsertRowid: mediaId } = db.prepare("INSERT INTO media (path, title, type, status, folder) VALUES (?, ?, ?, ?, ?)").run('D:\\time\\clip.mp4', 'Clip', 'video', 'ready', 'D:\\time');

    const route = findRoute('PATCH', '/folders/:id');
    const req = mockReq('PATCH', `/folders/${folderId}`, { thumbnailMediaId: mediaId, thumbnailTime: 12.5 });
    const res = mockRes();

    const promise = route.handler(req, res, { id: String(folderId) });
    req.emit();
    await promise;

    t.assert.strictEqual(res._status, 200);
    t.assert.strictEqual(res._body.thumbnailMediaId, mediaId);
    t.assert.strictEqual(res._body.thumbnailTime, 12.5);

    const row = db.prepare('SELECT thumbnail_media_id, thumbnail_time FROM folders WHERE id = ?').get(folderId);
    t.assert.strictEqual(row.thumbnail_media_id, mediaId);
    t.assert.strictEqual(row.thumbnail_time, 12.5);
  });

  await t.test('rejects time offset for image media', async (t) => {
    db.prepare("INSERT INTO folders (path) VALUES (?)").run('D:\\imgtime');
    const folderId = db.prepare("SELECT id FROM folders WHERE path = ?").get('D:\\imgtime').id;
    const { lastInsertRowid: mediaId } = db.prepare("INSERT INTO media (path, title, type, status, folder) VALUES (?, ?, ?, ?, ?)").run('D:\\imgtime\\photo.jpg', 'Photo', 'image', 'ready', 'D:\\imgtime');

    const route = findRoute('PATCH', '/folders/:id');
    const req = mockReq('PATCH', `/folders/${folderId}`, { thumbnailMediaId: mediaId, thumbnailTime: 5 });
    const res = mockRes();

    const promise = route.handler(req, res, { id: String(folderId) });
    req.emit();
    await promise;

    t.assert.strictEqual(res._status, 400);
  });
});

test('PATCH /media/:id/thumbnail', async (t) => {
  await setup();

  await t.test('sets a custom thumbnail time for a video', async (t) => {
    const { lastInsertRowid: mediaId } = db.prepare("INSERT INTO media (path, title, type, status, folder) VALUES (?, ?, ?, ?, ?)").run('D:\\vids\\clip.mp4', 'Clip', 'video', 'ready', 'D:\\vids');

    const route = findRoute('PATCH', '/media/:id/thumbnail');
    const req = mockReq('PATCH', `/media/${mediaId}/thumbnail`, { thumbnailTime: 23.4 });
    const res = mockRes();

    const promise = route.handler(req, res, { id: String(mediaId) });
    req.emit();
    await promise;

    t.assert.strictEqual(res._status, 200);
    t.assert.strictEqual(res._body.thumbnail_time, 23.4);

    const row = db.prepare('SELECT thumbnail_time FROM media WHERE id = ?').get(mediaId);
    t.assert.strictEqual(row.thumbnail_time, 23.4);
  });

  await t.test('rejects thumbnail time for images', async (t) => {
    const { lastInsertRowid: mediaId } = db.prepare("INSERT INTO media (path, title, type, status, folder) VALUES (?, ?, ?, ?, ?)").run('D:\\pics\\photo.jpg', 'Photo', 'image', 'ready', 'D:\\pics');

    const route = findRoute('PATCH', '/media/:id/thumbnail');
    const req = mockReq('PATCH', `/media/${mediaId}/thumbnail`, { thumbnailTime: 5 });
    const res = mockRes();

    const promise = route.handler(req, res, { id: String(mediaId) });
    req.emit();
    await promise;

    t.assert.strictEqual(res._status, 400);
  });

  await t.test('returns 404 for non-existent media', async (t) => {
    const route = findRoute('PATCH', '/media/:id/thumbnail');
    const req = mockReq('PATCH', '/media/99999/thumbnail', { thumbnailTime: 5 });
    const res = mockRes();

    const promise = route.handler(req, res, { id: '99999' });
    req.emit();
    await promise;

    t.assert.strictEqual(res._status, 404);
  });
});

test('PATCH /media/:id/effect', async (t) => {
  await setup();

  await t.test('saves a normalised effect config', async (t) => {
    const { lastInsertRowid: mediaId } = db.prepare("INSERT INTO media (path, title, type, status) VALUES (?, ?, ?, ?)").run('D:\\pics\\photo.jpg', 'Photo', 'image', 'ready');

    const route = findRoute('PATCH', '/media/:id/effect');
    const req = mockReq('PATCH', `/media/${mediaId}/effect`, {
      effectConfig: { type: 'rays', center: { x: 0.25, y: 2 }, radius: 5, count: 100 },
    });
    const res = mockRes();

    const promise = route.handler(req, res, { id: String(mediaId) });
    req.emit();
    await promise;

    t.assert.strictEqual(res._status, 200);
    t.assert.strictEqual(res._body.effect_config.type, 'rays');
    t.assert.strictEqual(res._body.effect_config.center.x, 0.25);
    t.assert.strictEqual(res._body.effect_config.center.y, 1);
    t.assert.strictEqual(res._body.effect_config.radius, 0.75);
    t.assert.strictEqual(res._body.effect_config.count, 24);
  });

  await t.test('accepts the arrows effect type', async (t) => {
    const { lastInsertRowid: mediaId } = db.prepare("INSERT INTO media (path, title, type, status) VALUES (?, ?, ?, ?)").run('D:\\pics\\arrows.jpg', 'Arrows', 'image', 'ready');

    const route = findRoute('PATCH', '/media/:id/effect');
    const req = mockReq('PATCH', `/media/${mediaId}/effect`, {
      effectConfig: { type: 'arrows', center: { x: 0.5, y: 0.5 }, radius: 0.2 },
    });
    const res = mockRes();

    const promise = route.handler(req, res, { id: String(mediaId) });
    req.emit();
    await promise;

    t.assert.strictEqual(res._status, 200);
    t.assert.strictEqual(res._body.effect_config.type, 'arrows');
  });

  await t.test('accepts the hearts effect type', async (t) => {
    const { lastInsertRowid: mediaId } = db.prepare("INSERT INTO media (path, title, type, status) VALUES (?, ?, ?, ?)").run('D:\\pics\\hearts.jpg', 'Hearts', 'image', 'ready');

    const route = findRoute('PATCH', '/media/:id/effect');
    const req = mockReq('PATCH', `/media/${mediaId}/effect`, {
      effectConfig: { type: 'hearts', center: { x: 0.5, y: 0.5 }, radius: 0.2 },
    });
    const res = mockRes();

    const promise = route.handler(req, res, { id: String(mediaId) });
    req.emit();
    await promise;

    t.assert.strictEqual(res._status, 200);
    t.assert.strictEqual(res._body.effect_config.type, 'hearts');
  });

  await t.test('clears the effect when passed null', async (t) => {
    const { lastInsertRowid: mediaId } = db.prepare("INSERT INTO media (path, title, type, status, effect_config) VALUES (?, ?, ?, ?, ?)").run('D:\\pics\\clear.jpg', 'Clear', 'image', 'ready', JSON.stringify({ type: 'rays', center: { x: 0.5, y: 0.5 }, radius: 0.15 }));

    const route = findRoute('PATCH', '/media/:id/effect');
    const req = mockReq('PATCH', `/media/${mediaId}/effect`, { effectConfig: null });
    const res = mockRes();

    const promise = route.handler(req, res, { id: String(mediaId) });
    req.emit();
    await promise;

    t.assert.strictEqual(res._status, 200);
    t.assert.strictEqual(res._body.effect_config, null);

    const row = db.prepare('SELECT effect_config FROM media WHERE id = ?').get(mediaId);
    t.assert.strictEqual(row.effect_config, null);
  });

  await t.test('rejects an invalid effect config', async (t) => {
    const { lastInsertRowid: mediaId } = db.prepare("INSERT INTO media (path, title, type, status) VALUES (?, ?, ?, ?)").run('D:\\pics\\bad.jpg', 'Bad', 'image', 'ready');

    const route = findRoute('PATCH', '/media/:id/effect');
    const req = mockReq('PATCH', `/media/${mediaId}/effect`, { effectConfig: { type: 'nope', center: { x: 0.5, y: 0.5 }, radius: 0.1 } });
    const res = mockRes();

    const promise = route.handler(req, res, { id: String(mediaId) });
    req.emit();
    await promise;

    t.assert.strictEqual(res._status, 400);
  });

  await t.test('returns 404 for non-existent media', async (t) => {
    const route = findRoute('PATCH', '/media/:id/effect');
    const req = mockReq('PATCH', '/media/99999/effect', { effectConfig: { type: 'rays', center: { x: 0.5, y: 0.5 }, radius: 0.1 } });
    const res = mockRes();

    const promise = route.handler(req, res, { id: '99999' });
    req.emit();
    await promise;

    t.assert.strictEqual(res._status, 404);
  });
});

test('GET /duplicates', async (t) => {
  await setup();

  await t.test('returns no groups when there are no duplicates', async () => {
    const route = findRoute('GET', '/duplicates');
    const req = mockReq('GET', '/duplicates');
    const res = mockRes();

    await route.handler(req, res);

    t.assert.strictEqual(res._status, 200);
    t.assert.strictEqual(res._body.groups.length, 0);
  });

  await t.test('groups items sharing the same hash', async () => {
    db.prepare("INSERT INTO media (path, title, type, status, hash) VALUES ('/dup-a.jpg', 'A', 'image', 'ready', 'same')").run();
    db.prepare("INSERT INTO media (path, title, type, status, hash) VALUES ('/dup-b.jpg', 'B', 'image', 'ready', 'same')").run();
    db.prepare("INSERT INTO media (path, title, type, status, hash) VALUES ('/other-c.jpg', 'C', 'image', 'ready', 'other')").run();

    const route = findRoute('GET', '/duplicates');
    const req = mockReq('GET', '/duplicates');
    const res = mockRes();

    await route.handler(req, res);

    t.assert.strictEqual(res._status, 200);
    t.assert.strictEqual(res._body.groups.length, 1);
    t.assert.strictEqual(res._body.groups[0].hash, 'same');
    t.assert.strictEqual(res._body.groups[0].count, 2);
    t.assert.strictEqual(res._body.groups[0].items.length, 2);
  });
});

test('GET /duplicates?count=1', async (t) => {
  await setup();

  await t.test('returns aggregate counts only', async () => {
    db.prepare("INSERT INTO media (path, title, type, status, hash) VALUES ('/c-1.jpg', 'A', 'image', 'ready', 'same')").run();
    db.prepare("INSERT INTO media (path, title, type, status, hash) VALUES ('/c-2.jpg', 'B', 'image', 'ready', 'same')").run();
    db.prepare("INSERT INTO media (path, title, type, status, hash) VALUES ('/c-3.jpg', 'C', 'image', 'ready', 'same')").run();
    db.prepare("INSERT INTO media (path, title, type, status, hash) VALUES ('/o-1.jpg', 'D', 'image', 'ready', 'other')").run();
    db.prepare("INSERT INTO media (path, title, type, status, hash) VALUES ('/o-2.jpg', 'E', 'image', 'ready', 'other')").run();

    const route = findRoute('GET', '/duplicates');
    const req = mockReq('GET', '/duplicates?count=1');
    const res = mockRes();

    await route.handler(req, res);

    t.assert.strictEqual(res._status, 200);
    t.assert.strictEqual(res._body.groupCount, 2);
    /* Group 1 has 3 items (2 extra copies), group 2 has 2 items (1 extra). */
    t.assert.strictEqual(res._body.copyCount, 3);
    t.assert.strictEqual('groups' in res._body, false);
  });
});

test('GET /failed', async (t) => {
  await setup();

  await t.test('returns no groups when nothing failed', async () => {
    db.prepare("INSERT INTO media (path, title, type, status, hash) VALUES ('/ok-a.jpg', 'A', 'image', 'ready', 'same')").run();
    db.prepare("INSERT INTO media (path, title, type, status, hash) VALUES ('/ok-b.jpg', 'B', 'image', 'ready', 'same')").run();

    const route = findRoute('GET', '/failed');
    const req = mockReq('GET', '/failed');
    const res = mockRes();

    await route.handler(req, res);

    t.assert.strictEqual(res._status, 200);
    t.assert.strictEqual(res._body.groups.length, 0);
    t.assert.strictEqual(res._body.groupCount, 0);
    t.assert.strictEqual(res._body.failedCount, 0);
  });

  await t.test('groups failed media sharing the same hash', async () => {
    db.prepare("INSERT INTO media (path, title, type, status, hash) VALUES ('/bad-a.jpg', 'A', 'image', 'error', 'same')").run();
    db.prepare("INSERT INTO media (path, title, type, status, hash) VALUES ('/bad-b.jpg', 'B', 'image', 'error', 'same')").run();
    db.prepare("INSERT INTO media (path, title, type, status, hash) VALUES ('/bad-c.jpg', 'C', 'image', 'error', 'other')").run();

    const route = findRoute('GET', '/failed');
    const req = mockReq('GET', '/failed');
    const res = mockRes();

    await route.handler(req, res);

    t.assert.strictEqual(res._status, 200);
    t.assert.strictEqual(res._body.groups.length, 2);
    t.assert.strictEqual(res._body.groupCount, 2);
    t.assert.strictEqual(res._body.failedCount, 3);
    const same = res._body.groups.find(g => g.hash === 'same');
    t.assert.strictEqual(same.failedCount, 2);
    t.assert.strictEqual(same.items.length, 2);
  });
});

test('GET /failed?count=1', async (t) => {
  await setup();

  await t.test('returns aggregate counts only', async () => {
    db.prepare("INSERT INTO media (path, title, type, status, hash) VALUES ('/bad-1.jpg', 'A', 'image', 'error', 'same')").run();
    db.prepare("INSERT INTO media (path, title, type, status, hash) VALUES ('/bad-2.jpg', 'B', 'image', 'error', 'same')").run();
    db.prepare("INSERT INTO media (path, title, type, status, hash) VALUES ('/bad-3.jpg', 'C', 'image', 'error', 'solo')").run();

    const route = findRoute('GET', '/failed');
    const req = mockReq('GET', '/failed?count=1');
    const res = mockRes();

    await route.handler(req, res);

    t.assert.strictEqual(res._status, 200);
    t.assert.strictEqual(res._body.groupCount, 2);
    t.assert.strictEqual(res._body.failedCount, 3);
    t.assert.strictEqual('groups' in res._body, false);
  });
});

test('POST /failed/repair', async (t) => {
  await setup();

  await t.test('repairs the given ids', async () => {
    const a = db.prepare("INSERT INTO media (path, title, type, status) VALUES ('/a.jpg', 'A', 'image', 'error')").run().lastInsertRowid;
    const b = db.prepare("INSERT INTO media (path, title, type, status) VALUES ('/b.jpg', 'B', 'image', 'error')").run().lastInsertRowid;

    const route = findRoute('POST', '/failed/repair');
    const req = mockReq('POST', '/failed/repair', { ids: [a, b] });
    const res = mockRes();

    const promise = route.handler(req, res);
    req.emit();
    await promise;

    t.assert.strictEqual(res._status, 200);
    t.assert.strictEqual(res._body.repaired, 2);
  });

  await t.test('repairs every failed record when all is true', async () => {
    const route = findRoute('POST', '/failed/repair');
    const req = mockReq('POST', '/failed/repair', { all: true });
    const res = mockRes();

    const promise = route.handler(req, res);
    req.emit();
    await promise;

    t.assert.strictEqual(res._status, 200);
    t.assert.strictEqual(res._body.repaired, 2);
  });

  await t.test('rejects when neither ids nor all are given', async () => {
    const route = findRoute('POST', '/failed/repair');
    const req = mockReq('POST', '/failed/repair', {});
    const res = mockRes();

    const promise = route.handler(req, res);
    req.emit();
    await promise;

    t.assert.strictEqual(res._status, 400);
  });
});

test('POST /duplicates/merge', async (t) => {
  await setup();

  await t.test('merges a duplicate group by ids', async () => {
    const keep = db.prepare("INSERT INTO media (path, title, type, status, hash) VALUES ('/keep.jpg', 'Keep', 'image', 'ready', 'same')").run().lastInsertRowid;
    const duplicate = db.prepare("INSERT INTO media (path, title, type, status, hash) VALUES ('/dup.jpg', 'Dup', 'image', 'ready', 'same')").run().lastInsertRowid;

    const route = findRoute('POST', '/duplicates/merge');
    const req = mockReq('POST', '/duplicates/merge', { ids: [keep, duplicate] });
    const res = mockRes();

    const promise = route.handler(req, res);
    req.emit();
    await promise;

    t.assert.strictEqual(res._status, 200);
    t.assert.strictEqual(res._body.merged, 1);
    t.assert.strictEqual(res._body.deletedFiles, 1);
  });

  await t.test('rejects when ids are missing', async () => {
    const route = findRoute('POST', '/duplicates/merge');
    const req = mockReq('POST', '/duplicates/merge', {});
    const res = mockRes();

    const promise = route.handler(req, res);
    req.emit();
    await promise;

    t.assert.strictEqual(res._status, 400);
  });

  await t.test('rejects a singleton selection', async () => {
    const id = db.prepare("INSERT INTO media (path, title, type, status, hash) VALUES ('/only.jpg', 'Only', 'image', 'ready', 'alone')").run().lastInsertRowid;

    const route = findRoute('POST', '/duplicates/merge');
    const req = mockReq('POST', '/duplicates/merge', { ids: [id] });
    const res = mockRes();

    const promise = route.handler(req, res);
    req.emit();
    await promise;

    t.assert.strictEqual(res._status, 400);
  });
});

test('POST /duplicates/delete', async (t) => {
  await setup();

  await t.test('deletes a duplicate group by ids', async () => {
    const a = db.prepare("INSERT INTO media (path, title, type, status, hash) VALUES ('/a.jpg', 'A', 'image', 'ready', 'same')").run().lastInsertRowid;
    const b = db.prepare("INSERT INTO media (path, title, type, status, hash) VALUES ('/b.jpg', 'B', 'image', 'ready', 'same')").run().lastInsertRowid;

    const route = findRoute('POST', '/duplicates/delete');
    const req = mockReq('POST', '/duplicates/delete', { ids: [a, b] });
    const res = mockRes();

    const promise = route.handler(req, res);
    req.emit();
    await promise;

    t.assert.strictEqual(res._status, 200);
    t.assert.strictEqual(res._body.deleted, 2);
    t.assert.strictEqual(res._body.deletedFiles, 2);
  });

  await t.test('rejects when ids are missing', async () => {
    const route = findRoute('POST', '/duplicates/delete');
    const req = mockReq('POST', '/duplicates/delete', {});
    const res = mockRes();

    const promise = route.handler(req, res);
    req.emit();
    await promise;

    t.assert.strictEqual(res._status, 400);
  });
});

test('server-side thumbnail generation (issue #71)', async (t) => {
  await t.test('GET /thumb/:id is no longer registered', (t) => {
    t.assert.strictEqual(findRoute('GET', '/thumb/:id'), undefined);
  });
});

test('GET /storage', async (t) => {
  await setup();

  await t.test('reports every storage category', async () => {
    db.exec("INSERT INTO media (path, title, type, folder, size, status) VALUES ('/a.jpg', 'A', 'image', '/media', 100, 'ready')");
    db.exec("INSERT INTO media (path, title, type, folder, size, status) VALUES ('/b.mp4', 'B', 'video', '/media', 200, 'ready')");
    db.exec("INSERT INTO media (path, title, type, folder, size, status, hidden) VALUES ('/gone.jpg', 'Gone', 'image', '/media', 999, 'ready', 1)");

    const route = findRoute('GET', '/storage');
    const res = mockRes();

    await route.handler(mockReq('GET', '/storage'), res);

    t.assert.strictEqual(res._status, 200);
    t.assert.strictEqual(typeof res._body.db.path, 'string');
    t.assert.strictEqual('thumbs' in res._body, false);
    t.assert.strictEqual(typeof res._body.transcodes.count, 'number');

    /* Hidden records do not count towards what the library occupies. */
    t.assert.strictEqual(res._body.originals.count, 2);
    t.assert.strictEqual(res._body.originals.bytes, 300);
    t.assert.strictEqual(res._body.originals.images, 1);
    t.assert.strictEqual(res._body.originals.videos, 1);

    t.assert.ok(Array.isArray(res._body.volumes));
  });
});

test('GET /storage/manifest', async (t) => {
  await setup();

  await t.test('returns a CSV attachment with a header row', async () => {
    db.exec("INSERT INTO media (path, title, type, size, tags, status) VALUES ('/a.jpg', 'A', 'image', 10, '[\"beach\"]', 'ready')");

    const route = findRoute('GET', '/storage/manifest');
    const res = mockRawRes();

    await route.handler(mockReq('GET', '/storage/manifest'), res);

    t.assert.strictEqual(res._status, 200);
    t.assert.ok(res._headers['Content-Type'].startsWith('text/csv'));
    t.assert.ok(res._headers['Content-Disposition'].includes('.csv'));

    const lines = res._body.replace('\ufeff', '').trim().split('\r\n');
    t.assert.strictEqual(lines.length, 2);
    t.assert.ok(lines[1].includes('/a.jpg'));
    t.assert.ok(lines[1].includes('beach'));
  });

  await t.test('returns JSON when ?format=json is requested', async () => {
    db.exec("INSERT INTO media (path, title, type, status) VALUES ('/json.jpg', 'Json', 'image', 'ready')");

    const route = findRoute('GET', '/storage/manifest');
    const res = mockRawRes();

    await route.handler(mockReq('GET', '/storage/manifest?format=json'), res);

    t.assert.strictEqual(res._status, 200);
    t.assert.ok(res._headers['Content-Type'].startsWith('application/json'));
    t.assert.ok(res._headers['Content-Disposition'].includes('.json'));

    const body = JSON.parse(res._body);
    const item = body.items.find((row) => row.path === '/json.jpg');
    t.assert.ok(item);
    t.assert.strictEqual(body.count, body.items.length);
    t.assert.deepStrictEqual(item.tags, []);
  });
});

test('GET /storage/backup', async (t) => {
  await setup();

  await t.test('streams a valid SQLite snapshot', async () => {
    db.exec("INSERT INTO media (path, title, type, status) VALUES ('/a.jpg', 'A', 'image', 'ready')");

    const route = findRoute('GET', '/storage/backup');
    const res = mockStreamRes();
    const finished = new Promise((resolve) => res.on('finish', resolve));

    await route.handler(mockReq('GET', '/storage/backup'), res);
    await finished;

    t.assert.strictEqual(res._status, 200);
    t.assert.ok(res._headers['Content-Disposition'].includes('.db'));

    const body = Buffer.concat(res._chunks);
    t.assert.ok(body.length > 0);
    t.assert.strictEqual(body.subarray(0, 15).toString('latin1'), 'SQLite format 3');
  });
});

