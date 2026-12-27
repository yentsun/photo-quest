import { useState, useEffect, useCallback } from 'react';
import config from '@photo-quest/shared/config.defaults';
import { setApiBase } from '../config/apiBase.js';
import {
  getKnownServers,
  getActiveServer,
  addKnownServer,
  setActiveServer,
  currentServerUrl,
  fetchServerNetwork,
  seedFromNetwork,
  normalizeServerUrl,
  isLoopbackServerUrl,
} from '../services/serverPool.js';
import { selectConnectCandidates } from '../utils/connectCandidates.js';
import { isNativeApp } from '../utils/platform.js';
import { parseServerAddress } from '../utils/serverAddress.js';
import { Button, Icon, Input, Modal } from './ui/index.js';
import QrScannerModal from './QrScannerModal.jsx';

/* The server's port is a constant, documented identity. In a bundled/static
 * shell the UI runs on a different port (or origin) and `/network` is
 * unreachable, so this is the only hint we have for where the library lives. */
const SERVER_PORT = config.serverPort;

/** Resolve the /network payload for a candidate base, or null if unreachable
 *  or not actually a Photo Quest server. */
async function fetchNetworkFor(base) {
  return fetchServerNetwork(base, { timeout: 4000 });
}

export default function ConnectScreen({ onConnected }) {
  /** @type {[{ url: string, reachable: boolean }[], Function]} */
  const [candidates, setCandidates] = useState([]);
  /* Prefill the manual entry with the server we last connected to (or, before
     the first successful connect, the most recently learned address), so a
     changed network only needs an edit rather than retyping the address. */
  const [manual, setManual] = useState(() => {
    const known = getKnownServers();
    return getActiveServer() ?? known[known.length - 1] ?? '';
  });
  const [selected, setSelected] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [showManual, setShowManual] = useState(false);
  const [showScan, setShowScan] = useState(false);
  const [testing, setTesting] = useState(null);

  /* Gather candidate servers: saved addresses, addresses advertised by a server
     that answered, and (outside the native shell) the page origin and its host
     on the server port. In the native app the page origin is the bundled UI's
     localhost, so it is never probed or listed; the only way to reach a desktop
     server is a saved connection, network hints, or the desktop QR code. */
  const refreshCandidates = useCallback(async () => {
    const native = isNativeApp();
    const known = getKnownServers();
    const probeUrls = [];
    const seen = new Set();
    const pushProbe = (url) => {
      const normalized = normalizeServerUrl(url);
      if (!normalized || seen.has(normalized)) return;
      seen.add(normalized);
      probeUrls.push(normalized);
    };

    if (!native) pushProbe(currentServerUrl());
    for (const url of known) pushProbe(url);
    /* The server's fixed port on loopback is always worth probing: on desktop
       it finds the server behind a static host on another port, and in the
       native app `adb reverse` (and a server running on the device) can make
       it reachable. It is only listed when it answers or was saved. */
    pushProbe(`http://localhost:${SERVER_PORT}/`);
    if (!native) {
      const host = window.location.hostname;
      if (host && host !== 'localhost' && host !== '127.0.0.1') {
        pushProbe(`http://${host}:${SERVER_PORT}/`);
      }
    }

    const first = await Promise.all(probeUrls.map(async (url) => ({
      url,
      net: await fetchNetworkFor(url),
    })));

    /* Any server that answered tells us every address it advertises. Probe those
       too so only addresses this phone can actually reach are listed. */
    const advertised = [];
    const seenAdvertised = new Set(probeUrls);
    const addAdvertised = (url) => {
      const normalized = normalizeServerUrl(url);
      if (!normalized || seenAdvertised.has(normalized)) return;
      if (native && isLoopbackServerUrl(normalized)) return;
      seenAdvertised.add(normalized);
      advertised.push(normalized);
    };
    for (const { net } of first) {
      if (!net) continue;
      addAdvertised(net.local);
      addAdvertised(net.canonical);
      addAdvertised(net.network);
      for (const alt of net.alternatives ?? []) addAdvertised(alt);
    }
    const second = await Promise.all(advertised.map(async (url) => ({
      url,
      net: await fetchNetworkFor(url),
    })));

    const list = selectConnectCandidates({ probed: [...first, ...second], known, native });
    setCandidates(list);
    setSelected((prev) => {
      if (prev && list.some((c) => c.url === prev)) return prev;
      return list.find((c) => c.reachable)?.url ?? list[0]?.url ?? null;
    });
  }, []);

  useEffect(() => { refreshCandidates(); }, [refreshCandidates]);

  const handleConnect = useCallback(async (url) => {
    setBusy(true);
    setError(null);
    setTesting(url);
    try {
      const net = await fetchNetworkFor(url);
      if (!net) throw new Error('No server responded at that address');
      setActiveServer(url);
      addKnownServer(url);
      /* Seed the pool with every address the server advertises. The server's
         loopback address is only useful outside the phone shell. */
      seedFromNetwork(net, { includeLoopback: !isNativeApp() });
      setApiBase(url);
      onConnected?.(url);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
      setTesting(null);
    }
  }, [onConnected]);

  const handleManualSubmit = async (e) => {
    e.preventDefault();
    const url = parseServerAddress(manual, SERVER_PORT);
    if (!url) { setError(`Enter the server address, e.g. 192.168.1.50 or http://192.168.1.50:${SERVER_PORT}`); return; }
    await handleConnect(url);
  };

  const handleScan = useCallback(async (value) => {
    setShowScan(false);
    setError(null);
    const url = parseServerAddress(value, SERVER_PORT);
    if (!url) {
      setError('That QR code does not contain a Photo Quest server address.');
      return;
    }
    setManual(url);
    await handleConnect(url);
  }, [handleConnect]);

  return (
    <div className="connect-screen">
      <div className="connect-card">
        <div className="connect-logo">
          <span className="accent-glyph" aria-hidden="true">◈</span>
        </div>
        <h1 className="connect-title">Connect to your library</h1>
        <p className="connect-sub text-mut">
          {isNativeApp()
            ? 'Scan the QR code shown in Photo Quest on your desktop, or choose a saved server.'
            : 'Your library server was not reachable. Choose a server below.'}
        </p>

        {/* Saved and discovered servers */}
        <div className="connect-list">
          {candidates.length === 0 && !busy && (
            <p className="text-mut">
              {isNativeApp()
                ? 'No saved connections yet. Scan the desktop QR code or enter the server address.'
                : 'No servers found. Enter the address of your Photo Quest server.'}
            </p>
          )}
          {candidates.map((c) => (
            <button
              key={c.url}
              className={`connect-item${selected === c.url ? ' connect-item--active' : ''}`}
              onClick={() => setSelected(c.url)}
              type="button"
            >
              <Icon name="network" className="icon-sm" />
              <span className="connect-item-url">{c.url}</span>
              {!c.reachable && <span className="connect-item-offline">offline</span>}
            </button>
          ))}
        </div>

        {error && <p className="connect-error">{error}</p>}

        <div className="connect-actions">
          {selected && (
            <Button
              variant="primary"
              size="lg"
              disabled={busy}
              onClick={() => handleConnect(selected)}
              icon={busy && testing === selected ? <span className="spinner spinner-sm" /> : <Icon name="connect" className="icon-sm" />}
            >
              {busy && testing === selected ? 'Connecting…' : 'Connect'}
            </Button>
          )}
          <Button
            variant={selected ? 'ghost' : 'primary'}
            size="lg"
            onClick={() => { setError(null); setShowScan(true); }}
            icon={<Icon name="qr" className="icon-sm" />}
          >
            Scan QR code
          </Button>
          <Button variant="ghost" size="lg" onClick={() => setShowManual(true)}>
            <Icon name="plus" className="icon-sm" />
            Enter address
          </Button>
        </div>
      </div>

      <QrScannerModal
        open={showScan}
        onClose={() => setShowScan(false)}
        onDetected={handleScan}
      />

      <Modal open={showManual} onClose={() => setShowManual(false)} title="Connect to server">
        <form onSubmit={handleManualSubmit} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <Input
            autoFocus
            placeholder="192.168.1.50"
            value={manual}
            onChange={(e) => setManual(e.target.value)}
          />
          <p className="text-mut" style={{ fontSize: 'var(--fs-sm)' }}>
            Plain addresses default to port {SERVER_PORT}. Use the address shown
            under the QR code in the desktop sidebar, or scan that QR code from the
            connect screen.
          </p>
          {error && <p className="connect-error">{error}</p>}
          <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
            <Button variant="ghost" type="button" onClick={() => setShowManual(false)}>Cancel</Button>
            <Button type="submit" disabled={busy}>{busy ? 'Connecting…' : 'Connect'}</Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
