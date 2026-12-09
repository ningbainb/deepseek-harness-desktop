import { randomUUID } from 'node:crypto'
import { link, lstat, opendir, realpath, unlink } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import type { WorkspaceWatchRegistry } from './folder-watch-native.ts'
import { WatchRuleStore } from './watch-rule-store.ts'

const MAX_RULES = 16
const MAX_ENTRIES = 1000
const MAX_MOVES_PER_SCAN = 20
const MAX_STATE_BYTES = 5 * 1024 * 1024
const DEBOUNCE_MS = 1_000
const STABILITY_MS = 15_000
const RECOVERY_MS = 15_000
const idPattern = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u

interface WatchRule {
  id: string
  owner: string
  workspaceId: string
  source: string
  archive: string
  sourceIdentity: string
  archiveIdentity: string
  ignored: string[]
}

type ResolveWorkspace = (owner: string, workspaceId: string) => Promise<string | undefined>

type RuleSummary = Pick<WatchRule, 'id' | 'workspaceId' | 'source' | 'archive'> & { problem?: string }
type ApproveRule = (folders: { source: string; archive: string }) => Promise<boolean>

interface WatchOptions {
  subscribe: WorkspaceWatchRegistry['subscribe']
  subscribeState?: WorkspaceWatchRegistry['subscribe']
  onError?: () => void
  onChange?: (event: { path: string; source: string; archive: string }) => void
}

interface RuleObservation {
  root?: string
  rule?: WatchRule
  debounceDeadline?: number
  queued?: boolean
  dispose?: () => void
  timer?: ReturnType<typeof setTimeout>
}

interface FileObservation {
  signature: string
  since: number
}

function errorCode(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException | undefined)?.code
}

