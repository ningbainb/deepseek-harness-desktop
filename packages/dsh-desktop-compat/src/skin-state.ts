import { chmodSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { Service, type Context } from '@deepseek-ai/cordis'
import { appendDisabledMarketSkinRows, isMarketSkinId, readMarketSkinState, replaceMarketSkinState } from './desktop-market-skin-state.mjs'

// This marker is owned only by the Desktop market state. Skin Center v2 owns
// its active selection in skin-center-active.json and must never receive a
// loader insert/name row through this compatibility service.
export { MARKET_SKIN_STATE_START as SKIN_STATE_START, MARKET_SKIN_STATE_END as SKIN_STATE_END } from './desktop-market-skin-state.mjs'

const LOADER_ID_RE = /^[A-Za-z0-9._/@-]+$/
const PACKAGE_NAME_RE = /^(?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/

export interface SkinLoaderEntry {
  options: { id?: string; name?: string }
}

export interface DesktopSkinStateFace {
  migrateLegacy(disabledNames: Iterable<string>, entries: Iterable<SkinLoaderEntry>): Set<string>
  disabledNames(themeNames: Iterable<string>, entries: Iterable<SkinLoaderEntry>): Set<string>
  activateBundleTheme(name: string, themeNames: Iterable<string>, entries: Iterable<SkinLoaderEntry>): void
}

function readText(path: string): string {
  try { return readFileSync(path, 'utf8') } catch { return '' }
}

function writeAtomic(path: string, content: string): void {
  const parent = dirname(path)
  mkdirSync(parent, { recursive: true })
  let mode = 0o600
  try { mode = statSync(path).mode & 0o777 } catch { /* first write */ }
  const temporaryDir = mkdtempSync(join(parent, `${basename(path)}.tmp-`))
  const temporary = join(temporaryDir, basename(path))
  try {
    writeFileSync(temporary, content, { encoding: 'utf8', flag: 'wx' })
    chmodSync(temporary, mode)
    renameSync(temporary, path)
  } finally {
    rmSync(temporaryDir, { recursive: true, force: true })
  }
  if (readFileSync(path, 'utf8') !== content) {
    throw new Error(`desktopSkinState: write verification failed: ${path}`)
  }
}

export class DesktopSkinStateStore implements DesktopSkinStateFace {
  readonly home: string
  readonly profile: string

  constructor(home = process.env.DSH_HOME ?? join(homedir(), '.dsh'), profile = process.env.DSH_PROFILE ?? 'desktop') {
    this.home = home
    this.profile = profile
  }

  private get profileDir(): string { return join(this.home, 'profiles', this.profile) }
  private get patchPath(): string { return join(this.profileDir, 'cordis.patch.yml') }

  private wiredPackageNames(): Set<string> {
    try {
      const manifest = JSON.parse(readFileSync(join(this.profileDir, 'package.json'), 'utf8')) as {
        dependencies?: Record<string, unknown>
        dsh?: { profile?: { bundles?: unknown } }
      }
      const names = new Set<string>()
      const bundles = manifest.dsh?.profile?.bundles
      if (Array.isArray(bundles)) {
        for (const value of bundles) if (typeof value === 'string') names.add(value)
      }
      if (typeof manifest.dependencies === 'object' && manifest.dependencies !== null) {
        for (const name of Object.keys(manifest.dependencies)) names.add(name)
      }
      return names
    } catch {
      return new Set()
    }
  }

  private loaderId(name: string, entries: Iterable<SkinLoaderEntry>): string | null {
    if (!PACKAGE_NAME_RE.test(name)) return null
    const packagePatch = readText(join(this.profileDir, 'node_modules', ...name.split('/'), 'cordis.patch.yml'))
    let pending: string | null = null
    for (const line of packagePatch.split(/\r?\n/u)) {
      const id = /^\s*-\s+id:\s*['"]?([A-Za-z0-9._/@-]+)/u.exec(line)
      if (id !== null) pending = id[1]
      const packageName = /^\s*name:\s*['"]?([^'"\s]+)/u.exec(line)
      if (pending !== null && packageName?.[1] === name) return pending
    }
    for (const entry of entries) {
      if (entry.options.name === name && typeof entry.options.id === 'string' && LOADER_ID_RE.test(entry.options.id)) {
        return entry.options.id
      }
    }
    return null
  }

  migrateLegacy(disabledNames: Iterable<string>, entries: Iterable<SkinLoaderEntry>): Set<string> {
    const entryList = [...entries]
    const migrated = new Set<string>()
    const text = readText(this.patchPath)
    const ids: string[] = []
    for (const name of disabledNames) {
      const id = this.loaderId(name, entryList)
      if (id === null || !isMarketSkinId(id)) continue
      ids.push(id)
      migrated.add(name)
    }
    const next = appendDisabledMarketSkinRows(text, ids)
    if (next !== text) writeAtomic(this.patchPath, next)
    return migrated
  }

  disabledNames(themeNames: Iterable<string>, entries: Iterable<SkinLoaderEntry>): Set<string> {
    const entryList = [...entries]
    const rows = readMarketSkinState(readText(this.patchPath))
    const disabled = new Set<string>()
    for (const name of themeNames) {
      const id = this.loaderId(name, entryList)
      if (id !== null && rows.get(id) === true) disabled.add(name)
    }
    return disabled
  }

  activateBundleTheme(name: string, themeNames: Iterable<string>, entries: Iterable<SkinLoaderEntry>): void {
    const wiredPackages = this.wiredPackageNames()
    if (!wiredPackages.has(name)) {
      throw new Error(`desktopSkinState: ${name} is not wired through the active profile`)
    }
    const entryList = [...entries]
    const targetId = this.loaderId(name, entryList)
    if (targetId === null || !isMarketSkinId(targetId)) {
      throw new Error(`desktopSkinState: no market loader id for ${name}`)
    }
    const text = readText(this.patchPath)
    const rows = readMarketSkinState(text, { managedOnly: true })
    for (const id of rows.keys()) rows.set(id, true)
    for (const themeName of themeNames) {
      if (!wiredPackages.has(themeName)) continue
      const id = this.loaderId(themeName, entryList)
      if (id !== null && isMarketSkinId(id)) rows.set(id, themeName !== name)
    }
    rows.set(targetId, false)
    writeAtomic(this.patchPath, replaceMarketSkinState(text, rows))
    // Skin Center v2 owns a separate active-selection file. A market theme
    // is mutually exclusive with it, so restore the v2 center to stock when
    // the user explicitly selects a market theme.
    rmSync(join(this.home, 'skin-center-active.json'), { force: true })
  }
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    desktopSkinState: DesktopSkinStateService
  }
}

export class DesktopSkinStateService extends Service implements DesktopSkinStateFace {
  private readonly store: DesktopSkinStateStore

  constructor(ctx: Context) {
    super(ctx, 'desktopSkinState')
    this.store = new DesktopSkinStateStore()
  }

  migrateLegacy(disabledNames: Iterable<string>, entries: Iterable<SkinLoaderEntry>): Set<string> {
    return this.store.migrateLegacy(disabledNames, entries)
  }

  disabledNames(themeNames: Iterable<string>, entries: Iterable<SkinLoaderEntry>): Set<string> {
    return this.store.disabledNames(themeNames, entries)
  }

  activateBundleTheme(name: string, themeNames: Iterable<string>, entries: Iterable<SkinLoaderEntry>): void {
    this.store.activateBundleTheme(name, themeNames, entries)
  }
}
