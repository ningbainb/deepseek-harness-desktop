import { createHash } from 'node:crypto'
import { lstatSync, readFileSync, readdirSync, realpathSync } from 'node:fs'
import { basename, dirname, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Worker } from 'node:worker_threads'

// One state cell per source scan. Cancellation and entry into the synchronous
// SDK resolver must be mutually exclusive, even before the first batch.
export const DISPLAY_READ = Object.freeze({ idle: 0, reading: 1, cancelled: 2 })

const ALLOWED_WORKER_ENV = [
  'SystemRoot', 'WINDIR', 'SystemDrive',
  'LOCALAPPDATA', 'TEMP', 'TMP', 'TMPDIR',
  'NARB_NATIVE_CACHE_DIR', 'NARB_DISABLE_NATIVE_CACHE',
]

function workerEnv() {
  const env = {}
  for (const key of ALLOWED_WORKER_ENV) {
    const value = process.env[key]
    if (typeof value === 'string' && value.length > 0) env[key] = value
  }
  return env
}

const displayIndex = 'desktop-display-index.json'
const maxIndexBytes = 16 * 1024 * 1024
const bundledSpecifier = /^(@(?:deepseek-ai\/|(?:ningbainb|linxin666)\/dsh-)[a-z0-9][a-z0-9_.-]*)(\/[a-z0-9][a-z0-9_.-]*)?$/u
const physicalPath = realpathSync.native ?? realpathSync

export function desktopDisplayPaths(nodeModulesRoot) {
  const modules = resolve(nodeModulesRoot)
  const root = dirname(modules)
  if (basename(modules) !== 'node_modules' || basename(root) !== 'app.asar.unpacked') return
  const official = join(modules, '@deepseek-ai')
  const support = join(root, 'runtime-support')
  for (const dir of [official, support]) {
    if (!lstatSync(dir).isDirectory() || physicalPath(dir) !== dir) return
  }
  return { modules, official, index: join(support, displayIndex) }
}

function digest(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex')
}

// Only accept the simple, physical resource layout of a bundled package. A subpath has its own locale and never inherits the root icon.
export function desktopDisplayResources(dir, specifier, manifest) {
  const [, name, suffix = ''] = bundledSpecifier.exec(specifier) ?? []
  if (!name || manifest?.name !== name || typeof manifest.version !== 'string'
    || manifest.exports?.['./package.json'] !== './package.json' || !lstatSync(dir).isDirectory()) return
  if (suffix && !Object.hasOwn(manifest.exports, '.' + suffix)) return
  const files = ['package.json']
  const locale = '.' + suffix + '/locale/'
  const icon = '.' + suffix + '/icon'
  const folder = 'locale' + suffix
  let locales = false
  for (const [key, target] of Object.entries(manifest.exports)) {
    if (key.startsWith(locale)) {
      const file = key.slice(locale.length)
      if (!/^(?:\*|[a-z0-9-]+)\.json$/iu.test(file) || target !== './' + folder + '/' + file) return
      locales = true
      continue
    }
    // Unrelated asset and library exports cannot affect display resources.
    // Leave overlapping wildcard and custom icon routes to the SDK.
    const wildcard = key.indexOf('*')
    if (key === icon || (wildcard >= 0 && [locale, icon].some(path => path.startsWith(key.slice(0, wildcard))))) return
  }
  if (locales) {
    const directory = join(dir, folder)
    if (!lstatSync(join(dir, 'locale')).isDirectory() || (suffix && !lstatSync(directory).isDirectory())) return
    const names = readdirSync(directory).filter(file => file.endsWith('.json')).sort()
    if (!names.includes('en.json') || names.some(file => !/^[A-Za-z0-9-]+\.json$/u.test(file))) return
    files.push(...names.map(file => folder + '/' + file))
  }
  if (!suffix && manifest.icon !== undefined) {
    if (typeof manifest.icon !== 'string' || !/^\.\/[a-z0-9_-]+\.(svg|png|jpe?g|webp)$/iu.test(manifest.icon)) return
    files.push(manifest.icon.slice(2))
  }
  return files
}

export function desktopDisplayStamp(dir, file) {
  const path = join(dir, file)
  const stat = lstatSync(path, { bigint: true })
  if (!stat.isFile()) throw new Error('Expected a physical display resource')
  return { file, bytes: Number(stat.size), modified: String(stat.mtimeNs), hash: digest(path) }
}

