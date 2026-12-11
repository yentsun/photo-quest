/**
 * @file POST /scans/:id/cancel -- Cancel an in-progress scan/import.
 *
 * Sets the scan status to 'cancelled'. The processQueue loop checks
 * this status before processing each item and stops if cancelled.
 */

import { SCAN_STATUS } from '@photo-quest/shared';
import { broadcastSse } from '../src/sse.js';
import { json } from '../src/http.js';
import { terminateAllScanWorkers, abortDiscoveryWalk } from '../ops/scanMedia.js';

export default async (kojo, logger) => {
  kojo.ops.addHttpRoute({
    method: 'POST',
    pathname: '/scans/:id/cancel',
  }, async (req, res, params) => {
    const db = kojo.get('db');
    const scanId = Number(params.id);

    /* Verify scan exists and is active. */
    const scan = db.prepare('SELECT id, status FROM scans WHERE id = ?').get(scanId);

    if (!scan) {
      return json(res, 404, { error: 'Scan not found' });
    }

    if (scan.status !== SCAN_STATUS.IMPORTING && scan.status !== SCAN_STATUS.DISCOVERING) {
      return json(res, 400, { error: `Scan is already ${scan.status}` });
    }

    /* Collect every active scan before updating so each one gets an event. */
    const activeScans = db.prepare(
      "SELECT id FROM scans WHERE status IN ('importing', 'discovering')"
    ).all();

    /* Kill all active workers and stop any in-progress disk walks. */
    terminateAllScanWorkers();
    abortDiscoveryWalk();

    /* Mark every importing scan as cancelled in the DB. */
    db.prepare(
      "UPDATE scans SET status = ? WHERE status IN ('importing', 'discovering')"
    ).run(SCAN_STATUS.CANCELLED);

    for (const active of activeScans) {
      broadcastSse({ type: 'import_cancelled', scanId: active.id });
    }
    logger.info(`Scan ${scanId} cancelled by user (${activeScans.length} active scan(s) stopped)`);

    json(res, 200, { scanId, status: SCAN_STATUS.CANCELLED });
  });
};
