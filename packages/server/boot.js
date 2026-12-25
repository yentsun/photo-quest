/**
 * @file Server bootstrap — initialises all services and returns a ready
 * kojo instance.
 *
 * Boot sequence:
 *  1. Create the kojo instance with custom directory names.
 *  2. Initialise the SQLite database (better-sqlite3) and store it in state.
 *  3. Store config values (port, routes table).
 *  4. Call kojo.ready() to auto-discover ops/ and endpoints/.
 *     Endpoints register their routes via the addHttpRoute op.
 *  5. Start the HTTP server via kojo.ops.http().
 *  6. Return the kojo instance for external use.
 */

import 'urlpattern-polyfill';
import Kojo from 'kojo';
import config from '@photo-quest/shared/config.js';
import { initDb } from './src/db.js';
import { resumeIncompleteScans } from './ops/scanMedia.js';
import { resumePendingTranscodes } from './ops/transcodeNow.js';

import { fileURLToPath } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const LOG_PATH = path.join(__dirname, 'photo-quest.log');

/* Tee stdout/stderr to both the original stream and a log file. */
const logStream = fs.createWriteStream(LOG_PATH, { flags: 'a' });
for (const streamName of ['stdout', 'stderr']) {
  const original = process[streamName].write.bind(process[streamName]);
  process[streamName].write = (chunk, ...args) => {
    const str = typeof chunk === 'string' ? chunk : chunk.toString();
    if (str.trim()) {
      const ts = new Date().toISOString().slice(11, 23);
      const line = `${ts} ${str}`;
      logStream.write(line);
      return original(line, ...args);
    }
    return original(chunk, ...args);
  };
}

export default async function boot() {

  const PORT = config.serverPort;

  /* Media paths -- directories the server can scan for media files.
   * Set via MEDIA_PATHS env var as semicolon-separated paths.
   * Example: MEDIA_PATHS=/home/user/Pictures;/home/user/Videos */
  const MEDIA_PATHS = process.env.MEDIA_PATHS
    ? process.env.MEDIA_PATHS.split(';').map(p => p.trim()).filter(Boolean)
    : [];

  /* Kojo -- event-driven microservice framework.
   * `functionsDir: 'ops'`  → business logic lives in ops/
   * `subsDir: 'endpoints'` → route handlers live in endpoints/ */
  const kojo = new Kojo({
    name: 'photo-quest',
    functionsDir: 'ops',
    subsDir: 'endpoints',
    logLevel: 'debug',
  });

  /* HTTP route table -- endpoints push into this via addHttpRoute op. */
  kojo.set('routes', []);

  /* Config values that ops and endpoints need. */
  kojo.set('port', PORT);
  kojo.set('mediaPaths', MEDIA_PATHS);
  kojo.set('settingsPath', process.env.SETTINGS_PATH || null);

  if (MEDIA_PATHS.length > 0) {
    console.debug(`[boot] Media paths configured: ${MEDIA_PATHS.join(', ')}`);
  }

  /* SQLite database (better-sqlite3, native binding with WAL mode).
   * Stored in kojo state so all ops can access it via kojo.get('db'). */
  console.debug('[boot] Initialising database...');
  const db = initDb();
  kojo.set('db', db);

  /* Auto-discover ops/ and endpoints/. During this phase every
   * endpoint file calls kojo.ops.addHttpRoute() to register its route. */
  console.debug('[boot] Loading ops and endpoints...');
  await kojo.ready();

  /* Unpack ops for direct access. */
  const { requestMiddleware } = kojo.ops;

  /* All routes are now registered -- start the HTTP server. */
  const routes = kojo.get('routes') || [];
  console.debug(`[boot] ${routes.length} routes registered`);
  requestMiddleware();

  /* Resume any imports that were interrupted by a previous crash/restart. */
  resumeIncompleteScans(kojo, console);

  /* Re-queue any transcodes left pending/running from a previous session. */
  resumePendingTranscodes(kojo, console);

  return kojo;
}

/* Self-invoke when run directly (e.g. `node boot.js`). */
boot();
