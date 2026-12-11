/**
 * @file Global scan state context.
 *
 * Tracks whether any import scan is currently active so any component
 * (e.g. Dashboard) can disable actions that shouldn't run during a scan.
 * The ImportProgressBar in Root.jsx is the source of truth — it updates
 * this context as SSE events arrive.
 *
 * `isRefreshing` spans the whole client-driven Refresh loop (all folders),
 * while `isScanning` only reflects server-reported scan activity. Both are
 * needed: the refresh button must stay disabled between per-folder scans.
 *
 * Also carries a transient status message ("Refreshing library…", "Imported
 * 12 files.") that the global RefreshToaster surfaces as a toast.
 */

import { createContext, useContext, useState, useCallback, useRef } from 'react';

const ScanContext = createContext({ isScanning: false, isRefreshing: false });

export function ScanProvider({ children }) {
  const [isScanning, setIsScanning] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);
  /* { index, total, path } for the folder the Refresh loop is currently on. */
  const [refreshFolder, setRefreshFolder] = useState(null);
  const [statusMessage, setStatusMessageState] = useState(null);
  const dismissTimer = useRef(null);
  /* Set to true by the Stop/import-cancel handler so any long-running refresh
     loop (refreshLibrary) can stop issuing new folder scans promptly. */
  const abortRef = useRef(false);

  const setStatusMessage = useCallback((msg) => {
    clearTimeout(dismissTimer.current);
    if (!msg) {
      setStatusMessageState(null);
      return;
    }
    setStatusMessageState(msg);
    dismissTimer.current = setTimeout(() => setStatusMessageState(null), 5000);
  }, []);

  const abortRefresh = useCallback(() => {
    abortRef.current = true;
  }, []);

  return (
    <ScanContext.Provider value={{ isScanning, setIsScanning, isRefreshing, setIsRefreshing, refreshFolder, setRefreshFolder, statusMessage, setStatusMessage, abortRef, abortRefresh }}>
      {children}
    </ScanContext.Provider>
  );
}

export function useScan() {
  return useContext(ScanContext);
}
