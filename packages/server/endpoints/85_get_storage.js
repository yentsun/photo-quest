/**
 * @file GET /storage -- Disk usage stats for the library.
 *
 * Reports the size of the database (plus its WAL sidecars), the transcoded
 * outputs and the original media, along with free space on every volume the
 * library touches. Powers the Storage section of the Connections modal.
 * Thumbnails are generated in the browser and never stored on the server, so
 * there is no thumbnail cache to report.
 */

import { json } from '../src/http.js';
import { DB_PATH } from '../src/db.js';
import { collectStorageStats } from '../src/storage.js';

export default async (kojo, logger) => {
  kojo.ops.addHttpRoute({
    method: 'GET',
    pathname: '/storage',
  }, async (req, res) => {
    try {
      const stats = await collectStorageStats({
        db: kojo.get('db'),
        dbPath: DB_PATH,
      });
      json(res, 200, stats);
    } catch (err) {
      logger.error(`[GET /storage] failed: ${err.message}`);
      json(res, 500, { error: 'Could not collect storage stats' });
    }
  });
};
