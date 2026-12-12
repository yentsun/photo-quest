# Photo Quest — Electron tray (Windows)

This package is a tray launcher and server supervisor, not an embedded window.
It starts the Photo Quest server, waits for its port, and leaves a tray icon;
clicking the icon (or **Open Photo Quest**) opens `http://127.0.0.1:<port>` in
the system browser. Desktop access therefore runs in the browser at
`localhost` — a secure context, so the PWA installs there without TLS. Electron
does not change the HTTPS/mixed-content rules for a remote library.

## Behaviour

- Starts `boot.js` from the bundled `server` resources (or the workspace server
  in dev); in dev it also starts the Vite dev server and waits for port 7838.
- Waits for the server (and, in dev, Vite) before enabling the tray.
- Tray menu: **Open Photo Quest** (`shell.openExternal`), **Server Logs**,
  **Settings** (launch at Windows start; skipped in dev), **About**,
  **Check for Updates**, **Quit**.
- **Check for Updates** uses `electron-updater` against the GitHub release feed.
- Quitting stops the spawned server.
- No `BrowserWindow` is created: closing the browser tab leaves the server
  running in the tray.

## Files

Settings and logs live under the app's `userData` directory
(`app.getPath('userData')`): `settings.json` and `logs/photo-quest.log`. The
packaged server database defaults to `resources/photo-quest.db` unless
`settings.libraryPath` is set.

## Scripts

```sh
pnpm --filter @photo-quest/electron start   # electron . (dev: server + Vite)
pnpm --filter @photo-quest/electron build   # esbuild + electron-builder installer
```

The packaged installer is produced by `build.mjs` via electron-builder and is
published to GitHub Releases by the `v*` tag workflow.