function isCurrent(dir, files, saved, checked) {
  if (!Array.isArray(saved) || saved.length !== files.length) return false
  for (const [i, relative] of files.entries()) {
    const path = join(dir, relative)
    const info = lstatSync(path, { bigint: true })
    const expected = saved[i]
    if (!info.isFile() || expected?.file !== relative || Number(info.size) !== expected.bytes
      || !/^[a-f0-9]{64}$/u.test(expected.hash)) return false
    // Installers may change mtimes. Hash only a repacked or edited resource,
    // once per physical file revision, rather than opening every locale file.
    const stamp = `${info.dev}:${info.ino}:${info.mtimeNs}:${info.ctimeNs}`
    const previous = checked.get(path)
    if (previous !== stamp) {
      if ((previous !== undefined || String(info.mtimeNs) !== expected.modified) && digest(path) !== expected.hash) return false
      checked.set(path, stamp)
    }
  }
  return true
}

function validMetadata(meta) {
  if (!meta || typeof meta !== 'object' || Array.isArray(meta) || !Object.keys(meta).length) return false
  return Object.entries(meta).every(([key, value]) => {
    if (key === 'icon') return typeof value === 'string' && value.startsWith('data:image/')
    if (key !== 'title' && key !== 'description') return false
    return typeof value === 'string' || (value && typeof value === 'object' && !Array.isArray(value)
      && typeof value.en === 'string' && Object.values(value).every(text => typeof text === 'string'))
  })
}

// The SDK can select a Desktop-managed profile junction even when its
// resolution entry names the installed package. Never identify an override
// by name or version. A junction can be retargeted between two listings.
function selectsInstalledDirectory(selected, entry, dir, profileDir, linkedRoot) {
  if (!selected?.dir || selected.manifestPath !== join(selected.dir, 'package.json')) return false
  if (selected.dir === dir) return entry.scope === 'installation'
  return linkedRoot === dir && typeof profileDir === 'string'
    && selected.dir === join(profileDir, 'node_modules', entry.name)
    && lstatSync(selected.dir).isSymbolicLink()
    && physicalPath(selected.dir) === dir
    && physicalPath(selected.manifestPath) === join(dir, 'package.json')
}

/**
 * A source checkout has no packaged index. Share one short-lived worker per
 * resolution, only on a full UI listing. Runtime startup and mutation checks
 * never await it. All results remain subject to the live package selection.
 */
