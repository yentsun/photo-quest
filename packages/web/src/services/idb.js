/**
 * @file IndexedDB wrapper for offline media snapshots.
 *
 * Mirrors the server's SQLite schema so the app can display previously loaded
 * media without a network connection. This is a cache / snapshot layer —
 * it stores whatever the server has returned so far, not a full sync.
 *
 * Stores:
 *  - media   — mirrors the `media` SQL table (keyPath: id)
 *  - folders — mirrors the `folders` SQL table plus server-computed fields
 *              (parentId, subtreeCounts, previewMediaId)
 *  - thumbs  — client-generated preview Blobs, keyed by thumbCacheKey()
 */

import { dayKeyForMedia, UNKNOWN_DAY } from '../utils/timeline.js';

const DB_NAME = 'media-browser';
const DB_VERSION = 2;

/** Singleton DB connection, initialised on first call to openDB(). */
let _db = null;

/**
 * Open (or return the cached) database connection, running any schema
 * upgrades needed for the current DB_VERSION.
 *
 * @returns {Promise<IDBDatabase>}
 */
function openDB() {
  if (_db) return Promise.resolve(_db);

  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);

    req.onupgradeneeded = (e) => {
      const db = e.target.result;

      /* media store — mirrors the server's `media` SQLite table. */
      if (!db.objectStoreNames.contains('media')) {
        const store = db.createObjectStore('media', { keyPath: 'id' });
        store.createIndex('folder',  'folder',  { unique: false });
        store.createIndex('hidden',  'hidden',  { unique: false });
        store.createIndex('likes',   'likes',   { unique: false });
        store.createIndex('type',    'type',    { unique: false });
      }

      /* folders store — mirrors server's `folders` table + computed fields. */
      if (!db.objectStoreNames.contains('folders')) {
        const store = db.createObjectStore('folders', { keyPath: 'id' });
        store.createIndex('path',     'path',     { unique: true });
        store.createIndex('parentId', 'parentId', { unique: false });
      }

      /* thumbs store — client-generated preview Blobs (key = thumbCacheKey). */
      if (!db.objectStoreNames.contains('thumbs')) {
        db.createObjectStore('thumbs');
      }
    };

    req.onsuccess = () => {
      _db = req.result;
      /* Reset singleton if the connection is closed (e.g. during page navigation)
         so the next openDB() call gets a fresh connection instead of a stale one. */
      _db.onclose = () => { _db = null; };
      resolve(_db);
    };
    req.onerror = () => reject(req.error);
  });
}

/**
 * Wrap an IDBRequest in a Promise.
 * @param {IDBRequest} req
 * @returns {Promise<any>}
 */
function req2p(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror  = () => reject(req.error);
  });
}

/**
 * Read all records from a store.
 * @param {IDBDatabase} db
 * @param {string} storeName
 * @returns {Promise<any[]>}
 */
function getAll(db, storeName) {
  const tx    = db.transaction(storeName, 'readonly');
  const store = tx.objectStore(storeName);
  return req2p(store.getAll());
}

/**
 * Upsert (put) multiple records into a store in a single transaction.
 * @param {IDBDatabase} db
 * @param {string} storeName
 * @param {any[]} records
 * @returns {Promise<void>}
 */
function putMany(db, storeName, records) {
  return new Promise((resolve, reject) => {
    const tx    = db.transaction(storeName, 'readwrite');
    const store = tx.objectStore(storeName);
    for (const record of records) store.put(record);
    tx.oncomplete = () => resolve();
    tx.onerror    = () => reject(tx.error);
  });
}

// ---------------------------------------------------------------------------
// Media
// ---------------------------------------------------------------------------

/**
 * Upsert a single media item into the IDB media store.
 * @param {Object} item
 */
export async function idbPutMedia(item) {
  const db = await openDB();
  const tx = db.transaction('media', 'readwrite');
  tx.objectStore('media').put(item);
  return new Promise((resolve, reject) => {
    tx.oncomplete = resolve;
    tx.onerror    = () => reject(tx.error);
  });
}

/**
 * Upsert multiple media items into the IDB media store.
 * @param {Object[]} items
 */
export async function idbPutManyMedia(items) {
  if (!items?.length) return;
  const db = await openDB();
  return putMany(db, 'media', items);
}

// ---------------------------------------------------------------------------
// Preview thumbnails
// ---------------------------------------------------------------------------

/**
 * Read a cached preview Blob by its thumbCacheKey.
 * @param {string} key
 * @returns {Promise<Blob|null>}
 */
export async function idbGetThumb(key) {
  const db = await openDB();
  if (!db.objectStoreNames.contains('thumbs')) return null;
  const tx = db.transaction('thumbs', 'readonly');
  const blob = await req2p(tx.objectStore('thumbs').get(key));
  return blob instanceof Blob ? blob : null;
}

