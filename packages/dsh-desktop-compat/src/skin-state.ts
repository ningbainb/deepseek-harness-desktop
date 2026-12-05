import { chmodSync, closeSync, existsSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { Service, type Context } from '@deepseek-ai/cordis'
import { FileLockError, withFileLock } from '@deepseek-ai/dsh-atomic-write'
import { appendDisabledMarketSkinRows, isMarketSkinId, readMarketSkinState, replaceMarketSkinState } from './desktop-market-skin-state.mjs'
import {
  HOME_PATCH_PUBLICATION_FILENAME, PROFILE_PATCH_FILENAME, SKIN_CENTER_ACTIVE_FILENAME,
  isDesktopProfileName, isSkinCenterStockSelection, parseSkinCenterSelection, profilePatchDigest,
} from './desktop-profile-patch-contract.mjs'
import { recoverExitedFileLock } from './sdk-file-lock-recovery.mjs'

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

/** The legacy Cordis API completes synchronously, so it cannot wait for a JS lock holder. */
function withImmediateSdkFileLock<T>(path: string, perform: () => T, onContention: () => void): T {
  const lock = `${path}.lock`
  let handle: number
  try {
    handle = openSync(lock, 'wx', 0o600)
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException
    if (code === 'EEXIST' || code === 'EPERM' && existsSync(lock)) {
      onContention()
      throw new FileLockError(lock)
    }
    throw error
  }
  try {
    try {
      // Match the SDK's PID record so its asynchronous contenders can recover a dead holder.
      writeFileSync(handle, `${process.pid}\n`, 'utf8')
    } finally {
      closeSync(handle)
    }
    return perform()
  } finally {
    try { rmSync(lock, { force: true }) } catch {
      process.emitWarning('Market skin profile lock cleanup failed.', { code: 'DSH_PROFILE_LOCK_CLEANUP' })
    }
  }
}

function readSkinFile(path: string): Buffer | undefined {
  const entry = lstatSync(path, { throwIfNoEntry: false })
  if (!entry) return undefined
  if (!entry.isFile()) throw new Error('desktopSkinState: skin state must be a regular file')
  return readFileSync(path)
}

function assertSkinSnapshot(path: string, expected: Buffer | undefined): void {
  const current = readSkinFile(path)
  if (expected === undefined ? current !== undefined : !current?.equals(expected)) {
    throw new Error('desktopSkinState: settings changed during market skin selection')
  }
}

function writeAtomic(path: string, content: Buffer, expected: Buffer | undefined): void {
  const parent = dirname(path)
  let mode = 0o600
  try { mode = statSync(path).mode & 0o777 } catch { /* first write */ }
  const temporaryDir = mkdtempSync(join(parent, `${basename(path)}.tmp-`))
  const temporary = join(temporaryDir, basename(path))
  try {
    writeFileSync(temporary, content, { flag: 'wx' })
    chmodSync(temporary, mode)
    if (!readFileSync(temporary).equals(content)) throw new Error('desktopSkinState: write verification failed')
    assertSkinSnapshot(path, expected)
    renameSync(temporary, path)
  } finally {
    try { rmSync(temporaryDir, { recursive: true, force: true }) } catch {
      process.emitWarning('Market skin temporary file cleanup failed.', { code: 'DSH_SKIN_TEMP_CLEANUP' })
    }
  }
}

function publishMarketSelection(
  patchPath: string, patchBefore: Buffer | undefined, patchAfter: Buffer, activePath: string, journal: string, profile: string,
): void {
  const activeBefore = readSkinFile(activePath)
  const state = parseSkinCenterSelection(activeBefore)
  if (!state) throw new Error('desktopSkinState: invalid Skin Center selection document')
  const activeAfter = isSkinCenterStockSelection(state)
    ? undefined
    : Buffer.from(JSON.stringify({ ...state, active: null, initialized: true }, null, 2) + '\n')
  const publishActive = () => {
    if (activeAfter) writeAtomic(activePath, activeAfter, activeBefore)
    else assertSkinSnapshot(activePath, activeBefore)
  }
  if (patchBefore?.equals(patchAfter)) {
    publishActive()
    return
  }

  const record = Buffer.from(JSON.stringify({
    version: 2, kind: 'market-skin', profile,
    profileBefore: patchBefore?.toString('base64') ?? null,
    profileAfter: profilePatchDigest(patchAfter),
  }) + '\n')
  writeAtomic(journal, record, undefined)
  const removeRecord = () => {
    try {
      assertSkinSnapshot(journal, record)
      rmSync(journal)
    } catch {
      process.emitWarning('Market skin publication record cleanup failed.', { code: 'DSH_PROFILE_PUBLICATION_CLEANUP' })
    }
  }
  let profilePublished = false
  try {
    writeAtomic(patchPath, patchAfter, patchBefore)
    profilePublished = true
    publishActive()
  } catch (error) {
    try {
      if (profilePublished && patchBefore === undefined) {
        assertSkinSnapshot(patchPath, patchAfter)
        rmSync(patchPath)
      } else if (profilePublished && patchBefore !== undefined) {
        writeAtomic(patchPath, patchBefore, patchAfter)
      }
    } catch (rollbackError) {
      throw new AggregateError([error, rollbackError], 'desktopSkinState: could not restore the market skin patch')
    }
    removeRecord()
    throw error
  }
  removeRecord()
}

export class DesktopSkinStateStore implements DesktopSkinStateFace {
  readonly home: string
  readonly profile: string
  private readonly pendingLockRecoveries = new Set<string>()

  constructor(home = process.env.DSH_HOME ?? join(homedir(), '.dsh'), profile = process.env.DSH_PROFILE ?? 'desktop') {
    this.home = home
    this.profile = profile
  }

  private get profileDir(): string { return join(this.home, 'profiles', this.profile) }
  private get patchPath(): string { return join(this.profileDir, PROFILE_PATCH_FILENAME) }
  private get manifestPath(): string { return join(this.profileDir, 'package.json') }

  private withProfileWrite<T>(perform: (journal: string) => T, { writesJournal = false } = {}): T {
    const homePatch = writesJournal ? join(this.home, PROFILE_PATCH_FILENAME) : undefined
    const onContention = () => {
      if (!isDesktopProfileName(this.profile)) return
      const paths = [this.manifestPath, this.patchPath]
      if (homePatch) paths.push(homePatch)
      for (const path of paths) {
        if (this.pendingLockRecoveries.has(path)) continue
        this.pendingLockRecoveries.add(path)
        // The synchronous call still returns its lock error. The SDK handles
        // exited holders before a later attempt, without blocking this process.
        void recoverExitedFileLock(path, withFileLock).catch(() => {
          process.emitWarning('Market skin profile lock recovery failed.', { code: 'DSH_PROFILE_LOCK_RECOVERY' })
        }).finally(() => this.pendingLockRecoveries.delete(path))
      }
    }
    const writeProfile = () => withImmediateSdkFileLock(this.patchPath, () => {
      // Desktop plans and resumes the Home publication under the affected Profile patch lock.
      const journal = join(this.home, HOME_PATCH_PUBLICATION_FILENAME)
      if (lstatSync(journal, { throwIfNoEntry: false })) {
        throw new Error('desktopSkinState: Desktop Profile publication requires recovery')
      }
      return perform(journal)
    }, onContention)
    return withImmediateSdkFileLock(this.manifestPath, () => homePatch
      ? withImmediateSdkFileLock(homePatch, writeProfile, onContention)
      : writeProfile(), onContention)
  }

  private wiredPackageNames(): Set<string> {
    try {
      const manifest = JSON.parse(readFileSync(this.manifestPath, 'utf8')) as {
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
    const names = [...disabledNames]
    if (names.length === 0) return new Set()
    const resolveIds = () => {
      const ids = new Map<string, string>()
      for (const name of names) {
        const id = this.loaderId(name, entryList)
        if (id !== null && isMarketSkinId(id)) ids.set(name, id)
      }
      return ids
    }
    if (!existsSync(this.profileDir)) {
      if (resolveIds().size === 0) return new Set()
      mkdirSync(this.profileDir, { recursive: true })
    }
    return this.withProfileWrite(() => {
      const ids = resolveIds()
      const previous = readSkinFile(this.patchPath)
      const text = previous?.toString('utf8') ?? ''
      const next = appendDisabledMarketSkinRows(text, ids.values())
      if (next !== text) writeAtomic(this.patchPath, Buffer.from(next), previous)
      return new Set(ids.keys())
    })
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
    const unwired = () => new Error(`desktopSkinState: ${name} is not wired through the active profile`)
    if (!existsSync(this.profileDir)) throw unwired()
    if (!isDesktopProfileName(this.profile)) throw new Error('desktopSkinState: invalid Desktop Profile name')
    this.withProfileWrite(journal => {
      const wiredPackages = this.wiredPackageNames()
      if (!wiredPackages.has(name)) throw unwired()
      const entryList = [...entries]
      const targetId = this.loaderId(name, entryList)
      if (targetId === null || !isMarketSkinId(targetId)) {
        throw new Error(`desktopSkinState: no market loader id for ${name}`)
      }
      const previous = readSkinFile(this.patchPath)
      const text = previous?.toString('utf8') ?? ''
      const rows = readMarketSkinState(text, { managedOnly: true })
      for (const id of rows.keys()) rows.set(id, true)
      for (const themeName of themeNames) {
        if (!wiredPackages.has(themeName)) continue
        const id = this.loaderId(themeName, entryList)
        if (id !== null && isMarketSkinId(id)) rows.set(id, themeName !== name)
      }
      rows.set(targetId, false)
      const next = Buffer.from(replaceMarketSkinState(text, rows))
      publishMarketSelection(this.patchPath, previous, next, join(this.home, SKIN_CENTER_ACTIVE_FILENAME), journal, this.profile)
    }, { writesJournal: true })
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
