# AGENTS.md

This file provides guidance to coding agents when working with code in this repository.

## Rules for Agents

- **Never use `cd`** in shell commands. Run everything from the working directory.
- **Never use absolute paths** in shell commands.
- Blood tests use `test "..." { assert ... }` blocks under `*_tests.blood` or inline in a module.
- Blood compiler is 0.0.24 (`blood` on PATH, or set `BLOOD_BIN`).

## Commands

Use the Blood workspace CLI in `tools/blood` (build once with
`blood build photo_quest_cli.main -o photo-quest-cli`):

- `./photo-quest-cli test` — run every package's Blood tests
- `./photo-quest-cli build` — build web `dist/` and desktop resources
- `./photo-quest-cli start` (or `dev:server`) — build and start the server
- `./photo-quest-cli mcp` — build and start the MCP stdio server
- `./photo-quest-cli desktop` — build resources and start the desktop app
- `./photo-quest-cli desktop:build` — build web, server and desktop resources
- `(cd packages && blood test photo_quest_<name>)` — run one package's tests
  (`shared`, `worker`, `server`, `mcp`, `web`, `desktop`, `capacitor`)
- `pnpm --filter @photo-quest/web build` — build the React web client
  (`packages/web/dist`)
- `(cd packages/<pkg>/blood && blood pkg fetch)` — fetch that package's Blood deps

## Architecture

Plex-like media library app. Blood workspace monorepo (`packages/workspace.blood`).

### packages/shared
Shared constants, SQLite schema definitions, route maps and path helpers, all in
`blood/shared.blood` and `blood/paths.blood`. No runtime dependencies.

### packages/web
Blood web client (`pkg/ui` + `pkg/ui.web`). `blood/main.blood` builds
`dist/`: static files from `public/`, `index.html`, `manifest.webmanifest`,
`sw.js` (offline shell cache), a small `host.js` entry, the `pkg/ui.web` JS
host modules and `surface.wasm` compiled from `wasm.blood` (the exported
`open_surface`/`step_surface`/`read_surface_*` ABI). `logic.blood`, `api.blood`,
`config.blood`, `ui.blood` hold the client state, API helpers and shell.

### packages/server
Blood HTTP API server (`blood/server.blood` and ops modules) using the `http`
package, SQLite via `winsqlite3`/`sqlite3` FFI (`sqlite.blood`), SSE job events
and static hosting of `../web/dist`.

### packages/worker
Blood media probing/transcoding worker (`blood/media.blood`), run by the
server's pipeline.

### packages/mcp
Stdio MCP server written in Blood (`pkg/mcp` + `pkg/mcp.stdio`). Exposes the
HTTP API as tools (media search, tags, folders, jobs, duplicate listing and
merge, failed media, storage, scan, tag and like actions). Talks to a running
server via `PHOTO_QUEST_URL` (default: the configured `serverPort`, 7837 unless
changed); never opens the database directly.

### packages/desktop
Native Blood desktop shell: settings/logs in `%APPDATA%\Photo Quest`, server
supervisor with port wait, tray menu definitions and tray icon. It starts the
bundled server and opens the web app in the default browser (`--minimized`
skips the browser). `photo-quest-cli desktop:build` writes
`resources/photo-quest.exe`, the server binary, the built `web/dist`,
`config.json`, `tray-icon.ico`/`tray-icon.png` and `revision.txt`.

### packages/capacitor
Capacitor mobile shell with Blood release/share helpers under `blood/`
(Android version codes, release output paths, manifest checks, share queue)
and the generated Android/iOS projects from `cap add`.

### tools/blood
`photo_quest_cli` workspace command line used by developers and CI.

## Releasing

- Bump the `version` field in every `package.blood` (packages and `tools/blood`).
- Update the changelog in `docs/` with change notes.
- Commit with the version number as the message (e.g. `1.0.0`), push to master.
- Create an annotated tag `v<version>` (e.g. `git tag -a v1.0.0 -m "1.0.0"`), push the tag.
- The GitHub Actions `build.yml` workflow triggers on `v*` tags: validates version
  consistency across all `package.blood` files, builds the desktop resources, and
  publishes `resources/photo-quest.exe` to GitHub Releases.

## Glossary

- **media** — A media file (video or image) in the library. Has path, title, duration, resolution, codec, status, transcoded_path, size.
- **job** — A processing task tied to a media record (probe or transcode). Has type, status, progress, error. Belongs to media via `media_id` (cascade delete).
