/**
 * Pre-build script: prepare everything the Tauri desktop app bundles as
 * resources.
 *
 * Output (packages/tauri/resources/):
 *   server/       — bundled server (multi-entry ESM + code splitting)
 *   web/dist/     — built web client
 *   bin/          — node.exe, ffmpeg.exe, ffprobe.exe, photo-quest-hash.exe
 *   node_modules/ — native packages (sharp)
 *   config.json   — optional workspace config (defaults used when absent)
 *   revision.txt  — short git revision
 */

import * as esbuild from 'esbuild'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import { execSync, execFileSync } from 'node:child_process'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(__dirname, '..', '..')
const serverDir = path.resolve(repoRoot, 'packages', 'server')
const webDistDir = path.resolve(repoRoot, 'packages', 'web', 'dist')
const resourcesDir = path.join(__dirname, 'resources')
const serverOutDir = path.join(resourcesDir, 'server')
const binDir = path.join(resourcesDir, 'bin')
const nodeModulesDir = path.join(resourcesDir, 'node_modules')

// --- embed git revision -----------------------------------------------

const revision = execSync('git rev-parse --short HEAD', { cwd: repoRoot }).toString().trim()
console.log(`[build] Revision: ${revision}`)

// --- resources directory ----------------------------------------------

fs.rmSync(resourcesDir, { recursive: true, force: true })
fs.mkdirSync(binDir, { recursive: true })
fs.mkdirSync(nodeModulesDir, { recursive: true })
fs.writeFileSync(path.join(resourcesDir, 'revision.txt'), revision)

if (fs.existsSync(path.join(repoRoot, 'config.json'))) {
  fs.copyFileSync(path.join(repoRoot, 'config.json'), path.join(resourcesDir, 'config.json'))
}

if (!fs.existsSync(path.join(webDistDir, 'index.html'))) {
  console.error('[build] packages/web/dist is missing — run `pnpm build` first.')
  process.exit(1)
}
copyDir(webDistDir, path.join(resourcesDir, 'web', 'dist'))

// createRequire follows pnpm junctions to resolve workspace package deps
const requireFromServer = createRequire(path.join(serverDir, 'package.json'))

// sharp + its @img peer packages (sharp-win32-x64, colour)
const sharpPkgJson = requireFromServer.resolve('sharp/package.json')
const sharpDir = path.dirname(sharpPkgJson)
copyPackageWithDeps('sharp', sharpDir)

// ffmpeg binary (ffmpeg-static exports the binary path directly)
const ffmpegBin = requireFromServer('ffmpeg-static')
const ffmpegExt = path.extname(ffmpegBin)
fs.copyFileSync(ffmpegBin, path.join(binDir, 'ffmpeg' + ffmpegExt))

// ffprobe binary (@ffprobe-installer/ffprobe exports { path, version, url })
const ffprobeInstaller = requireFromServer('@ffprobe-installer/ffprobe')
const ffprobeExt = path.extname(ffprobeInstaller.path)
fs.copyFileSync(ffprobeInstaller.path, path.join(binDir, 'ffprobe' + ffprobeExt))

// Blood file-hashing helper (packages/server/blood)
execFileSync(process.execPath, [path.join(serverDir, 'blood', 'build.mjs')], {
  cwd: repoRoot,
  stdio: 'inherit',
})
const hashBinName = process.platform === 'win32' ? 'photo-quest-hash.exe' : 'photo-quest-hash'
fs.copyFileSync(path.join(serverDir, 'blood', 'bin', hashBinName), path.join(binDir, hashBinName))

// The server runs on a bundled Node runtime instead of Electron's built-in one.
fs.copyFileSync(process.execPath, path.join(binDir, 'node.exe'))

console.log('[build] Vendor binaries and native packages copied.')

// --- esbuild plugins --------------------------------------------------