/**
 * Store a preview Blob under its thumbCacheKey.
 * @param {string} key
 * @param {Blob} blob
 * @returns {Promise<void>}
 */
export async function idbPutThumb(key, blob) {
  const db = await openDB();
  if (!db.objectStoreNames.contains('thumbs')) return;
  await new Promise((resolve, reject) => {
    const tx = db.transaction('thumbs', 'readwrite');
    tx.objectStore('thumbs').put(blob, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

/**
 * Delete cached previews whose key satisfies `predicate`.
 * @param {(key: string) => boolean} predicate
 */
export async function idbDeleteThumbsWhere(predicate) {
  const db = await openDB();
  if (!db.objectStoreNames.contains('thumbs')) return;
  const store = db.transaction('thumbs', 'readwrite').objectStore('thumbs');
  const req = store.openKeyCursor();
  await new Promise((resolve, reject) => {
    req.onsuccess = () => {
      const cursor = req.result;
      if (!cursor) { resolve(); return; }
      if (predicate(String(cursor.key))) store.delete(cursor.key);
      cursor.continue();
    };
    req.onerror = () => reject(req.error);
  });
}

/**
 * Read a single media item by numeric ID.
 * @param {number} id
 * @returns {Promise<Object|undefined>}
 */
export async function idbGetMediaById(id) {
  const db = await openDB();
  const tx = db.transaction('media', 'readonly');
  return req2p(tx.objectStore('media').get(id));
}

/**
 * Delete a single media item from the IDB media store.
 * @param {number} id
 */
export async function idbDeleteMedia(id) {
  const db = await openDB();
  const tx = db.transaction('media', 'readwrite');
  tx.objectStore('media').delete(Number(id));
  return new Promise((resolve, reject) => {
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error);
  });
}

/**
 * Delete every media record whose id is not in `keepIds`. Reconciles the
 * IndexedDB snapshot with the server's authoritative id list so records removed
 * server-side (deleted, merged, cleaned up) stop appearing in grids.
 *
 * @param {Set<number>} keepIds
 * @returns {Promise<number>} Number of records removed.
 */
export async function idbPruneMedia(keepIds) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    let removed = 0;
    const tx = db.transaction('media', 'readwrite');
    const store = tx.objectStore('media');
    const req = store.openKeyCursor();
    req.onsuccess = () => {
      const cursor = req.result;
      if (!cursor) return;
      if (!keepIds.has(Number(cursor.key))) {
        store.delete(cursor.key);
        removed++;
      }
      cursor.continue();
    };
    req.onerror = () => reject(req.error);
    tx.oncomplete = () => resolve(removed);
    tx.onerror = () => reject(tx.error);
  });
}

/**
 * Delete a single folder from the IDB folders store.
 * @param {number} id
 */
export async function idbDeleteFolder(id) {
  const db = await openDB();
  if (!db.objectStoreNames.contains('folders')) return;
  const tx = db.transaction('folders', 'readwrite');
  tx.objectStore('folders').delete(Number(id));
  return new Promise((resolve, reject) => {
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error);
  });
}

/**
 * Read media items from IDB, applying the same filters as the server's
 * listMedia op (folder, subtree, liked, limit, offset).
 *
 * @param {{ folder?: string, subtree?: boolean, liked?: boolean, from?: string, to?: string, limit?: number, offset?: number }} opts
 * @returns {Promise<{ items: Object[], total: number }>}
 */
/**
 * Count matching media inside IDB without cloning/sorting the whole store.
 * Used for count-only reads (e.g. the sidebar badges) where the full record
 * list is never needed. Iterates a single key cursor over the `hidden` index.
 *
 * @param {IDBDatabase} db
 * @param {{ folder?: string, liked?: boolean, type?: string, search?: string, tag?: string }} filters
 * @returns {Promise<number>}
 */
function idbCountMedia(db, filters) {
  return new Promise((resolve, reject) => {
    const store = db.transaction('media', 'readonly').objectStore('media');
    let count = 0;
    const req = store.index('hidden').openCursor(IDBKeyRange.only(0));
    req.onsuccess = () => {
      const cursor = req.result;
      if (!cursor) { resolve(count); return; }
      const m = cursor.value;
      if (
        (!filters.folder || m.folder === filters.folder) &&
        (!filters.liked || m.likes > 0) &&
        (!filters.type || m.type === filters.type) &&
        (!filters.search || (m.title || '').toLowerCase().includes(filters.search.trim().toLowerCase())) &&
        (!filters.tag || (() => { let t; try { t = typeof m.tags === 'string' ? JSON.parse(m.tags) : m.tags; } catch { return false; } return Array.isArray(t) && t.includes(filters.tag); })())
      ) {
        count++;
      }
      cursor.continue();
    };
    req.onerror = () => reject(req.error);
  });
}

