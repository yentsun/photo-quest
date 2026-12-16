/**
 * @file Queue a single uploaded media file for import.
 *
 * Kojo op: accessed as `kojo.ops.importUploadedFile(filePath)`. Unlike a full
 * directory scan, this only queues the provided file — uploads do not rescan
 * or re-probe every existing file in the upload directory.
 */

import { importUploadedFile } from './scanMedia.js';

export default function (filePath) {
  const [kojo, logger] = this;
  return importUploadedFile(kojo, logger, filePath);
}