function validName(name: string): boolean {
  return name.length > 0 && name.length <= 255 && !name.startsWith('.') && !/[ .]$/u.test(name)
    && !/[\u0000-\u001f\\/:*?"<>|]/u.test(name)
    && !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/iu.test(name)
}

function eligibleFileName(name: string): boolean {
  return validName(name) && !/\.(?:partial|part|crdownload|download|tmp)$/iu.test(name)
}

function relevantEvent(rule: WatchRule, event: string, filename: string | null): boolean {
  if (filename === null) return true
  if (filename.length > 768) return false
  const path = process.platform === 'win32' ? filename.replaceAll('\\', '/') : filename
  const parts = path.split('/')
  if (!parts.every(validName)) return false
  const fold = (value: string) => process.platform === 'win32' ? value.toLowerCase() : value
  const candidate = fold(path)
  const source = fold(rule.source)
  const archive = fold(rule.archive)
  if (candidate === source || source.startsWith(candidate + '/')
    || candidate === archive || archive.startsWith(candidate + '/')) return true
  const parent = fold(parts.slice(0, -1).join('/'))
  return eligibleFileName(parts.at(-1)!) && (parent === source || (parent === archive && event === 'rename'))
}

function relativeDirectory(value: string): string {
  const normalized = value.replaceAll('\\', '/')
  if (normalized.length > 512 || !normalized.split('/').every(validName)) {
    throw new Error('Choose two named workspace subdirectories.')
  }
  return normalized
}

function linkIdentity(stat: { dev: bigint; ino: bigint }): string {
  return String(stat.dev) + ':' + String(stat.ino)
}

function fileSignature(stat: { dev: bigint; ino: bigint; size: bigint; mtimeNs: bigint }): string {
  return linkIdentity(stat) + ':' + String(stat.size) + ':' + String(stat.mtimeNs)
}

async function plainDirectory(root: string, path: string): Promise<{ path: string; identity: string }> {
  let current = root
  let stat = await lstat(root, { bigint: true })
  if (!stat.isDirectory()) throw new Error('Registered workspace is unavailable.')
  for (const part of path.split('/')) {
    current = join(current, part)
    stat = await lstat(current, { bigint: true })
    if (!stat.isDirectory()) throw new Error('Watched directories cannot contain links.')
  }
  const canonicalPath = await realpath(current)
  if (relative(current, canonicalPath) !== '') throw new Error('Watched directories cannot contain links.')
  return { path: canonicalPath, identity: linkIdentity(stat) }
}

async function directoryEntries(path: string): Promise<Map<string, boolean>> {
  const entries = new Map<string, boolean>()
  for await (const entry of await opendir(path)) {
    if (entries.size >= MAX_ENTRIES) throw new Error('Watch source exceeds 1000 entries.')
    entries.set(entry.name, entry.isFile())
  }
  return entries
}

function isRule(value: unknown): value is WatchRule {
  if (!value || typeof value !== 'object') return false
  const rule = value as WatchRule
  try {
    return [rule.id, rule.owner, rule.workspaceId].every(id => typeof id === 'string' && idPattern.test(id))
      && relativeDirectory(rule.source) === rule.source
      && relativeDirectory(rule.archive) === rule.archive
      && [rule.sourceIdentity, rule.archiveIdentity].every(identity => typeof identity === 'string' && /^\d{1,30}:\d{1,30}$/u.test(identity))
      && Array.isArray(rule.ignored) && rule.ignored.length <= MAX_ENTRIES
      && rule.ignored.every(name => typeof name === 'string' && name.length > 0 && name.length <= 255)
  } catch {
    return false
  }
}

function sameBinding(left: WatchRule, right: WatchRule): boolean {
  return left.owner === right.owner && left.workspaceId === right.workspaceId && left.source === right.source
    && left.archive === right.archive && left.sourceIdentity === right.sourceIdentity && left.archiveIdentity === right.archiveIdentity
}

export class FolderWatchRules {
  private readonly store: WatchRuleStore<WatchRule>
  private queue: Promise<unknown> = Promise.resolve()
  private readonly pending = new Map<string, Map<string, FileObservation>>()
  private readonly problems = new Map<string, string>()
  private readonly scanOffsets = new Map<string, number>()
  private readonly observations = new Map<string, RuleObservation>()
  private disposeStateWatch?: () => void
  private refreshTimer?: { timer: ReturnType<typeof setTimeout>; deadline: number }
  private refreshQueued = false
  private scannedRevision?: symbol
  private started = false
  private stopped = false

  constructor(file: string, private readonly resolveWorkspace: ResolveWorkspace, private readonly watch?: WatchOptions) {
    this.store = new WatchRuleStore(file, { decode: value => value, encode: rules => rules, isRule,
      maxRules: MAX_RULES, maxBytes: MAX_STATE_BYTES, invalidState: 'Folder watch state is invalid.' })
  }

  start(): void {
    if (!this.watch || this.started || this.stopped) return
    this.started = true
    this.refreshRules()
  }

  stop(): void {
    this.stopped = true
    clearTimeout(this.refreshTimer?.timer)
    this.disposeStateWatch?.()
    this.disposeStateWatch = undefined
    for (const id of this.observations.keys()) this.dropObservation(id)
  }

  async create(owner: string, workspaceId: string, sourceInput: string, archiveInput: string, signal: AbortSignal, approve?: ApproveRule): Promise<RuleSummary> {
    this.requireActive()
    const source = relativeDirectory(sourceInput)
    const archive = relativeDirectory(archiveInput)
    if (!idPattern.test(owner) || !idPattern.test(workspaceId)) throw new Error('The workspace owner is invalid.')
    const approvedRoot = await this.authorizedRoot(owner, workspaceId)
    const approvedSource = await plainDirectory(approvedRoot, source)
    const approvedArchive = await plainDirectory(approvedRoot, archive)
    if (approvedSource.identity === approvedArchive.identity) throw new Error('Source and archive folders must differ.')
    signal.throwIfAborted()
    if (approve !== undefined && !await approve({ source: approvedSource.path, archive: approvedArchive.path })) {
      throw new Error('The folder watch rule was not approved.')
    }
    return this.enqueue(async () => {
      const rule = await this.store.update(async current => {
        if (current.length >= MAX_RULES) throw new Error('This profile already has 16 folder watch rules.')
        const root = await this.authorizedRoot(owner, workspaceId)
        const sourceDirectory = await plainDirectory(root, source)
        const archiveDirectory = await plainDirectory(root, archive)
        if (sourceDirectory.identity !== approvedSource.identity || archiveDirectory.identity !== approvedArchive.identity
          || relative(approvedRoot, root) !== '') throw new Error('The folder selection changed during approval.')
        if (current.some(rule => rule.workspaceId === workspaceId && rule.sourceIdentity === sourceDirectory.identity)) {
          throw new Error('The source folder already has an archive rule.')
        }
        if (current.some(rule => rule.workspaceId === workspaceId && (
          rule.sourceIdentity === archiveDirectory.identity || rule.archiveIdentity === sourceDirectory.identity
        ))) throw new Error('Folder rules cannot transfer files into another watched source.')
        const ignored = [...(await directoryEntries(sourceDirectory.path)).keys()]
        const rule: WatchRule = { id: randomUUID(), owner, workspaceId, source, archive, sourceIdentity: sourceDirectory.identity, archiveIdentity: archiveDirectory.identity, ignored }
        return { next: [...current, rule], result: rule, beforePublish: () => this.requireActive(signal) }
      })
      this.schedule(rule, 0)
      return this.summary(rule)
    })
  }

  list(owner: string): Promise<RuleSummary[]> {
    return this.enqueue(async () => (await this.store.read()).filter(rule => rule.owner === owner).map(rule => this.summary(rule)))
  }

  remove(owner: string, id: string, signal?: AbortSignal): Promise<boolean> {
    return this.enqueue(async () => {
      const removed = await this.store.update(current => {
        const next = current.filter(rule => rule.owner !== owner || rule.id !== id)
        if (next.length === current.length) return { result: false }
        return { next, result: true, beforePublish: () => this.requireActive(signal) }
      })
      if (removed) this.forgetRule(id)
      return removed
    })
  }

  private requireActive(signal?: AbortSignal): void {
    signal?.throwIfAborted()
    if (this.stopped) throw new Error('Folder watcher is stopping.')
  }

  scan(): Promise<void> {
    return this.enqueue(() => this.scanRules())
  }

  private refreshRules(): void {
    if (this.stopped || this.refreshQueued) return
    this.refreshQueued = true
    void this.enqueue(async () => {
      this.refreshQueued = false
      if (this.stopped) return
      const subscribeState = this.watch?.subscribeState
      if (subscribeState && !this.disposeStateWatch) {
        const dispose = await this.store.subscribe(subscribeState, () => this.scheduleRefresh(DEBOUNCE_MS), () => {
          this.disposeStateWatch = undefined
          this.scheduleRefresh(DEBOUNCE_MS)
        })
        if (this.stopped) {
          dispose?.()
          return
        }
        this.disposeStateWatch = dispose
      }
      await this.scanRules(true)
      if (subscribeState && !this.disposeStateWatch) this.scheduleRefresh(RECOVERY_MS)
    }).catch(() => {
      if (this.stopped) return
      this.watch?.onError?.()
      this.scheduleRefresh(RECOVERY_MS)
    })
  }

  private scheduleRefresh(delay: number): void {
    const deadline = performance.now() + delay
    if (this.stopped || this.refreshTimer && this.refreshTimer.deadline <= deadline) return
    clearTimeout(this.refreshTimer?.timer)
    const timer = setTimeout(() => {
      this.refreshTimer = undefined
      this.refreshRules()
    }, delay)
    this.refreshTimer = { timer, deadline }
    timer.unref()
  }

  private async scanRules(skipUnchanged = false): Promise<void> {
    if (this.stopped) return
    const monitoring = this.started
    const { rules, revision } = await this.store.readSnapshot()
    if (skipUnchanged && revision === this.scannedRevision) return
    const active = new Set(rules.map(rule => rule.id))
    for (const id of this.observations.keys()) if (!active.has(id)) this.forgetRule(id)
    for (const rule of rules) {
      if (this.stopped) break
      await this.inspect(rule)
    }
    if (monitoring) this.scannedRevision = revision
  }

  private schedule(rule: WatchRule, delay: number, reset = false): void {
    if (!this.started || this.stopped) return
    let observation = this.observations.get(rule.id)
    if (observation === undefined) {
      observation = {}
      this.observations.set(rule.id, observation)
    }
    if (observation.queued || (observation.timer !== undefined && !reset)) return
    if (reset) {
      // A busy file must not postpone checking stable neighbours indefinitely.
      const now = performance.now()
      observation.debounceDeadline ??= now + STABILITY_MS
      if (observation.timer !== undefined && now >= observation.debounceDeadline) return
      delay = Math.min(delay, Math.max(0, observation.debounceDeadline - now))
    }
    clearTimeout(observation.timer)
    observation.timer = setTimeout(() => {
      observation.timer = undefined
      observation.debounceDeadline = undefined
      observation.queued = true
      void this.enqueue(async () => {
        observation.queued = false
        if (this.stopped || this.observations.get(rule.id) !== observation) return
        const current = (await this.store.read()).find(entry => entry.id === rule.id)
        if (current !== undefined) await this.inspect(current)
        else this.forgetRule(rule.id)
      }).catch(() => {
        this.watch?.onError?.()
        this.schedule(rule, RECOVERY_MS)
      })
    }, delay)
    observation.timer.unref()
  }

  private observe(rule: WatchRule, root: string): void {
    if (!this.started || this.stopped || !this.watch) return
    let observation = this.observations.get(rule.id)
    if (observation?.rule && !sameBinding(observation.rule, rule)) {
      this.forgetRule(rule.id)
      observation = undefined
    }
    if (observation?.dispose !== undefined && observation.root === root) return
    if (observation === undefined) {
      observation = {}
      this.observations.set(rule.id, observation)
    }
    observation.dispose?.()
    observation.root = root
    observation.rule = rule
    const active = observation
    observation.dispose = this.watch.subscribe(root, (event, filename) => {
      if (this.observations.get(rule.id) === active && relevantEvent(rule, event, filename)) this.schedule(rule, DEBOUNCE_MS, true)
    }, () => {
      if (this.observations.get(rule.id) !== active) return
      active.dispose = undefined
      this.pending.delete(rule.id)
      this.schedule(rule, DEBOUNCE_MS, true)
    })
  }

  private dropObservation(id: string): void {
    const observation = this.observations.get(id)
    if (observation === undefined) return
    this.observations.delete(id)
    clearTimeout(observation.timer)
    observation.dispose?.()
  }

  private forgetRule(id: string): void {
    this.pending.delete(id)
    this.problems.delete(id)
    this.scanOffsets.delete(id)
    this.dropObservation(id)
  }

  private async inspect(rule: WatchRule): Promise<void> {
    let clearedIgnored: ReadonlySet<string> | undefined
    let nextScan: number | undefined
    try {
      const directories = await this.boundDirectories(rule)
      this.observe(rule, directories.root)
      const result = await this.scanRule(rule, directories)
      if (result.revoked) {
        this.forgetRule(rule.id)
        this.schedule(rule, DEBOUNCE_MS)
        return
      }
      clearedIgnored = result.clearedIgnored
      nextScan = result.nextScan
    } catch (error) {
      if (this.stopped) return
      this.dropObservation(rule.id)
      this.pending.delete(rule.id)
      this.problems.set(rule.id, errorCode(error) ? 'The source or archive folder is unavailable.' : String((error as Error).message).slice(0, 200))
    }
    if (this.observations.get(rule.id)?.dispose === undefined) this.schedule(rule, RECOVERY_MS)
    else if (nextScan !== undefined) this.schedule(rule, nextScan)
    if (clearedIgnored?.size) {
      const cleared = clearedIgnored
      const refresh = await this.store.update(rules => {
        const current = rules.find(entry => entry.id === rule.id)
        if (!current || !isDeepStrictEqual(current, rule)) return { result: true }
        const ignored = current.ignored.filter(name => !cleared.has(name))
        return { next: rules.map(entry => entry === current ? { ...current, ignored } : entry), result: false,
          beforePublish: () => !this.stopped }
      })
      if (refresh) this.schedule(rule, DEBOUNCE_MS, true)
    }
  }

  private async scanRule(rule: WatchRule, directories: Awaited<ReturnType<FolderWatchRules['boundDirectories']>>): Promise<{
    clearedIgnored?: ReadonlySet<string>; nextScan?: number; revoked?: boolean
  }> {
    const entries = await directoryEntries(directories.source.path)
    const ignored = new Set(rule.ignored)
    const pending = new Map<string, FileObservation>()
    const previous = this.pending.get(rule.id)
    let problem: string | undefined
    let moves = 0
    let nextScan = Infinity
    const candidates = [...entries]
    const offset = this.scanOffsets.get(rule.id) ?? 0
    for (let count = 0; count < candidates.length; count++) {
      const index = (offset + count) % candidates.length
      const [name, isFile] = candidates[index]!
      if (this.stopped) break
      if (!isFile || ignored.has(name) || !eligibleFileName(name)) continue
      const original = join(directories.source.path, name)
      const info = await lstat(original, { bigint: true }).catch(() => undefined)
      if (!info?.isFile()) continue
      const signature = fileSignature(info)
      const prior = previous?.get(name)
      const sampledAt = performance.now()
      const observation = prior?.signature === signature ? prior : { signature, since: sampledAt }
      pending.set(name, observation)
      const wait = this.started ? STABILITY_MS - (sampledAt - observation.since) : 0
      if (observation !== prior || wait > 0 || moves >= MAX_MOVES_PER_SCAN) {
        nextScan = Math.min(nextScan, Math.max(wait, DEBOUNCE_MS))
        continue
      }
      moves++
      this.scanOffsets.set(rule.id, index + 1)
      const result = await this.store.update(async (rules, isCurrent) => {
        const current = rules.find(entry => entry.id === rule.id)
        if (!current || !sameBinding(rule, current)) return { result: 'revoked' as const }
        if (current.ignored.includes(name)) return { result: 'changed' as const }
        const verified = await this.boundDirectories(current)
        return { result: await this.moveStableFile(join(verified.source.path, name), join(verified.archive.path, name), signature, isCurrent) }
      })
      if (result === 'revoked') return { revoked: true }
      if (result === undefined) {
        try { this.watch?.onChange?.({ path: `${rule.source}/${name}`, source: rule.source, archive: rule.archive }) } catch {}
      }
      if (this.stopped) break
      if (result === 'changed') return { nextScan: DEBOUNCE_MS }
      if (result === 'conflict') problem = 'An archive name already exists. The source file was kept.'
      if (result === 'retry') {
        problem = 'A file could not be archived. Both folders must allow moving files on the same volume.'
        nextScan = Math.min(nextScan, RECOVERY_MS)
      }
    }
    this.pending.set(rule.id, pending)
    if (problem === undefined) this.problems.delete(rule.id)
    else this.problems.set(rule.id, problem)
    const clearedIgnored = new Set(rule.ignored.filter(name => !entries.has(name)))
    return { clearedIgnored, nextScan: Number.isFinite(nextScan) ? nextScan : undefined }
  }

  private async moveStableFile(source: string, dest: string, signature: string, isCurrent: () => Promise<boolean>):
    Promise<'changed' | 'conflict' | 'retry' | undefined> {
    try {
      // An exclusive hard link never overwrites a name. If a previous run
      // stopped after linking, matching file identities allow safe recovery.
      if (!await isCurrent()) return 'changed'
      const before = await lstat(source, { bigint: true })
      if (!before.isFile() || fileSignature(before) !== signature || this.stopped) return undefined
      await link(source, dest).catch(error => {
        if (errorCode(error) !== 'EEXIST') throw error
      })
      if (!await isCurrent()) return 'changed'
      const archived = await lstat(dest, { bigint: true })
      const candidate = await lstat(source, { bigint: true })
      if (!archived.isFile() || !candidate.isFile() || linkIdentity(archived) !== linkIdentity(candidate)) {
        return 'conflict'
      }
      if (fileSignature(candidate) !== signature || this.stopped) return undefined
      await unlink(source)
      return undefined
    } catch {
      return 'retry'
    }
  }

  private async boundDirectories(rule: WatchRule) {
    const root = await this.authorizedRoot(rule.owner, rule.workspaceId)
    const source = await plainDirectory(root, rule.source)
    const archive = await plainDirectory(root, rule.archive)
    if (source.identity !== rule.sourceIdentity || archive.identity !== rule.archiveIdentity) {
      throw new Error('A watched folder was replaced. Review and recreate the rule.')
    }
    return { root, source, archive }
  }

  private async authorizedRoot(owner: string, workspaceId: string): Promise<string> {
    const workspace = await this.resolveWorkspace(owner, workspaceId)
    if (!workspace) throw new Error('The watch rule no longer has workspace access.')
    const root = await realpath(workspace)
    if (relative(workspace, root) !== '') throw new Error('The workspace root was redirected.')
    return root
  }

  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const next = this.queue.then(operation, operation)
    this.queue = next.catch(() => {})
    return next
  }

  private summary(rule: WatchRule): RuleSummary {
    const { id, workspaceId, source, archive } = rule
    const problem = this.problems.get(id)
    return { id, workspaceId, source, archive, ...(problem === undefined ? {} : { problem }) }
  }
}