// Replace @ffprobe-installer/ffprobe with a shim that reads FFPROBE_BIN env var.
// The real package uses require.resolve() to find a platform binary at build-time
// which would embed the dev-machine path. The env var is set by the desktop app.
const ffprobePlugin = {
  name: 'ffprobe-virtual',
  setup(build) {
    build.onResolve({ filter: /^@ffprobe-installer\/ffprobe$/ }, () => ({
      path: 'ffprobe-virtual',
      namespace: 'ffprobe-virtual',
    }))
    build.onLoad({ filter: /.*/, namespace: 'ffprobe-virtual' }, () => ({
      contents: `module.exports = {
        path: process.env.FFPROBE_BIN || 'ffprobe',
        version: '7.0',
        url: 'https://ffbinaries.com/downloads',
      }`,
      loader: 'js',
    }))
  },
}

// --- server bundle ----------------------------------------------------

// All JS files in the server package are listed as entry points so that:
//   - kojo's dynamic import() discovery still finds named files on disk
//   - code splitting shares db/sse singletons via named file imports
//   - scanWorker.js exists as a separate file (loaded via new Worker())
function listJs(dir) {
  return fs.readdirSync(dir)
    .filter(f => f.endsWith('.js'))
    .map(f => path.join(dir, f))
}

const serverEntries = [
  path.join(serverDir, 'boot.js'),
  ...listJs(path.join(serverDir, 'ops')),
  ...listJs(path.join(serverDir, 'endpoints')),
  ...listJs(path.join(serverDir, 'src')),
]

console.log(`[build] Bundling server (${serverEntries.length} entry points)...`)
fs.mkdirSync(serverOutDir, { recursive: true })
fs.copyFileSync(path.join(serverDir, 'package.json'), path.join(serverOutDir, 'package.json'))

await esbuild.build({
  entryPoints: serverEntries,
  bundle: true,
  splitting: true,
  format: 'esm',
  platform: 'node',
  target: ['node22'],
  outdir: serverOutDir,
  outbase: serverDir,
  external: ['node:*', 'sharp'],
  plugins: [ffprobePlugin],
  banner: {
    js: `import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);`,
  },
  logLevel: 'info',
})

console.log('[build] Done.')

// --- helpers ----------------------------------------------------------

function resolvePackageDir(req, name) {
  // Some packages (e.g. @img/sharp-win32-x64) have exports that don't expose ./package.json,
  // so req.resolve('pkg/package.json') throws ERR_PACKAGE_PATH_NOT_EXPORTED.
  // Fall back to walking node_modules lookup paths manually.
  try { return path.dirname(req.resolve(`${name}/package.json`)) } catch {}
  for (const dir of (req.resolve.paths(name) || [])) {
    const candidate = path.join(dir, ...name.split('/'), 'package.json')
    if (fs.existsSync(candidate)) return path.dirname(candidate)
  }
  return null
}

function copyPackageWithDeps(name, pkgDir, seen = new Set()) {
  const key = path.resolve(pkgDir)
  if (seen.has(key)) return
  seen.add(key)

  const parts = name.split('/')
  const destDir = path.join(nodeModulesDir, ...parts)
  copyDir(pkgDir, destDir)

  let pkg
  try { pkg = JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf8')) } catch { return }
  const deps = Object.keys({ ...pkg.dependencies, ...pkg.optionalDependencies })
  const req = createRequire(path.join(pkgDir, 'package.json'))
  for (const dep of deps) {
    const depDir = resolvePackageDir(req, dep)
    if (depDir) copyPackageWithDeps(dep, depDir, seen)
  }
}

function copyDir(src, dest) {
  fs.mkdirSync(dest, { recursive: true })
  for (const name of fs.readdirSync(src)) {
    const srcPath = path.join(src, name)
    const destPath = path.join(dest, name)
    // statSync (not lstatSync) follows Windows junctions so pnpm's @img/* entries
    // are seen as directories rather than skipped as symlinks.
    let stat
    try { stat = fs.statSync(srcPath) } catch { continue }
    if (stat.isDirectory()) {
      copyDir(srcPath, destPath)
    } else if (stat.isFile()) {
      fs.copyFileSync(srcPath, destPath)
    }
  }
}
