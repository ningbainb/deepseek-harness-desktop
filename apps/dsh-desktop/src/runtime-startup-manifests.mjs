import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { dirname, join, sep } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { MAX_SOURCE_BYTES, sourceDigest, startupModuleTree, unpackedDigest } from './runtime-startup-sources.mjs'

export const MANIFEST_ARCHIVE = 'desktop-manifests-v1.gz'
export const MAX_MANIFEST_ARCHIVE_BYTES = 1536 * 1024
export const MAX_MANIFEST_BYTES = 4 * 1024 * 1024
export const MAX_MANIFEST_COUNT = 2048

export function isStartupManifest(path) {
  return /^(?:@[a-z0-9][a-z0-9_.-]*[\\/])?[a-z0-9][a-z0-9_.-]*[\\/]package\.json$/i.test(path)
}

function inspect(path) {
  try {
    const stat = fs.lstatSync(path, { throwIfNoEntry: false })
    if (stat?.isFile() && stat.size <= MAX_SOURCE_BYTES) return stat
  } catch { /* The original read owns error reporting. */ }
}

function unchanged(a, b) {
  return a && b && a.dev === b.dev && a.ino === b.ino && a.size === b.size
    && a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs
}

// The archive carries timestamps and byte strings, never paths. Only the
// independent ASAR table can associate a bundled file with a SHA-256 digest.
function openArchive(root) {
  try {
    const archive = join(root, 'runtime-support', MANIFEST_ARCHIVE)
    const stat = fs.lstatSync(archive, { throwIfNoEntry: false })
    if (!stat?.isFile() || stat.size > MAX_MANIFEST_ARCHIVE_BYTES) return
    const modulesRoot = join(root, 'node_modules')
    if (fs.realpathSync.native(modulesRoot) !== modulesRoot) return
    const data = gunzipSync(fs.readFileSync(archive), { maxOutputLength: MAX_MANIFEST_BYTES })
    const contents = new Map()
    let count = 0
    for (let offset = 0; offset < data.length;) {
      const length = data.readUInt32LE(offset)
      const mtime = data.readDoubleLE(offset + 4)
      offset += 12
      if (!length || length > MAX_SOURCE_BYTES || offset + length > data.length
        || !Number.isFinite(mtime) || ++count > MAX_MANIFEST_COUNT) return
      const bytes = data.subarray(offset, offset + length)
      contents.set(sourceDigest(bytes) + ':' + mtime, bytes)
      offset += length
    }
    const modules = startupModuleTree(root)
    if (modules?.files) return { modules, contents }
  } catch { /* Missing or invalid optimizations never block the normal SDK read. */ }
}

function archivedText(archive, path, relative, stat) {
  let file = archive.modules
  for (const segment of relative.split(/[\\/]/)) {
    file = file.files?.[segment]
    if (!file || file.link) return
  }
  const digest = unpackedDigest(file)
  if (!digest || file.size !== stat.size) return
  const bytes = archive.contents.get(digest + ':' + stat.mtimeMs)
  if (bytes?.length !== stat.size) return
  try {
    // A package or scope can be replaced by a junction to a user override.
    // Check its directory entries without opening every cold manifest again.
    const parent = dirname(path)
    if (!fs.lstatSync(parent).isDirectory()) return
    if (relative.startsWith('@') && !fs.lstatSync(dirname(parent)).isDirectory()) return
    return bytes.toString('utf8')
  } catch { /* Fall through to Node for the original read or error. */ }
}

// Boot and HMR snapshot the same bundled packages several times. Share only
// immutable strings, never parsed objects, profile files or negative results.
export function installStartupManifests(appRoot) {
  const prefix = join(appRoot, 'node_modules') + sep
  const cache = new Map()
  const original = fs.readFileSync
  let archive = openArchive(appRoot)
  let active = true
  let hits = 0
  let bytes = 0
  function read(path, encoding) {
    if (!active || arguments.length !== 2 || encoding !== 'utf8' || typeof path !== 'string'
      || !path.startsWith(prefix) || !isStartupManifest(path.slice(prefix.length))) {
      return Reflect.apply(original, this, arguments)
    }
    const before = inspect(path)
    const entry = cache.get(path)
    if (entry && unchanged(before, entry.stat)) {
      hits++
      return entry.text
    }
    if (entry) {
      bytes -= entry.stat.size
      cache.delete(path)
    }
    const room = before && cache.size < MAX_MANIFEST_COUNT && bytes + before.size <= MAX_MANIFEST_BYTES
    if (!entry && archive && room) {
      const text = archivedText(archive, path, path.slice(prefix.length), before)
      if (text !== undefined) {
        restore.archived++
        cache.set(path, { text, stat: before })
        bytes += before.size
        return text
      }
    }
    const text = Reflect.apply(original, this, arguments)
    if (room && unchanged(before, inspect(path))) {
      cache.set(path, { text, stat: before })
      bytes += before.size
    }
    return text
  }
  function restore() {
    active = false
    archive = undefined
    cache.clear()
    if (fs.readFileSync === read) {
      fs.readFileSync = original
      syncBuiltinESMExports()
    }
    return hits
  }
  restore.archived = 0
  fs.readFileSync = read
  syncBuiltinESMExports()
  return restore
}
