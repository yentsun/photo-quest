/**
 * @file Verifies the generated Blood data module is wired into the shared
 * package's public API and keeps the canonical values.
 */

import test from 'node:test';
import * as shared from '../index.js';
import * as dictionary from '../dictionary/index.js';
import * as schema from '../schema.js';
import * as routes from '../routes.js';
import * as data from '../generated/data.js';

test('shared package re-exports generated Blood data', (t) => {
  t.assert.strictEqual(shared.actions.TOAST_SHOWN, 'TOAST_SHOWN');
  t.assert.strictEqual(Object.keys(shared.actions).length, 10);
  t.assert.strictEqual(shared.words.token, 'token');
  t.assert.strictEqual(shared.toasterTimeout, 5000);
  t.assert.strictEqual(shared.slideshowInterval, 5000);
  t.assert.strictEqual(shared.HASH_VERSION, 2);

  t.assert.strictEqual(shared.MEDIA_STATUS.TRANSCODING, 'transcoding');
  t.assert.strictEqual(shared.MEDIA_TYPE.IMAGE, 'image');
  t.assert.strictEqual(shared.SCAN_STATUS.DISCOVERING, 'discovering');
  t.assert.strictEqual(shared.IMPORT_STATUS.COMPLETED, 'completed');
  t.assert.strictEqual(shared.JOB_STATUS.CANCELLED, 'cancelled');
  t.assert.strictEqual(shared.JOB_TYPE.TRANSCODE, 'transcode');

  t.assert.deepStrictEqual(shared.VIDEO_EXTENSIONS, data.VIDEO_EXTENSIONS);
  t.assert.deepStrictEqual(shared.IMAGE_EXTENSIONS, data.IMAGE_EXTENSIONS);
  t.assert.deepStrictEqual(
    shared.SUPPORTED_EXTENSIONS,
    [...shared.VIDEO_EXTENSIONS, ...shared.IMAGE_EXTENSIONS]
  );
  t.assert.strictEqual(shared.SUPPORTED_EXTENSIONS.length, 20);

  t.assert.strictEqual(dictionary.actions, data.actions);
  t.assert.strictEqual(schema.CREATE_MEDIA_TABLE, data.CREATE_MEDIA_TABLE);
  t.assert.strictEqual(routes.apiRoutes, data.apiRoutes);
});

test('schema and route values come from the generated module', (t) => {
  t.assert.match(schema.CREATE_MEDIA_TABLE, /CREATE TABLE IF NOT EXISTS media/);
  t.assert.match(schema.CREATE_MEDIA_TABLE, /hash_version INTEGER/);
  t.assert.match(schema.CREATE_JOBS_TABLE, /ON DELETE CASCADE/);
  t.assert.match(schema.CREATE_SCANS_TABLE, /CREATE TABLE IF NOT EXISTS scans/);
  t.assert.match(schema.CREATE_FOLDERS_TABLE, /thumbnail_media_id INTEGER REFERENCES media\(id\) ON DELETE SET NULL/);
  t.assert.match(schema.CREATE_IMPORT_QUEUE_TABLE, /REFERENCES scans\(id\) ON DELETE CASCADE/);
  t.assert.match(schema.CREATE_FAILED_SNAPSHOT_TABLE, /CHECK \(id = 1\)/);

  t.assert.strictEqual(Object.keys(routes.clientRoutes).length, 13);
  t.assert.strictEqual(routes.clientRoutes.dashboard, '/dashboard');
  t.assert.strictEqual(routes.clientRoutes.tag, '/tags/:tag');
  t.assert.strictEqual(Object.keys(routes.apiRoutes).length, 38);
  t.assert.strictEqual(routes.apiRoutes.mediaScan, '/media/scan');
  t.assert.strictEqual(routes.apiRoutes.failedRepair, '/failed/repair');
  t.assert.strictEqual(routes.apiRoutes.jobEvents, '/jobs/events');
  t.assert.strictEqual(routes.apiRoutes.storageManifest, '/storage/manifest');
});
