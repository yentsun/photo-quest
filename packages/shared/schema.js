/**
 * @file SQLite table definitions shared between the server and the worker.
 *
 * The canonical SQL lives in blood/shared.blood and is generated into
 * generated/data.js.
 */

export {
  CREATE_MEDIA_TABLE,
  CREATE_JOBS_TABLE,
  CREATE_SCANS_TABLE,
  CREATE_IMPORT_QUEUE_TABLE,
  CREATE_FOLDERS_TABLE,
  CREATE_FAILED_SNAPSHOT_TABLE,
} from './generated/data.js';