export async function idbGetMedia({ folder, subtree, liked, from, to, undated, limit, offset, sort, search, tag, type } = {}) {
  const db = await openDB();

  /* Count-only reads (limit === 0): never clone/sort the whole store. */
  if (limit === 0) {
    return { items: [], total: await idbCountMedia(db, { folder, subtree, liked, type, search, tag }) };
  }

  let items;

  if (folder != null && !subtree) {
    items = await req2p(db.transaction('media', 'readonly').objectStore('media').index('folder').getAll(folder));
  } else {
    items = await getAll(db, 'media');
  }

  /* Mirror server's WHERE hidden = 0 */
  items = items.filter(m => m.hidden === 0);

  /* Mirror server's folder / subtree filter (subtree path is handled in JS). */
  if (folder != null && subtree) {
    const prefix = folder.replace(/\\/g, '/') + '/';
    items = items.filter(m =>
      m.folder === folder ||
      (m.folder && m.folder.replace(/\\/g, '/').startsWith(prefix))
    );
  }

  /* Mirror server's liked filter */
  if (liked) {
    items = items.filter(m => m.likes > 0);
  }

  /* Mirror server's day range (first ten characters of the raw stored date)
     and its "unknown" bucket for rows whose date is not `YYYY-MM-DD`. */
  if (from || to) {
    items = items.filter(m => {
      const day = dayKeyForMedia(m);
      return (!from || day >= from) && (!to || day <= to);
    });
  }

  if (undated) {
    items = items.filter(m => dayKeyForMedia(m) === UNKNOWN_DAY);
  }

  /* Mirror server's type filter */
  if (type) {
    items = items.filter(m => m.type === type);
  }

  /* Mirror server's search filter */
  if (search && search.trim() !== '') {
    const q = search.trim().toLowerCase();
    items = items.filter(m => (m.title || '').toLowerCase().includes(q));
  }

  /* Mirror server's tag filter */
  if (tag) {
    items = items.filter(m => {
      let tags;
      try { tags = typeof m.tags === 'string' ? JSON.parse(m.tags) : m.tags; } catch { return false; }
      return Array.isArray(tags) && tags.includes(tag);
    });
  }

  /* Mirror server's ORDER BY.
     'filename' uses binary string comparison (</>), matching SQLite's default
     binary collation for `path ASC`, rather than locale-aware localeCompare
     which produces different orderings for Cyrillic/Unicode paths. */
  if (sort === 'filename') {
    items.sort((a, b) => {
      const pa = a.path || '', pb = b.path || '';
      return pa < pb ? -1 : pa > pb ? 1 : 0;
    });
  } else if (liked) {
    items.sort((a, b) => b.likes - a.likes);
  } else {
    items.sort((a, b) => {
      const aDate = a.date_taken ?? a.created_at ?? '';
      const bDate = b.date_taken ?? b.created_at ?? '';
      const dateCompare = bDate.localeCompare(aDate);
      if (dateCompare !== 0) return dateCompare;
      const pathA = a.path || '', pathB = b.path || '';
      return pathB.localeCompare(pathA);
    });
  }

  const total = items.length;

  /* Mirror server's LIMIT / OFFSET */
  const start = offset ?? 0;
  const slice = limit != null ? items.slice(start, start + limit) : items.slice(start);

  return { items: slice, total };
}

// ---------------------------------------------------------------------------
// Folders
// ---------------------------------------------------------------------------

/**
 * Replace the entire IDB folders store with the given list. This drops stale
 * folder rows that remain from a previous connection/database, so the UI never
 * shows phantom folders that don't exist in the server's library.
 * @param {Object[]} folders
 * @returns {Promise<void>}
 */
export async function idbReplaceFolders(folders) {
  const db = await openDB();
  if (!db.objectStoreNames.contains('folders')) return;
  /* Clear and re-put in a single transaction so a concurrent reader never
     observes the store in an empty intermediate state. */
  await new Promise((resolve, reject) => {
    const tx = db.transaction('folders', 'readwrite');
    const store = tx.objectStore('folders');
    store.clear();
    for (const record of folders || []) store.put(record);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

/**
 * Read all folders from IDB.
 * @returns {Promise<Object[]>}
 */
export async function idbGetFolders() {
  const db = await openDB();
  return getAll(db, 'folders');
}

/**
 * Purge the entire media-browser IndexedDB cache (media, folders and thumbs
 * stores). Used by the "Clean cache" action so the UI re-fetches fresh data
 * from the server instead of showing stale snapshots from a previous
 * connection.
 *
 * @returns {Promise<void>}
 */
export async function idbClearCache() {
  const db = await openDB();
  await Promise.all(
    ['media', 'folders', 'thumbs'].map((storeName) =>
      new Promise((resolve, reject) => {
        if (!db.objectStoreNames.contains(storeName)) return resolve();
        const tx = db.transaction(storeName, 'readwrite');
        tx.objectStore(storeName).clear();
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      })
    )
  );
}
