# AGENTS.md

This file provides guidance to coding agents when working with code in this repository.

## Rules for Agents

- **Never use `cd`** in shell commands. Run everything from the working directory.
- **Never use absolute paths** in shell commands.
- Use `npx kill-port <port>` to free occupied ports (not netstat/lsof).
- When killing ports before launch: kill the ports defined in `packages/shared/config.js` (`serverPort` and `webappPort`).
- Tests use `test()` / `t.test()` / `t.assert` pattern (node:test). No `describe`/`it`, no standalone `assert` module.
- Kojo requires **v9+** (`functionsDir` was added in v9, v8 only has `serviceDir`).
- Reference `F:\Projects\SimpleCrew\mono\packages\backend\` for correct kojo setup patterns.
- **Use modular components** — Never use raw HTML elements (`<button>`, `<input>`, etc.) in page components. Always use the reusable UI components from `components/ui/` (Button, IconButton, Modal, etc.).

## Commands

- `pnpm install` — Install all workspace dependencies
- `pnpm dev` — Run all packages (web + server + worker) in parallel
- `pnpm dev:web` — Build the web app and serve `dist` statically with **no API proxy** (port from `config.webappPort`); the app must connect to the server via the Connect screen
- `pnpm --filter @photo-quest/web dev` — Vite dev server (HMR, proxies the API — the app is same-origin)
- `pnpm dev:server` — Node HTTP server (port from `config.serverPort`)
- `pnpm dev:worker` — Worker process
- `pnpm build` — Production build of web package
- `pnpm --filter @photo-quest/server test` — Run server tests
- `pnpm --filter @photo-quest/mcp test` — Run MCP server tests
- `pnpm mcp` — Start the MCP server (stdio)
- `pnpm dev:desktop` — Tauri desktop app in dev (workspace server + Vite + WebView2 window)
- `pnpm desktop:build` — Build web and the Tauri NSIS installer

## Architecture

Plex-like media library app. pnpm workspace monorepo.

### packages/shared
Shared constants, SQLite schema definitions, and route maps. The canonical definitions live in `blood/shared.blood`; `blood/build.mjs` generates `generated/data.js`, which the JavaScript packages import via the existing wrappers until they are rewritten in Blood. No runtime dependencies.

### packages/web
React 18 PWA built with Vite + Tailwind CSS. Uses React Router v6 for client routing. State management via React Context + `useReducer` in `globalContext.js`. Vite proxies `/media`, `/stream`, `/jobs`, `/scans` requests to the API server.

### packages/server
Uses [kojo v9](https://github.com/yentsun/kojo) (event-driven microservice framework) with Node.js `http` module. Database via Node.js built-in `node:sqlite` (DatabaseSync) with WAL mode for concurrent access.

Kojo structure:
- `ops/` — Flat business logic functions loaded via `functionsDir: 'ops'`. Accessed as `kojo.ops.functionName()`. Use `function()` syntax (not arrow) to receive `[kojo, logger]` via `this`.
- `endpoints/` — Subscribers loaded via `subsDir: 'endpoints'`. Each file is named `XX_method_path.js` (e.g. `10_get_media.js`). Endpoints register routes via `kojo.ops.addHttpRoute(config, handler)`.
- `ops/requestMiddleware.js` — HTTP server creation, CORS, URLPattern-based route dispatch, request logging.
- `ops/addHttpRoute.js` — Route registration op that compiles URLPattern and pushes to routes table.
- `src/db.js` — SQLite database init (node:sqlite DatabaseSync, WAL mode)
- `src/sse.js` — SSE client management and broadcast
- `blood/` — Blood file-hashing helper built by the server scripts into `blood/bin/`; `src/fileHash.js` runs it as a persistent worker for scan, backfill and duplicate verification
- `boot.js` — Entry point. Initialises kojo, db, loads ops/endpoints, starts HTTP server.

### packages/tauri
Windows desktop shell (Rust/Tauri + WebView2): tray icon, server supervisor, and a native app window loading the locally served web client. `build.mjs` bundles the server, web dist, Node runtime, sharp and ffmpeg/ffprobe into `resources/` for the installer; in dev it spawns the workspace server and Vite.

### packages/worker
Independent Node.js process that polls the SQLite job queue. Uses Node.js built-in `node:sqlite` for database access. Pipeline: `ffprobe` (probe metadata) → `ffmpeg` (transcode to MP4 H.264/AAC). Communicates with server via shared SQLite database file (`packages/server/photo-quest.db`) with WAL mode for concurrent access.

### packages/capacitor
Capacitor mobile shell with Blood release/share helpers under `blood/` (Android version codes, release output paths, manifest checks, share queue) and the generated Android/iOS projects from `cap add`.

### packages/mcp
Stdio MCP server written in Blood (`blood/`, `pkg/mcp` + `pkg/mcp.stdio`), built into `blood/bin/photo-quest-mcp` by `index.js`/`blood/run.mjs`. Exposes the HTTP API as tools (media search, tags, folders, jobs, duplicate listing and merge, failed media, storage, scan, tag and like actions). Talks to a running server via `PHOTO_QUEST_URL` (default: the configured `serverPort` from `config.json`, 7837 unless changed); never opens the database directly. Tests run with `pnpm --filter @photo-quest/mcp test` (`blood test photo_quest_mcp`).

### API Endpoints
- `GET /media` — List all media
- `GET /media/:id` — Get single media
- `POST /media/scan` — Scan directory (body: `{ "path": "/absolute/dir" }`)
- `DELETE /media/:id` — Remove media
- `GET /stream/:id` — Stream video (HTTP Range supported)
- `GET /jobs` — List all jobs
- `GET /jobs/events` — SSE for real-time job updates
- `GET /failed` — List broken media (missing/unreadable file or failed processing), grouped by hash

## Releasing

- Bump the `version` field in all 7 `package.json` files (root, web, server, shared, mcp, tauri, capacitor) and `packages/tauri/src-tauri/tauri.conf.json` + `Cargo.toml` to the new version.
- Update the changelog in `docs/` with change notes.
- Commit with the version number as the message (e.g. `0.6.0`), push to master.
- Create an annotated tag `v<version>` (e.g. `git tag -a v0.6.0 -m "0.6.0"`), push the tag.
- The GitHub Actions `build.yml` workflow triggers on `v*` tags: validates version consistency across all `package.json` files, builds the Tauri desktop installer, and publishes it to GitHub Releases.

## Glossary

- **media** — A media file (video or image) in the library. Has path, title, duration, resolution, codec, status, transcoded_path, size.
- **job** — A processing task tied to a media record (probe or transcode). Has type, status, progress, error. Belongs to media via `media_id` (cascade delete).


