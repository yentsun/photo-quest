# Photo Quest — Tauri desktop app (Windows)

Tray launcher, server supervisor, and a native WebView2 window running the Photo
Quest web client.

- Starts the bundled Node runtime on `boot.js` (workspace `server/boot.js` in
  dev), waits for the server port, then opens a WebView2 window at
  `http://127.0.0.1:<port>`.
- Closing the window hides it to the tray; the server keeps running.
- Tray menu: **Open Photo Quest**, **Server Logs**, **Launch at Windows start**,
  **About**, **Check for Updates** (opens GitHub releases), **Quit**.
- Stores settings in `%APPDATA%\Photo Quest\settings.json` and logs in
  `%APPDATA%\Photo Quest\logs\photo-quest.log`, with the same
  `resources\photo-quest.db` default (or `settings.libraryPath`).
- No Chromium bundle: the WebView2 runtime is used, which ships with Windows 10/11.
  The installer adds the Node runtime, server bundle, web dist, sharp and
  ffmpeg/ffprobe binaries as resources.

## Prerequisites

- Rust stable (`rustup`) with the MSVC toolchain
- Node 22+ / pnpm 11+
- Blood 0.0.24+ with Clang 16+ and lld (builds `photo-quest-hash.exe` bundled in `resources/bin/`)
- For the installer: Tauri CLI downloads NSIS on first build

## Scripts

```sh
pnpm --filter @photo-quest/tauri dev     # tauri dev: workspace server + Vite + window
pnpm build && pnpm --filter @photo-quest/tauri build   # resources + NSIS installer
```

From the repo root: `pnpm dev:desktop` and `pnpm desktop:build`.

Output installer: `packages/tauri/src-tauri/target/release/bundle/nsis/*.exe`.

The release workflow (`.github/workflows/build.yml`) builds the installer on `v*`
tags and uploads it to GitHub Releases.

There is no in-app auto-update: the app does not use `tauri-plugin-updater`,
does not publish `latest.json`, and needs no signing keys. **Check for Updates**
opens the GitHub releases page so the user downloads and runs the installer.

## Migrating from the Electron tray

Electron builds no longer receive automatic updates (`latest.yml` is not published
any more), and the Tauri NSIS package installs alongside the old Electron app
rather than replacing it. Uninstall the old Electron **Photo Quest** first, then
install the Tauri installer. Re-select the library in **Connections** if the old
database lived inside the Electron install directory.
