# Photo Quest

A self-hosted media library PWA for browsing, organizing, and enjoying your photos and videos across all your devices.

## Features

- **Cross-device access** - View your media library from any device on your network, via the QR code in the sidebar or the Capacitor mobile app
- **Timeline** - Browse everything grouped by day, filter by a date range, and load more automatically as you scroll
- **Native folder picker** - Add folders using your browser's file picker, with recursive indexing of multiple folders
- **Tags** - Tag media and browse everything by tag
- **Like system** - Like your favorite media, unlimited likes per item, and reset likes from the Info panel
- **Duplicate detection** - Group byte-identical copies by full-content hash, then merge them into one record (keeping likes and tags) or delete the extras
- **Failed media** - Find files that are missing or failed processing, and fix or merge them
- **Animated doodle effects** - Draw an accent circle on a photo and play rays, arrows, or hearts over it
- **Magnifier** - Zoom 3x into a photo or video and drag to pan
- **Playback speed** - Cycle videos through 1x, 0.5x, and 0.25x
- **Slideshow mode** - Full-screen slideshows with random or sequential order
- **Transcoding** - On-demand transcoding to MP4 with a pause/resume queue
- **Storage & backups** - Disk usage stats, one-click database backup, and CSV/JSON library manifests
- **Connections** - Discover and switch between known servers, each with its own storage summary
- **Offline support** - PWA caches viewed media for offline access
- **Responsive UI** - Works on desktop and mobile

## Requirements

- Blood 0.0.24+ with Clang 16+ and lld
- Chrome or Edge browser

## Installation

```bash
git clone https://github.com/yentsun/photo-quest.git
cd photo-quest
(cd packages/shared && blood pkg fetch)
pnpm install
pnpm --filter @photo-quest/web build
```

## Running

```bash
# Build the workspace CLI once from tools/blood (or use `blood run photo_quest_cli.main <cmd>`)
blood build photo_quest_cli.main -o photo-quest-cli
./photo-quest-cli build   # build the web client (required once, and after updates)
./photo-quest-cli start   # serve the built app + API on a single port
```

The server serves the built client and API on **http://localhost:7837**. The
local network URL is shown in the app header.

## Usage

1. Click **Add Folder** → **Browse for folder…** to pick a folder with photos/videos (a native folder dialog opens on the server)
2. Wait for the import to finish (progress bar shown at the top)
3. Browse your media in the Folders view or the day-grouped Timeline
4. Click a thumbnail to view it, or click **Shuffle** to start a slideshow
5. Like your favorites — they appear in the **Liked** section
6. Open a photo and use **Effect** to draw a doodle overlay (rays, arrows, or hearts)
7. Open **Duplicates** to merge or delete byte-identical copies, or **Failed** to repair broken records

### Keyboard shortcuts

| Key | Action |
|-----|--------|
| Left/Right | Previous/next media |
| Up/Down | Previous/next media in current folder |
| Space | Play/pause video |
| Enter | Like |
| T | Add a tag |
| M | Merge duplicate copies (when present) |
| F | Toggle fullscreen |
| I | Show media info |
| Delete | Delete media |
| Escape | Exit fullscreen or magnifier, cancel an effect edit |

### Accessing from other devices

The network URL is shown in the header (e.g., `http://192.168.0.105:7837`). Open it on any device on your local network.

PWA install is supported only from `http://localhost` (desktop), since the project does not run or front TLS. On phones, install the Capacitor wrapper (`packages/capacitor`); see its README for build and sideload steps.

### Refreshing the library

Click **Refresh** on the dashboard to rescan all folders for new files.

## MCP server

`packages/mcp` exposes the library as Model Context Protocol tools so an AI
assistant can browse, search, and organise it. The server proxies the running
Photo Quest HTTP API, so it needs no direct database access and works against
any instance on your network.

Start Photo Quest, then register the compiled Blood MCP server as a local stdio
server in your MCP client. Build it once:

```bash
(cd packages/mcp/blood && blood build photo_quest_mcp.main -o photo-quest-mcp)
```

The configuration shape depends on the client; the values it needs are:

```text
server:       photo-quest
transport:    stdio
command:      <photo-quest>/packages/mcp/blood/photo-quest-mcp
environment:  PHOTO_QUEST_URL=<photo-quest-url>   # optional
```

`PHOTO_QUEST_URL` defaults to the `serverPort` from `config.json` (`http://localhost:7837` unless changed).

The protocol runs in the Blood server compiled from `packages/mcp/blood/`.

| Tool | Purpose |
|------|---------|
| `get_library` | Show the open database and its item count |
| `list_media` | Search and page through media with the same filters as the app |
| `get_media` | Fetch one media item by id |
| `list_tags` | List tags with usage counts |
| `list_folders` | List folders with media counts and parents |
| `list_jobs` | Show transcode queue progress and errors |
| `list_duplicates` | List groups sharing a stored content hash |
| `merge_duplicates` | Merge a duplicate group, deleting the extra copies from disk |
| `list_failed` | List missing/unreadable or failed media |
| `get_storage` | Report disk usage and free space |
| `scan_folder` | Index a folder on the server machine |
| `update_media_tags` | Replace a media item's tags |
| `like_media` | Add likes to a media item |

## Desktop app (Windows)

The desktop app is a native Blood shell (`packages/desktop/blood`, `./photo-quest-cli desktop:build`)
that bundles `photo-quest-server`, the built web client (`web/dist`), `config.json` and the tray
icon beside `photo-quest.exe`. On start it launches the bundled `photo-quest-server` (if no server
is already answering) and opens the app in the default browser; `--minimized` skips opening the
browser (used for autostart). Settings/logs live in `%APPDATA%\Photo Quest`.

## Updating

```bash
git pull
(cd tools/blood && blood run photo_quest_cli.main build)
```

Then restart with `./photo-quest-cli start`. Your database and media library are preserved.

## Development

```bash
# Run every package's Blood tests
blood build photo_quest_cli.main -o photo-quest-cli
./photo-quest-cli test

# Or run one package
(cd packages && blood test photo_quest_server)
```

### Project structure

```
packages/
  shared/    - Shared constants, schema, routes (Blood)
  server/    - HTTP API server (Blood + winsqlite3/sqlite3)
  worker/    - Media probe/transcode worker (Blood)
  web/       - Blood web client (pkg/ui.web wasm + browser host)
  mcp/       - Model Context Protocol server (stdio, proxies the HTTP API)
  desktop/   - Native Blood desktop app: tray + window + server supervisor
  capacitor/ - Mobile wrapper (Android/iOS) with Blood release/share logic
tools/
  blood/     - Workspace command line (test/build/start/mcp/desktop)
```

## Supported formats

**Images:** .jpg, .jpeg, .png, .gif, .webp, .bmp, .heic, .jfif

**Videos:** .mp4, .mkv, .avi, .mov, .wmv, .flv, .webm, .m4v, .mpg, .mpeg, .3gp, .ts

## Troubleshooting

### Can't reach the app from another device

- **VPN active** — If WireGuard or any other VPN is running on the connecting device, it may route traffic away from the local network. Disconnect the VPN and try again.
- **Wrong URL** — Use the network URL shown in the app header (e.g. `http://192.168.1.x:7837`), not `localhost`.
- **Windows Firewall** — Windows may block inbound connections on first run. Add exceptions with (run as Administrator):
  ```
  netsh advfirewall firewall add rule name="Photo Quest Server" dir=in action=allow protocol=TCP localport=7837
  netsh advfirewall firewall add rule name="Photo Quest Web (dev)" dir=in action=allow protocol=TCP localport=7838
  ```
  (`7837` is the server and web client; `7838` is the optional static dev host.)

## License

MIT