export function createSourceDisplayLookup(packages, nodeModulesRoot = fileURLToPath(new URL('../node_modules/', import.meta.url))) {
  const modules = resolve(nodeModulesRoot)
  const app = dirname(modules)
  if (typeof packages?.packageOf !== 'function' || basename(modules) !== 'node_modules'
    || basename(app) !== 'dsh-desktop' || basename(dirname(app)) !== 'apps') return
  const store = resolve(app, '../../node_modules/.pnpm')
  const checked = new Map()
  const draining = new Set()
  let generation, result, preparation, stop
  let retryAfter = 0
  let disposed = false
  const prepare = resolution => {
    if (disposed || !Array.isArray(resolution?.entries)) return
    const retry = resolution === generation
    if (retry && (!retryAfter || Date.now() < retryAfter)) return preparation
    stop?.()
    generation = resolution
    retryAfter = 0
    if (!retry) {
      result = undefined
      checked.clear()
    }
    // A retry within this resolution only fills gaps. A second interruption
    // must never discard completed batches or re-read the same slow prefix.
    const records = result?.records ?? Object.create(null)
    const roots = result?.roots ?? Object.create(null)
    preparation = undefined
    const entries = resolution.entries.filter(row => row?.scope === 'installation'
      && /^@deepseek-ai\/dsh(?:-[a-z0-9][a-z0-9_.-]*)?$/u.test(row.name)
      && !Object.hasOwn(roots, row.name)
      && typeof row.packageDir === 'string' && row.packageDir.startsWith(store + sep))
      .map(row => [row.name, row.packageDir])
    if (!entries.length) return
    preparation = new Promise(resolveJob => {
      let worker, timer, exited
      const readState = new Uint8Array(new SharedArrayBuffer(1))
      const deadline = performance.now() + 15_000
      // Count the five seconds as idle time. Never throw away verified rows
      // just because the final package is on a slow disk.
      function arm() {
        clearTimeout(timer)
        timer = setTimeout(finish, Math.max(1, Math.min(5_000, deadline - performance.now())))
      }
      function finish(complete = false) {
        if (stop !== finish) return
        stop = undefined
        result = { records, roots }
        // Permit a single later full listing to recover after a transient
        // failure. No background retry, and never loop on a broken install.
        if (!complete && !retry) retryAfter = Date.now() + 60_000
        clearTimeout(timer)
        // Terminating the SDK's native module resolver inside readPluginMeta
        // can abort the entire Host. Release callers now and join that read
        // only when disposing. The worker cannot start another package.
        if (Atomics.exchange(readState, 0, DISPLAY_READ.cancelled) === DISPLAY_READ.reading) {
          draining.add(exited)
          void exited.then(() => draining.delete(exited))
        } else worker?.terminate().catch(() => {})
        resolveJob()
      }
      stop = finish
      try {
        worker = new Worker(new URL('./source-display-worker.mjs', import.meta.url), {
          workerData: { entries, store, readState }, execArgv: [],
          // Preserve OS temp/cache locations without exposing secrets to the worker.
          env: workerEnv(),
        })
        exited = new Promise(resolve => worker.once('exit', resolve))
        worker.on('message', batch => {
          if (stop !== finish) return
          Object.assign(records, batch.records)
          Object.assign(roots, batch.roots)
          if (batch.complete || performance.now() >= deadline) finish(batch.complete)
          else arm()
        })
        worker.once('error', () => finish())
        worker.once('exit', () => finish())
        arm()
      } catch { finish() }
    })
    return preparation
  }
  return {
    prepare,
    lookup(specifier, base, resolution) {
      if (!result || generation !== resolution) return
      const name = bundledSpecifier.exec(specifier)?.[1]
      const dir = result.roots[name]
      const item = result.records[specifier]
      if (!dir || !item || !validMetadata(item.meta)) return
      try {
        const selected = packages.packageOf(specifier, base)
        if (selected?.name !== name || selected.version !== item.version || !selected.dir?.startsWith(store + sep)
          || selected.manifestPath !== join(selected.dir, 'package.json')
          || physicalPath(selected.dir) !== dir || physicalPath(selected.manifestPath) !== join(dir, 'package.json')) return
        const files = desktopDisplayResources(dir, specifier, selected.manifest)
        if (files && isCurrent(dir, files, item.resources, checked)) return structuredClone(item.meta)
      } catch { /* The SDK reports broken links and invalid resources. */ }
    },
    dispose() {
      disposed = true
      stop?.()
      result = undefined
      checked.clear()
      if (draining.size) return Promise.all(draining)
    },
  }
}

/** Lazy presentation-only lookup. No profile data, plugin code or operational state is persisted. */
export function createDesktopDisplayLookup(packages, nodeModulesRoot = fileURLToPath(new URL('../node_modules/', import.meta.url))) {
  if (typeof packages?.packageOf !== 'function' || basename(dirname(resolve(nodeModulesRoot))) !== 'app.asar.unpacked') return
  let index
  let generation
  let bindings
  const checked = new Map()
  function load() {
    const paths = desktopDisplayPaths(nodeModulesRoot)
    if (!paths) return
    const stat = lstatSync(paths.index)
    if (!stat.isFile() || stat.size > maxIndexBytes) return
    const data = JSON.parse(readFileSync(paths.index, 'utf8'))
    if (data?.format === 1 && data.packages && typeof data.packages === 'object') return data.packages
  }
  return (specifier, base, resolution) => {
    const name = bundledSpecifier.exec(specifier)?.[1]
    if (!name || !Array.isArray(resolution?.entries)) return
    try {
      if (index === undefined) {
        index = null
        index = load() ?? null
      }
      const item = index?.[specifier]
      if (!validMetadata(item?.meta)) return
      if (generation !== resolution) {
        bindings = {
          entries: new Map(resolution.entries.map(entry => [entry.name, entry])),
          links: new Map((resolution.linkedRoots ?? []).map(link => [link.name, link.realPath])),
        }
        generation = resolution
      }
      const dir = join(nodeModulesRoot, name)
      const entry = bindings.entries.get(name)
      if (entry?.packageDir !== dir || (entry.scope !== 'installation' && entry.scope !== 'profile') || physicalPath(dir) !== dir) return
      const selected = packages.packageOf(specifier, base)
      if (selected?.version !== item.version
        || !selectsInstalledDirectory(selected, entry, dir, resolution.profileDir, bindings.links.get(name))) return
      const files = desktopDisplayResources(dir, specifier, selected.manifest)
      if (files && isCurrent(dir, files, item.resources, checked)) return structuredClone(item.meta)
    } catch {
      // Missing, unreadable, malformed or replaced resources fall through to the authoritative SDK.
    }
  }
}
