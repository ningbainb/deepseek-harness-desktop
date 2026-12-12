import { createHash } from 'node:crypto'
import { lstatSync, readFileSync, readdirSync, realpathSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const displayIndex = 'desktop-display-index.json'
const maxIndexBytes = 16 * 1024 * 1024
const officialSpecifier = /^(@deepseek-ai\/[a-z0-9][a-z0-9_.-]*)(\/[a-z0-9][a-z0-9_.-]*)?$/u

export function desktopDisplayPaths(nodeModulesRoot) {
  const modules = resolve(nodeModulesRoot)
  const root = dirname(modules)
  if (basename(modules) !== 'node_modules' || basename(root) !== 'app.asar.unpacked') return
  const official = join(modules, '@deepseek-ai')
  const support = join(root, 'runtime-support')
  for (const dir of [official, support]) {
    if (!lstatSync(dir).isDirectory() || (realpathSync.native ?? realpathSync)(dir) !== dir) return
  }
  return { modules, official, index: join(support, displayIndex) }
}

function digest(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex')
}

// Only accept the simple, physical resource layout shipped by the official
// packages. A subpath has its own locale and never inherits the root icon.
export function desktopDisplayResources(dir, specifier, manifest) {
  const [, name, suffix = ''] = officialSpecifier.exec(specifier) ?? []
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

/** Lazy presentation-only lookup. No profile data, plugin code or operational state is persisted. */
export function createDesktopDisplayLookup(packages, nodeModulesRoot = fileURLToPath(new URL('../node_modules/', import.meta.url))) {
  if (typeof packages?.packageOf !== 'function' || basename(dirname(resolve(nodeModulesRoot))) !== 'app.asar.unpacked') return
  let index
  let generation
  let installed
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
    const name = officialSpecifier.exec(specifier)?.[1]
    if (!name || !Array.isArray(resolution?.entries)) return
    try {
      if (index === undefined) {
        index = null
        index = load() ?? null
      }
      const item = index?.[specifier]
      if (!validMetadata(item?.meta)) return
      if (generation !== resolution) {
        installed = new Map(resolution.entries
          .filter(entry => entry.scope === 'installation').map(entry => [entry.name, entry.packageDir]))
        generation = resolution
      }
      const dir = join(nodeModulesRoot, name)
      if (installed.get(name) !== dir) return
      const selected = packages.packageOf(specifier, base)
      if (selected?.dir !== dir || selected.version !== item.version || selected.manifestPath !== join(dir, 'package.json')) return
      const files = desktopDisplayResources(dir, specifier, selected.manifest)
      if (files && isCurrent(dir, files, item.resources, checked)) return structuredClone(item.meta)
    } catch {
      // Missing, unreadable, malformed or replaced resources fall through to the authoritative SDK.
    }
  }
}
