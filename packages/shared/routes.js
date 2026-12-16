/**
 * @file Canonical route definitions for both the React client and the HTTP API.
 *
 * Having a single source of truth for every route path eliminates a whole
 * class of 404-style bugs caused by a typo in one place but not another.
 * Both the front-end (React Router) and the back-end (custom Node router)
 * import from this file.
 */

// ---------------------------------------------------------------------------
// Client-side routes (React Router)
// ---------------------------------------------------------------------------

/**
 * Route paths used by React Router in the web package.
 *
 * `root` is the top-level layout route.  Visiting "/" automatically redirects
 * to `dashboard` via a `<Navigate>` component.
 *
 * @readonly
 * @type {{ root: string, login: string, dashboard: string }}
 */
export const clientRoutes = {
  /** The root layout route that wraps all other pages. */
  root: '/',

  /** Authentication page (reserved for future use). */
  login: '/login',

  /** Main media library dashboard -- the default landing page. */
  dashboard: '/dashboard',

  /** Chronological, day-grouped view of the whole library. */
  timeline: '/timeline',

  /** Liked media section -- shows items with likes > 0. */
  liked: '/liked',

  /** Folder view -- shows media filtered by folder ID. */
  folder: '/folder/:id',

  /** Single media item view. */
  media: '/media/:id',

  /** All tags overview page. */
  tags: '/tags',

  /** Media filtered by a single tag. */
  tag: '/tags/:tag',

  /** Transcode queue management page. */
  transcodes: '/transcodes',

  /** Duplicate media section -- groups items sharing the same content hash. */
  duplicates: '/duplicates',

  /** Failed media section -- items whose file is missing/unreadable or whose
   *  processing failed, grouped by content hash. */
  failed: '/failed',

  /** Connections section -- known servers and their storage usage. */
  connections: '/connections',
};

// ---------------------------------------------------------------------------
// Server-side API routes
// ---------------------------------------------------------------------------

/**
 * HTTP API endpoint paths consumed by both the server router and (eventually)
 * the web client's fetch calls.
 *
 * Paths that contain `:id` are parameterised -- the server's `matchRoute`
 * helper extracts the value at runtime.
 *
 * @readonly
 * @type {{
 *   media: string,
 *   mediaById: string,
 *   mediaScan: string,
 *   stream: string,
 *   jobs: string,
 *   jobEvents: string
 * }}
 */
export const apiRoutes = {
  /** GET  -- list all media items. */
  media: '/media',

  /** GET / DELETE -- fetch or remove a single media item by its numeric ID. */
  mediaById: '/media/:id',

  /** PATCH -- increment the like count for a media item. */
  mediaLike: '/media/:id/like',

  /** DELETE -- reset the like count for a media item to zero. */
  mediaLikesReset: '/media/:id/likes',

  /** PATCH -- update the tags array for a media item. */
  mediaTags: '/media/:id/tags',

  /** PATCH -- set or clear the animated doodle effect for a media item. */
  mediaEffect: '/media/:id/effect',

  /** PATCH -- set a custom thumbnail frame for a video. */
  mediaThumbnail: '/media/:id/thumbnail',

  /** GET  -- list the visible copies sharing this media item's content hash. */
  mediaDuplicates: '/media/:id/duplicates',

  /** POST -- open the media file in the OS default player (server machine). */
  mediaOpen: '/media/:id/open',

  /** POST -- trigger a directory scan.  Body: { path: "/absolute/dir" }. */
  mediaScan: '/media/scan',

  /** POST -- open the OS folder picker on the server and return the chosen path. */
  openFolder: '/open-folder',

  /** POST -- add media items from client-side folder scan. */
  mediaAdd: '/media/add',

  /** POST -- find folder by name in server's configured media paths. */
  mediaFindFolder: '/media/find-folder',

  /** GET  -- list all folders with IDs. */
  folders: '/folders',

  /** PATCH / DELETE -- update or remove a single folder by its numeric ID. */
  folderById: '/folders/:id',

  /** DELETE -- remove a folder from library (hides records, preserves likes). */
  mediaFolder: '/media/folder/:id',

  /** GET  -- stream the video file for a given media ID (supports HTTP range
   *  requests for seeking). */
  stream: '/stream/:id',

  /** GET  -- serve an image file for a given media ID. */
  image: '/image/:id',

  /** GET  -- list all tags with usage counts. */
  tags: '/tags',

  /** GET  -- list all jobs (probe + transcode). */
  jobs: '/jobs',

  /** POST -- pause the whole transcode pipeline. */
  jobsPause: '/jobs/pause',

  /** POST -- resume the whole transcode pipeline. */
  jobsResume: '/jobs/resume',

  /** POST -- cancel a single job by its numeric ID. */
  jobCancel: '/jobs/:id/cancel',

  /** POST -- re-queue a cancelled or failed job by its numeric ID. */
  jobRetry: '/jobs/:id/retry',

  /** GET  -- Server-Sent Events (SSE) endpoint.  The server pushes real-time
   *  job progress updates to connected clients over this long-lived
   *  connection. */
  jobEvents: '/jobs/events',

  /** GET  -- Server network info for connecting from other devices. */
  network: '/network',

  /** POST -- Open a native file picker and return a selected .db path. */
  libraryPick: '/library/pick',

  /** POST -- Connect to an existing library file. Body: { path }. Triggers app relaunch. */
  libraryConnect: '/library/connect',

  /** GET  -- Current library status (connected DB path, name, item counts). */
  libraryStatus: '/library',

  /** GET  -- Disk usage stats for the library (database, thumbnails,
   *  transcoded outputs, originals) plus free space per involved volume. */
  storage: '/storage',

  /** GET  -- Download a consistent snapshot of the library database. */
  storageBackup: '/storage/backup',

  /** GET  -- Download a manifest of every media item. `?format=csv` (default)
   *  or `?format=json`. */
  storageManifest: '/storage/manifest',

  /** POST -- Upload a media file from a mobile client. Raw body with
   *  `?fileName=...`, or JSON `{ fileName, data: base64 }`. */
  mediaUpload: '/media/upload',

  /** GET  -- list groups of duplicate media sharing the same content hash. */
  duplicates: '/duplicates',

  /** POST -- merge a duplicate group into one record. Body: { hash }. */
  duplicatesMerge: '/duplicates/merge',

  /** POST -- delete every record in a duplicate group. Body: { hash }. */
  duplicatesDelete: '/duplicates/delete',

  /** GET  -- list media whose file is missing/unreadable or whose processing
   *  failed, grouped by content hash. */
  failed: '/failed',

  /** POST -- try to repair failed media. Body: { ids } or { all: true }. */
  failedRepair: '/failed/repair',
};
