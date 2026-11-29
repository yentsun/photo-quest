import { useState, useEffect, useCallback, useRef } from 'react';
import { Outlet, useLocation } from 'react-router-dom';
import { Header } from './layout/index.js';
import { IconButton, Icon, ProgressBar } from './ui/index.js';
import { useRefresh } from '../contexts/RefreshContext.jsx';
import { useScan } from '../contexts/ScanContext.jsx';
import { useJobs, useJobProgressUpdater } from '../contexts/JobProgressContext.jsx';
import { fetchJobs, cancelScan, purgeMedia } from '../utils/api.js';
import { discoverServer, redirectToServer } from '../services/serverPool.js';
import { JOB_STATUS } from '@photo-quest/shared';

/**
 * Global refresh/import toaster. Surfaces two things as fixed-position toasts
 * (bottom-right, stacking on top of each other):
 *
 *  1. Live scan progress — discovery ("Scanning <folder>…", indeterminate),
 *     date refresh and import ("N/M") with a Stop button — shown for the
 *     duration of every active scan.
 *  2. Transient status messages — "Refreshing library…", "Imported N files.",
 *     refresh failures, etc. — surfaced via the ScanContext by Dashboard.
 *
 * Auto-dismisses: the status message clears on a timer; scan progress
 * disappears when the last tracked scan completes or is cancelled.
 */
