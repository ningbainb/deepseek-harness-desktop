import { createHash } from 'node:crypto'
import { createRequire, registerHooks } from 'node:module'
import { join, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { gunzipSync } from 'node:zlib'

// A read-only, optional transport for unmodified, unpacked npm sources. Only
// the independent app.asar integrity table can associate bytes with a URL.
// No profile, user-installed package or native binding is included.
export const STARTUP_ARCHIVE = 'desktop-startup-v1.gz'
export const MAX_SOURCE_BYTES = 64 * 1024
export const MAX_ARCHIVE_BYTES = 6 * 1024 * 1024
export const MAX_RAW_BYTES = 16 * 1024 * 1024
export const MAX_SOURCE_COUNT = 4096

// Only small modules from the Windows startup graph, including nested copies.
// Client bundles, worker programs, user packages and native binaries stay put.
export function wantsSource(path) {
  if (!/\.[cm]?js$/.test(path) || /(?:^|\/)(?:examples?|test|__tests__|fixtures?)\//i.test(path)) return false
  const relative = path.split('node_modules/').at(-1)
  // Zod statically imports its JS locale modules, even for a single UI
  // language. Keep all other language assets and optional client code out.
  if (/^zod\/v4\/locales\/[\w-]+\.js$/.test(relative)) return true
  if (/(?:^|\/)locales?\//i.test(path)) return false
  if (/^@(?:ningbainb|linxin666)\/dsh-[\w-]+\/lib\/index\.js$/.test(relative)) return true
  if (/^(?:diff\/libesm|cross-spawn|picomatch|get-stream\/source|human-signals\/build\/src|cloudflared\/lib|@babel\/helper-validator-identifier\/lib|@deepseek-ai\/dsh-llm\/lib\/types)\//.test(relative)) return true
  return /^@deepseek-ai\/[^/]+\/lib\/(?!client|web|worker|typert\.|preview)[^/]+$/.test(relative) ||
    /^(?:yaml\/dist|zod\/v4|undici\/lib|semver|ws|execa|@mixmark-io\/domino\/lib|@opentelemetry\/[^/]+\/build\/src|@earendil-works\/pi-ai\/dist|http2-wrapper|got\/dist|diff\/lib|negotiator)\//.test(relative)
}

function physicalFs() {
  const require = createRequire(import.meta.url)
  if (process.versions.electron) {
    try { return require('original-fs') } catch { /* Electron running as plain Node */ }
  }
  return require('node:fs')
}

export function readPackagedModuleTree(appRoot) {
  const fs = physicalFs()
  const fd = fs.openSync(join(appRoot, '..', 'app.asar'), 'r')
  try {
    // Electron ASAR starts with two pickles. Read only the JSON header.
    const prefix = Buffer.alloc(16)
    if (fs.readSync(fd, prefix) !== 16 || prefix.readUInt32LE(0) !== 4) return
    const size = prefix.readUInt32LE(12)
    if (!size || size > 32 * 1024 * 1024 || size + 8 > prefix.readUInt32LE(4)) return
    const bytes = Buffer.alloc(size)
    if (fs.readSync(fd, bytes) !== size) return
    return JSON.parse(bytes.toString('utf8')).files?.node_modules
  } finally {
    fs.closeSync(fd)
  }
}

export function sourceDigest(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

export function unpackedDigest(entry) {
  if (entry?.unpacked && !entry.link && entry.integrity?.algorithm === 'SHA256'
    && entry.size > 0 && entry.size <= MAX_SOURCE_BYTES) return entry.integrity.hash
}

function readSources(bytes) {
  // The transport contains only length-prefixed byte strings. It cannot
  // choose module names, paths, resolution order or a loader format.
  // Avoid hundreds of 16 KiB allocations for the multi-megabyte startup graph.
  const data = gunzipSync(bytes, { chunkSize: 256 * 1024, maxOutputLength: MAX_RAW_BYTES })
  const sources = new Map()
  for (let offset = 0; offset < data.length;) {
    const length = data.readUInt32LE(offset)
    offset += 4
    if (!length || length > MAX_SOURCE_BYTES || offset + length > data.length || sources.size >= MAX_SOURCE_COUNT) return
    const source = data.subarray(offset, offset + length)
    const digest = sourceDigest(source)
    if (sources.has(digest)) return
    sources.set(digest, source)
    offset += length
  }
  return sources
}

export function installStartupSources(appRoot, preload) {
  const fs = physicalFs()
  const archive = join(appRoot, 'runtime-support', STARTUP_ARCHIVE)
  const root = join(appRoot, 'node_modules')
  const prefix = pathToFileURL(root + sep).href
  let hits = 0
  let bytes = 0
  try {
    const info = fs.lstatSync(archive, { throwIfNoEntry: false })
    if (!info?.isFile() || info.size > MAX_ARCHIVE_BYTES) return
    const sources = readSources(fs.readFileSync(archive))
    if (!sources?.size) return
    const modules = readPackagedModuleTree(appRoot)
    if (!modules?.files) return
    if (preload) preload.modules = modules
    const hook = registerHooks({
      load(url, context, nextLoad) {
        const { format, conditions, importAttributes } = context
        // Leave ambiguous ESM detection, attributes, reload queries, local
        // overrides and every file outside the unpacked installation to Node.
        if (!url.startsWith(prefix) || !/\.[cm]?js$/.test(url)
          || (format !== 'module' && format !== 'commonjs' && !(format == null && conditions?.includes('require')))
          || (importAttributes && Object.keys(importAttributes).length)) return nextLoad(url, context)
        const path = url.slice(prefix.length)
        if (!/^[@\w.+/-]+$/.test(path) || path.includes('..') || !wantsSource(path)) return nextLoad(url, context)
        let entry = modules
        for (const name of path.split('/')) entry = entry?.files?.[name]
        const source = sources.get(unpackedDigest(entry))
        if (source && source.length === entry.size) {
          let stat
          try { stat = fs.lstatSync(join(root, path), { throwIfNoEntry: false }) }
          catch { /* Delegate the original error to the standard loader. */ }
          if (stat?.isFile() && stat.size === source.length && stat.mtimeMs <= info.mtimeMs) {
            hits++
            bytes += source.length
            return { format, source: source.toString('utf8'), shortCircuit: true }
          }
        }
        return nextLoad(url, context)
      },
    })
    return () => {
      hook.deregister()
      sources.clear()
      return { hits, bytes }
    }
  } catch {
    // A missing, old, truncated or oversized optimization never blocks startup.
    return undefined
  }
}

// Static imports run before the launcher body. Transfer the preload's hook
// once so boot does not decompress the archive or parse ASAR a second time.
let primed

export function primeStartupSources(root) {
  if (primed) return
  primed = { root }
  primed.release = installStartupSources(root, primed)
}

// The manifest pass precedes the boot handoff. Reuse the same verified
// installation table only while the matching preload is still active.
export function startupModuleTree(root) {
  return primed?.root === root && primed.modules ? primed.modules : readPackagedModuleTree(root)
}

export function claimStartupSources(root) {
  const pending = primed
  primed = undefined
  if (pending?.root === root) return pending?.release
  pending?.release?.()
  if (root) return installStartupSources(root)
}
