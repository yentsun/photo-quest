/**
 * @file Generated from packages/shared/blood/shared.blood by blood/build.mjs.
 * Do not edit directly; run `node packages/shared/blood/build.mjs`.
 */

export const actions = {
  "SETTINGS_LOADED": "SETTINGS_LOADED",
  "SETTING_UPDATED": "SETTING_UPDATED",
  "ERROR_DISMISSED": "ERROR_DISMISSED",
  "TOAST_SHOWN": "TOAST_SHOWN",
  "TOAST_PROGRESS": "TOAST_PROGRESS",
  "TOAST_DISMISSED": "TOAST_DISMISSED",
  "SLIDESHOW_START": "SLIDESHOW_START",
  "SLIDESHOW_STOP": "SLIDESHOW_STOP",
  "SLIDESHOW_NEXT": "SLIDESHOW_NEXT",
  "SLIDESHOW_PREV": "SLIDESHOW_PREV",
};
export const words = {
  "token": "token",
};
export const toasterTimeout = 5000;
export const slideshowInterval = 5000;
export const HASH_VERSION = 2;
export const MEDIA_STATUS = {
  "PENDING": "pending",
  "PROBING": "probing",
  "PROBED": "probed",
  "TRANSCODING": "transcoding",
  "READY": "ready",
  "ERROR": "error",
};
export const MEDIA_TYPE = {
  "VIDEO": "video",
  "IMAGE": "image",
};
export const SCAN_STATUS = {
  "DISCOVERING": "discovering",
  "IMPORTING": "importing",
  "COMPLETED": "completed",
  "CANCELLED": "cancelled",
  "FAILED": "failed",
};
export const IMPORT_STATUS = {
  "PENDING": "pending",
  "COMPLETED": "completed",
  "FAILED": "failed",
};
export const JOB_STATUS = {
  "PENDING": "pending",
  "RUNNING": "running",
  "PAUSED": "paused",
  "COMPLETED": "completed",
  "FAILED": "failed",
  "CANCELLED": "cancelled",
};
export const JOB_TYPE = {
  "TRANSCODE": "transcode",
};
export const VIDEO_EXTENSIONS = [".mp4", ".mkv", ".avi", ".mov", ".wmv", ".flv", ".webm", ".m4v", ".mpg", ".mpeg", ".3gp", ".ts"];
export const IMAGE_EXTENSIONS = [".jpg", ".jpeg", ".png", ".gif", ".webp", ".bmp", ".heic", ".jfif"];
export const SUPPORTED_EXTENSIONS = [".mp4", ".mkv", ".avi", ".mov", ".wmv", ".flv", ".webm", ".m4v", ".mpg", ".mpeg", ".3gp", ".ts", ".jpg", ".jpeg", ".png", ".gif", ".webp", ".bmp", ".heic", ".jfif"];
export const CREATE_MEDIA_TABLE = `
  CREATE TABLE IF NOT EXISTS media (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    path TEXT NOT NULL UNIQUE,
    title TEXT NOT NULL,
    type TEXT NOT NULL DEFAULT 'video',
    folder TEXT,
    duration REAL,
    width INTEGER,
    height INTEGER,
    codec TEXT,
    status TEXT NOT NULL DEFAULT 'pending',
    transcoded_path TEXT,
    size INTEGER,
    likes INTEGER NOT NULL DEFAULT 0,
    hidden INTEGER NOT NULL DEFAULT 0,
    hash TEXT,
    hash_version INTEGER,
    orientation INTEGER,
    camera TEXT,
    date_taken TEXT,
    thumbnail_time REAL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  )
`;
export const CREATE_JOBS_TABLE = `
  CREATE TABLE IF NOT EXISTS jobs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    media_id INTEGER NOT NULL,
    type TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    progress REAL DEFAULT 0,
    error TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (media_id) REFERENCES media(id) ON DELETE CASCADE
  )
`;
export const CREATE_SCANS_TABLE = `
  CREATE TABLE IF NOT EXISTS scans (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    dir_path TEXT NOT NULL,
    total INTEGER NOT NULL DEFAULT 0,
    processed INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'discovering',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  )
`;
export const CREATE_FOLDERS_TABLE = `
  CREATE TABLE IF NOT EXISTS folders (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    path TEXT NOT NULL UNIQUE,
    name TEXT,
    thumbnail_media_id INTEGER REFERENCES media(id) ON DELETE SET NULL,
    thumbnail_time REAL
  )
`;
export const CREATE_IMPORT_QUEUE_TABLE = `
  CREATE TABLE IF NOT EXISTS import_queue (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    scan_id INTEGER NOT NULL,
    path TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    error TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (scan_id) REFERENCES scans(id) ON DELETE CASCADE
  )
`;
export const CREATE_FAILED_SNAPSHOT_TABLE = `
  CREATE TABLE IF NOT EXISTS failed_snapshot (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    json TEXT NOT NULL,
    group_count INTEGER NOT NULL DEFAULT 0,
    failed_count INTEGER NOT NULL DEFAULT 0,
    computed_at INTEGER NOT NULL DEFAULT 0
  )
`;
export const clientRoutes = {
  "root": "/",
  "login": "/login",
  "dashboard": "/dashboard",
  "timeline": "/timeline",
  "liked": "/liked",
  "folder": "/folder/:id",
  "media": "/media/:id",
  "tags": "/tags",
  "tag": "/tags/:tag",
  "transcodes": "/transcodes",
  "duplicates": "/duplicates",
  "failed": "/failed",
  "connections": "/connections",
};
export const apiRoutes = {
  "media": "/media",
  "mediaById": "/media/:id",
  "mediaLike": "/media/:id/like",
  "mediaLikesReset": "/media/:id/likes",
  "mediaTags": "/media/:id/tags",
  "mediaEffect": "/media/:id/effect",
  "mediaThumbnail": "/media/:id/thumbnail",
  "mediaDuplicates": "/media/:id/duplicates",
  "mediaOpen": "/media/:id/open",
  "mediaScan": "/media/scan",
  "openFolder": "/open-folder",
  "mediaAdd": "/media/add",
  "mediaFindFolder": "/media/find-folder",
  "folders": "/folders",
  "folderById": "/folders/:id",
  "mediaFolder": "/media/folder/:id",
  "stream": "/stream/:id",
  "image": "/image/:id",
  "tags": "/tags",
  "jobs": "/jobs",
  "jobsPause": "/jobs/pause",
  "jobsResume": "/jobs/resume",
  "jobCancel": "/jobs/:id/cancel",
  "jobRetry": "/jobs/:id/retry",
  "jobEvents": "/jobs/events",
  "network": "/network",
  "libraryPick": "/library/pick",
  "libraryConnect": "/library/connect",
  "libraryStatus": "/library",
  "storage": "/storage",
  "storageBackup": "/storage/backup",
  "storageManifest": "/storage/manifest",
  "mediaUpload": "/media/upload",
  "duplicates": "/duplicates",
  "duplicatesMerge": "/duplicates/merge",
  "duplicatesDelete": "/duplicates/delete",
  "failed": "/failed",
  "failedRepair": "/failed/repair",
};
