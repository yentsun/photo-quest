/**
 * @file Shared media action hooks (like, delete, scan, remove folder).
 *
 * No auto-fetching — each page fetches its own data via the refresh signal.
 */

import { useCallback } from 'react';
import { useRefresh } from '../contexts/RefreshContext.jsx';
import { useScan } from '../contexts/ScanContext.jsx';
import {
  likeMedia as likeMediaApi,
  deleteMedia as deleteMediaApi,
  scanMedia as scanMediaApi,
  removeFolder as removeFolderApi,
  pruneMediaCache,
} from '../utils/api.js';

/**
 * Hook for media mutation actions. Does NOT fetch or store media data.
 * Pages fetch their own data; this hook provides shared write operations.
 */
export function useMediaActions() {
  const { bump, setLikedCount } = useRefresh();
  const { abortRef } = useScan();

  const likeMedia = useCallback(async (media) => {
    try {
      const { likedCount } = await likeMediaApi(media.id);
      /* Update the sidebar count directly from the response — no extra fetch. */
      if (likedCount != null) setLikedCount(likedCount);
    } catch (err) {
      console.error('Failed to like media:', err);
    }
  }, [setLikedCount]);

  const deleteMedia = useCallback(async (mediaId) => {
    await deleteMediaApi(mediaId);
    bump();
  }, [bump]);

  const addFolderWithPath = useCallback(async (folderPath) => {
    return scanMediaApi(folderPath);
  }, []);

  const removeFolder = useCallback(async (folderId) => {
    const result = await removeFolderApi(folderId);
    bump();
    return result;
  }, [bump]);

  const refreshLibrary = useCallback(async (folders, onProgress) => {
    let scannedFolders = 0;
    let newFiles = 0;
    let failedFolders = 0;
    let cancelled = false;

    const folderPaths = [...new Set(folders.map(f => f.path).filter(Boolean))];

    /* A fresh refresh is a fresh intent: clear any abort set by a prior
       cancel (e.g. a previously cancelled add-folder import), otherwise the
       first folder would be silently skipped. */
    abortRef.current = false;

    for (let i = 0; i < folderPaths.length; i++) {
      /* If the user pressed Stop, stop firing new folder scans immediately. */
      if (abortRef.current) { cancelled = true; break; }
      const folderPath = folderPaths[i];
      try {
        onProgress?.({ index: i + 1, total: folderPaths.length, path: folderPath });
        const result = await scanMediaApi(folderPath);
        if (result.cancelled) {
          cancelled = true;
          break;
        }
        newFiles += result.total || 0;
        scannedFolders++;
      } catch (err) {
        console.error(`Failed to rescan ${folderPath}:`, err);
        failedFolders++;
      }
    }

    abortRef.current = false;
    bump();

    /* Refresh also reconciles the local snapshot: drop any record the server no
       longer has (removed here or elsewhere) so it doesn't linger in a grid. */
    pruneMediaCache()
      .then(removed => { if (removed > 0) bump(); })
      .catch(() => {});

    return { serverFolders: scannedFolders, clientFolders: 0, newFiles, failedFolders, cancelled };
  }, [bump, abortRef]);

  return { likeMedia, deleteMedia, addFolderWithPath, removeFolder, refreshLibrary };
}
