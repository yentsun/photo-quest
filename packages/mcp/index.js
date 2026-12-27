#!/usr/bin/env node
/**
 * @file Entry point for the Photo Quest MCP server (stdio transport).
 *
 * Point an MCP client at this file and set `PHOTO_QUEST_URL` when Photo Quest
 * is not running on the default local port. The protocol runs in the Blood
 * server (`blood/bin/photo-quest-mcp`), built by `blood/build.mjs`.
 */

import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = path.dirname(fileURLToPath(import.meta.url));
const build = spawnSync(process.execPath, [path.join(dir, 'blood', 'build.mjs')], { stdio: 'inherit' });
if (build.status !== 0) process.exit(build.status ?? 1);

const binName = process.platform === 'win32' ? 'photo-quest-mcp.exe' : 'photo-quest-mcp';
const result = spawnSync(path.join(dir, 'blood', 'bin', binName), [], { stdio: 'inherit' });
process.exit(result.status ?? 1);