function RefreshToaster() {
  /* Active scans keyed by id. A Refresh dispatches one scan per folder while
     earlier scans may still be importing, so progress must span all of them
     instead of tracking only the first. */
  const [scans, setScans] = useState({});
  /* Media ids the server removed, batched so a merge/cleanup triggers one purge. */
  const pendingRemovals = useRef(new Set());
  const removalTimer = useRef(null);
  const { bump } = useRefresh();
  const { setIsScanning, isRefreshing, refreshFolder, statusMessage, abortRefresh } = useScan();

  const updateScan = useCallback((scanId, patch) => {
    setScans(prev => ({
      ...prev,
      [scanId]: { ...(prev[scanId] || {}), ...patch },
    }));
  }, []);

  const removeScan = useCallback((scanId) => {
    setScans(prev => {
      if (!prev[scanId]) return prev;
      const next = { ...prev };
      delete next[scanId];
      return next;
    });
  }, []);

  const syncFromServer = useCallback(() => {
    fetch('/scans')
      .then(r => r.json())
      .then(list => {
        const next = {};
        for (const scan of list) {
          if (scan.status !== 'discovering' && scan.status !== 'importing') continue;
          next[scan.id] = {
            phase: scan.status === 'importing' ? 'importing' : 'discovering',
            dirPath: scan.dir_path,
            processed: scan.processed,
            total: scan.total,
          };
        }
        setScans(next);
      })
      .catch(() => {});
  }, []);

  const activeCount = Object.keys(scans).length;

  useEffect(() => {
    setIsScanning(activeCount > 0);
  }, [activeCount, setIsScanning]);

  useEffect(() => {
    let es = null;
    let reconnectTimer = null;
    let destroyed = false;

    const connect = () => {
      if (destroyed) return;
      syncFromServer();
      es = new EventSource('/jobs/events');

      es.onmessage = (event) => {
        try {
          const data = JSON.parse(event.data);

          if (data.type === 'scan_started') {
            updateScan(data.scanId, {
              phase: 'discovering',
              dirPath: data.dirPath,
              directories: 0,
              files: 0,
            });
            return;
          }

          if (data.type === 'scan_progress') {
            updateScan(data.scanId, data.phase === 'discovering'
              ? { phase: 'discovering', directories: data.directories, files: data.files }
              : { phase: data.phase, processed: data.processed, total: data.total });
            return;
          }

          if (data.type === 'import_started') {
            updateScan(data.scanId, {
              phase: 'importing',
              processed: data.processed,
              total: data.total,
            });
            return;
          }

          if (data.type === 'import_progress') {
            updateScan(data.scanId, {
              phase: 'importing',
              processed: data.processed,
              total: data.total,
            });
            if (data.processed % 50 === 0) bump();
            return;
          }

          if (data.type === 'import_complete' || data.type === 'import_cancelled') {
            removeScan(data.scanId);
            setTimeout(bump, 500);
            return;
          }

          /* Records removed server-side (delete, merge, cleanup): drop them from
             the caches and re-fetch so they vanish from the grids. */
          if (data.type === 'media_removed') {
            for (const id of data.ids || []) pendingRemovals.current.add(id);
            if (!removalTimer.current) {
              removalTimer.current = setTimeout(() => {
                removalTimer.current = null;
                const ids = [...pendingRemovals.current];
                pendingRemovals.current.clear();
                purgeMedia(ids).finally(() => bump());
              }, 300);
            }
            return;
          }
        } catch { /* ignore parse errors */ }
      };

      es.onerror = () => { es.close(); reconnectTimer = setTimeout(connect, 3000); };
    };

    connect();
    return () => {
      destroyed = true;
      clearTimeout(reconnectTimer);
      if (removalTimer.current) clearTimeout(removalTimer.current);
      es?.close();
    };
  }, [bump, syncFromServer, updateScan, removeScan]);

  const handleCancel = useCallback(async () => {
    /* Stop the client-side refresh loop from firing new folder scans. */
    abortRefresh();
    const scanIds = Object.keys(scans).map(Number);
    for (const scanId of scanIds) {
      try {
        await cancelScan(scanId);
      } catch (err) {
        if (!err.message?.includes('already')) console.error('Failed to cancel scan:', err);
      }
    }
  }, [scans, abortRefresh]);

  const activeScans = Object.values(scans);
  const discovering = activeScans.filter(s => s.phase === 'discovering');
  const refreshingDates = activeScans.filter(s => s.phase === 'refreshing_dates');
  const importing = activeScans.filter(s => s.phase === 'importing');
  const showScanPanel = activeScans.length > 0 || isRefreshing;

  const folderName = (p) => (p ? p.split(/[/\\]/).filter(Boolean).pop() : 'folder');
  const folderLabel = refreshFolder
    ? `Folder ${refreshFolder.index} of ${refreshFolder.total}`
    : null;

  const datesDone = refreshingDates.reduce((n, s) => n + (s.processed || 0), 0);
  const datesTotal = refreshingDates.reduce((n, s) => n + (s.total || 0), 0);
  const importDone = importing.reduce((n, s) => n + (s.processed || 0), 0);
  const importTotal = importing.reduce((n, s) => n + (s.total || 0), 0);

  let stage = 0;
  let phaseName = '';
  let phaseText = 'Starting…';
  let pct = 0;
  let indeterminate = false;

  if (discovering.length > 0) {
    indeterminate = true;
    stage = 1;
    const name = discovering.length === 1
      ? folderName(discovering[0].dirPath)
      : `${discovering.length} folders`;
    phaseName = `Scanning ${name}`;
    phaseText = `${phaseName}…`;
  } else if (refreshingDates.length > 0) {
    stage = 2;
    phaseName = 'Refreshing dates';
    phaseText = `${phaseName}…`;
    pct = datesTotal ? (datesDone / datesTotal) * 100 : 0;
  } else if (importing.length > 0) {
    stage = 3;
    phaseName = 'Importing';
    phaseText = `${phaseName}…`;
    pct = importTotal ? (importDone / importTotal) * 100 : 0;
  } else {
    indeterminate = true;
  }

  /* One bar for the whole Refresh: completed folders plus the date-refresh
     fraction of the folder in progress. Phase-specific bars are used only for
     scans not started by the Refresh loop. */
  let title = phaseText;
  let detail = null;
  if (isRefreshing) {
    title = 'Refreshing library…';
    detail = [
      folderLabel,
      stage > 0 ? `Stage ${stage} of 3` : null,
      phaseName,
    ].filter(Boolean).join(' · ');
    if (refreshFolder?.total > 0) {
      const inFolder = datesTotal > 0 ? datesDone / datesTotal : 0;
      pct = ((refreshFolder.index - 1 + inFolder) / refreshFolder.total) * 100;
      indeterminate = datesTotal === 0;
    } else {
      indeterminate = true;
    }
  }

  return (
    <div className="refresh-toaster-stack">
      {showScanPanel && (
        <div className="toaster toaster-info refresh-toaster">
          <span className="spinner spinner-sm" />
          <div className="refresh-toaster-body">
            <p className="refresh-toaster-title">{title}</p>
            {detail && <p className="refresh-toaster-detail">{detail}</p>}
            <ProgressBar value={pct} width={20} indeterminate={indeterminate} />
          </div>
          <IconButton
            icon={<Icon name="close" className="icon-sm" />}
            label={isRefreshing ? 'Stop refresh' : 'Stop import'}
            size="sm"
            onClick={handleCancel}
          />
        </div>
      )}
      {!showScanPanel && statusMessage && (
        <div className="toaster toaster-info refresh-toaster">
          <div className="refresh-toaster-body">
            <p className="refresh-toaster-title">{statusMessage}</p>
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * Non-blocking transcode indicator. Shows the currently-running job with a
 * progress bar and a queued count, so the user can keep browsing the app.
 * Auto-dismisses when no transcode is active.
 */
function TranscodeToaster() {
  const jobs = useJobs();
  const running = jobs.find(j => j.status === JOB_STATUS.RUNNING);
  const queued = jobs.filter(j => j.status === JOB_STATUS.PENDING).length;
  const active = running || queued > 0;

  if (!active) return null;

  return (
    <div className="toaster toaster-transcode">
      {running ? (
        <>
          <span className="spinner spinner-sm" />
          <div className="toaster-transcode-body">
            <p>Transcoding "{running.title}"…</p>
            {running.progress != null
              ? <ProgressBar value={running.progress} width={20} showPct={false} />
              : <ProgressBar width={20} indeterminate showPct={false} />}
          </div>
        </>
      ) : (
        <span className="spinner spinner-sm" />
      )}
      {queued > 0 && <span className="toaster-transcode-queued">{queued} queued</span>}
    </div>
  );
}

export default function Root() {
  const location = useLocation();
  const isViewer = location.pathname.startsWith('/media/');
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem('sidebar-collapsed') === 'true');

  const toggleSidebar = useCallback(() => {
    setCollapsed(c => {
      const next = !c;
      localStorage.setItem('sidebar-collapsed', next);
      return next;
    });
  }, []);

  /* Basic server discovery: if the current origin is unreachable, probe the
     pool of known servers and redirect to the first one that responds. */
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const server = await discoverServer();
      if (!cancelled) redirectToServer(server);
    })();
    return () => { cancelled = true; };
  }, []);

  return (
    <div className={`app${isViewer ? ' app--viewer' : ''}`} style={collapsed ? { '--sidebar-w': '52px' } : undefined}>
      <Header collapsed={collapsed} onToggle={toggleSidebar} />
      <div className="app-body">
        <main className="main-area">
          <Outlet />
        </main>
      </div>
      <RefreshToaster />
    </div>
  );
}
