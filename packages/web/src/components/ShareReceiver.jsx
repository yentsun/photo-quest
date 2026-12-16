/**
 * @file Processes media and links shared into the native app.
 *
 * Mounted inside the server-ready tree, so shares received before the user
 * connects to a server wait in the native queue and upload as soon as the app
 * is usable. Each item is uploaded natively to POST /media/upload; the server
 * then scans the upload directory so the imported media appears in the grid.
 */

import { useCallback, useContext, useEffect, useRef } from 'react';
import { actions } from '@photo-quest/shared';
import GlobalContext from '../globalContext.js';
import { useRefresh } from '../contexts/RefreshContext.jsx';
import { useScan } from '../contexts/ScanContext.jsx';
import {
  getPendingShares,
  uploadSharedItem,
  removeSharedItem,
  onShareReceived,
  isShareTargetAvailable,
} from '../services/shareTarget.js';

export default function ShareReceiver() {
  const { dispatch } = useContext(GlobalContext);
  const { bump } = useRefresh();
  const { setStatusMessage } = useScan();
  const busy = useRef(false);
  const rerun = useRef(false);
  /* Items that failed transiently this session stay in the native queue for
     retry on a later launch, but are skipped here so another share event does
     not retry them in a loop. */
  const attempted = useRef(new Set());

  const processQueue = useCallback(async () => {
    if (!isShareTargetAvailable()) return;
    if (busy.current) {
      rerun.current = true;
      return;
    }
    busy.current = true;
    try {
      do {
        rerun.current = false;
        const pending = await getPendingShares();
        const items = pending.filter(item => !attempted.current.has(item.id));
        if (items.length === 0) break;

        let uploaded = 0;
        const failures = [];
        for (let i = 0; i < items.length; i++) {
          const progress = items.length > 1 ? ` (${i + 1}/${items.length})` : '';
          setStatusMessage(`Uploading shared media${progress}…`);
          try {
            await uploadSharedItem(items[i]);
            await removeSharedItem(items[i].id);
            attempted.current.delete(items[i].id);
            uploaded++;
          } catch (err) {
            failures.push(err?.message || 'Upload failed');
            if (err?.code === 'INVALID_SHARE') {
              /* Unsupported file/link or rejected request: retrying cannot
                 succeed, so drop it from the queue. */
              await removeSharedItem(items[i].id).catch(() => {});
            } else {
              attempted.current.add(items[i].id);
            }
          }
        }

        if (uploaded > 0) {
          setStatusMessage(`Uploaded ${uploaded} shared item${uploaded === 1 ? '' : 's'}.`);
          bump();
        }
        if (failures.length > 0) {
          dispatch({ type: actions.TOAST_SHOWN, message: failures[0], toastType: 'error' });
        }
      } while (rerun.current);
    } catch (err) {
      dispatch({
        type: actions.TOAST_SHOWN,
        message: err?.message || 'Could not read shared media',
        toastType: 'error',
      });
    } finally {
      busy.current = false;
    }
  }, [bump, dispatch, setStatusMessage]);

  useEffect(() => {
    if (!isShareTargetAvailable()) return undefined;
    let disposed = false;
    let handle = null;

    processQueue();
    onShareReceived(() => { if (!disposed) processQueue(); })
      .then((h) => {
        if (disposed) h?.remove?.();
        else handle = h;
      })
      .catch(() => {});

    return () => {
      disposed = true;
      handle?.remove?.();
    };
  }, [processQueue]);

  return null;
}
