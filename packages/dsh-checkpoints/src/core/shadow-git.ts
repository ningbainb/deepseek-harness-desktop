import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, realpath, unlink, writeFile } from 'node:fs/promises'
import { isAbsolute, join, relative, sep } from 'node:path'
import { setImmediate as flushChanges } from 'node:timers/promises'
import { excludedAtCapture, validIgnoredPaths } from './ignored-paths.ts'
import { nativeWorkspaceWatch } from './native-workspace-watcher.ts'
import { readFingerprints, writeFingerprints } from './fingerprint-cache.ts'
import { EMPTY_TREE, MAX_PATCH_BYTES, VALID_OBJECT, parseGitBatchBlobs, runGit, windowsCheckpointScratchRoot, withGitDirectory, writeGitTree } from './git.ts'
import { withFileLock, writeFileAtomic } from './sdk-adapter.ts'
import type {
  CaptureCheckpoint, Checkpoint, CheckpointDiff, CheckpointDiffOptions, CheckpointFile, RestoreCheckpoints,
  RestorePreview, RestoreResult, ShadowGitOptions,
} from './types.ts'
import {
  assertWorkspacePath, collectWorkspace, fileFingerprint, fileInfo, MAX_WORKSPACE_FILES, pathKey, PROTECTED_PATTERNS, readWorkspaceFile, restoreTarget, snapshotFiles, snapshotIgnoreRules,
  type GitEntry, type WorkspaceEntry,
} from './workspace.ts'

export type {
  CaptureCheckpoint, Checkpoint, CheckpointDiff, CheckpointDiffOptions, CheckpointFile, CheckpointSource,
  RestoreCheckpoints, RestorePreview, RestoreResult, ShadowGitOptions,
} from './types.ts'

const MIB = 1024 * 1024
const MAX_MANIFEST_BYTES = 16 * MIB
const DEFAULT_MAX_ITEMS = 100
const DEFAULT_MAX_AGE = 30 * 24 * 60 * 60 * 1000
const DEFAULT_MAX_BYTES = 500 * MIB
const ID_PATTERN = /^[0-9a-f-]{36}$/u
const SOURCE_VALUES = new Set(['pre-turn', 'post-turn', 'pre-tool', 'post-tool', 'pre-restore', 'restore'])
const MAX_CACHED_WORKSPACES = 6
const MAX_WATCH_CHANGES = 1024
const WATCH_REFRESH_MS = 30_000
const WATCH_IDLE_MS = 60_000
const MAX_RESTORE_BATCH_BYTES = 48 * MIB

interface Manifest {
  version: 1
  checkpoints: Checkpoint[]
  anchor?: Checkpoint
}

interface Repository {
  workspace: string
  workspaceIdentity: string
  home: string
  directory: string
  gitDirectory: string
  manifestPath: string
  manifest: Manifest
}

interface WorkspaceTree {
  hash: string
  entries: Map<string, WorkspaceEntry>
  skippedLargeFiles: string[]
  ignoredPaths: string
  unchangedExclusion(path: string, event: string): boolean
  visited: number
  hasDirectory(path: string): boolean
  isIgnored(path: string, directory?: boolean): boolean
}

interface WatchState {
  identity: string
  tree?: WorkspaceTree
  stop?: () => void
  timer?: ReturnType<typeof setTimeout>
  fullScanAt: number
  rescan: boolean
  changes: Set<string>
}

interface RestorePlan {
  current: WorkspaceTree
  target: Map<string, GitEntry>
  files: CheckpointFile[]
  token: string
}

interface AppliedFile {
  path: string
  // A null fingerprint records absence. A failed post-write stat leaves it unset.
  state?: string | null
}

function digest(value: string): string { return createHash('sha256').update(value).digest('hex') }

function isMissing(error: unknown): boolean { return (error as NodeJS.ErrnoException).code === 'ENOENT' }

function assertCapture(input: CaptureCheckpoint): void {
  if (!input.sessionId || input.sessionId.length > 256 || /[\u0000-\u001f]/u.test(input.sessionId)
    || (input.turnId !== undefined && (!input.turnId || input.turnId.length > 256 || /[\u0000-\u001f]/u.test(input.turnId)))
    || (input.baseCheckpointId !== undefined && !ID_PATTERN.test(input.baseCheckpointId))
    || !SOURCE_VALUES.has(input.source)) throw new Error('Invalid checkpoint origin')
}

function validateCheckpoint(record: Checkpoint): Checkpoint {
  if (!record || !ID_PATTERN.test(record.checkpointId) || !VALID_OBJECT.test(record.commitHash)
    || !VALID_OBJECT.test(record.treeHash) || (record.parentHash !== undefined && !VALID_OBJECT.test(record.parentHash))
    || !Number.isSafeInteger(record.timestamp) || !Array.isArray(record.skippedLargeFiles)
    || (record.ignoredPaths !== undefined && !validIgnoredPaths(record.ignoredPaths))
    || !record.stats || ![record.stats.filesChanged, record.stats.insertions, record.stats.deletions]
      .every(value => Number.isSafeInteger(value) && value >= 0)) throw new Error('Invalid checkpoint manifest record')
  assertCapture(record)
  for (const path of record.skippedLargeFiles) assertWorkspacePath(path)
  return record
}

function findCheckpoint(repository: Repository, id: string): Checkpoint {
  const record = repository.manifest.checkpoints.find(item => item.checkpointId === id)
  if (!record) throw new Error('Checkpoint is unavailable')
  return record
}

function comparisonBaseTree(manifest: Manifest, checkpoint: Checkpoint, baseId = checkpoint.baseCheckpointId): string {
  const known = [...manifest.checkpoints, manifest.anchor]
  const base = known.find(item => baseId && item?.checkpointId === baseId)
    ?? known.find(item => item?.commitHash === checkpoint.parentHash)
  return base?.treeHash ?? EMPTY_TREE
}

function sameEntries(left: ReadonlyMap<string, GitEntry>, right: ReadonlyMap<string, GitEntry>): boolean {
  if (left.size !== right.size) return false
  for (const [path, entry] of left) {
    const other = right.get(path)
    if (other?.mode !== entry.mode || other.id !== entry.id) return false
  }
  return true
}

function parseEntries(output: Buffer): Map<string, GitEntry> {
  const entries = new Map<string, GitEntry>()
  for (const row of output.toString('utf8').split('\0').filter(Boolean)) {
    const match = /^(100644|100755) blob ([0-9a-f]{64})\t([\s\S]+)$/u.exec(row)
    if (!match) throw new Error('Invalid checkpoint tree entry')
    const [, mode, id, path] = match
    assertWorkspacePath(path!)
    entries.set(path!, { id: id!, mode: mode as GitEntry['mode'] })
  }
  return entries
}

function parseStatistics(output: Buffer): Map<string, Pick<CheckpointFile, 'insertions' | 'deletions' | 'binary'>> {
  const result = new Map<string, Pick<CheckpointFile, 'insertions' | 'deletions' | 'binary'>>()
  for (const row of output.toString('utf8').split('\0').filter(Boolean)) {
    const match = /^(\d+|-)\t(\d+|-)\t([\s\S]+)$/u.exec(row)
    if (!match) throw new Error('Invalid checkpoint diff statistics')
    const [, added, removed, path] = match
    assertWorkspacePath(path!)
    result.set(path!, { insertions: added === '-' ? 0 : Number(added), deletions: removed === '-' ? 0 : Number(removed), binary: added === '-' })
  }
  return result
}

export class ShadowGit {
  #cache = new Map<string, { tree: string; entries: Map<string, WorkspaceEntry> }>()
  #watching = new Map<string, WatchState>()
  #cleanup = new Map<string, ReturnType<typeof setTimeout>>()
  #maxFileBytes: number
  #maxItems: number
  #maxAge: number
  #maxBytes: number
  #idle: number

  constructor(
    private readonly options: ShadowGitOptions,
    // FSEvents batches changes beyond a single event loop turn.
    private readonly subscribeToChanges: typeof nativeWorkspaceWatch.subscribe | null =
      process.platform === 'darwin' ? null : nativeWorkspaceWatch.subscribe.bind(nativeWorkspaceWatch),
  ) {
    if (!isAbsolute(options.homePath) || !isAbsolute(options.gitPath)) throw new Error('Checkpoint Home and Git paths must be absolute')
    this.#maxFileBytes = options.maxFileBytes ?? 10 * MIB
    this.#maxItems = options.retention?.maxItems ?? DEFAULT_MAX_ITEMS
    this.#maxAge = options.retention?.maxAgeMs ?? DEFAULT_MAX_AGE
    this.#maxBytes = options.retention?.maxBytes ?? DEFAULT_MAX_BYTES
    this.#idle = options.retention?.idleMs ?? 2_000
    if (!Number.isSafeInteger(this.#maxFileBytes) || this.#maxFileBytes < 1 || this.#maxFileBytes > 64 * MIB
      || !Number.isSafeInteger(this.#maxItems) || this.#maxItems < 2 || this.#maxItems > 2000
      || !Number.isSafeInteger(this.#maxAge) || this.#maxAge < 1
      || !Number.isSafeInteger(this.#maxBytes) || this.#maxBytes < this.#maxFileBytes
      || !Number.isSafeInteger(this.#idle) || this.#idle < 1) throw new Error('Invalid checkpoint retention limits')
  }

  async #prepare(workspacePath: string, create: boolean): Promise<Omit<Repository, 'manifest' | 'gitDirectory'> | undefined> {
    if (!isAbsolute(workspacePath)) throw new Error('Checkpoint workspace path must be absolute')
    const workspace = await realpath(workspacePath)
    const info = await fileInfo(workspace)
    if (!info?.isDirectory()) throw new Error('Checkpoint workspace is not a directory')
    const home = await realpath(this.options.homePath)
    const location = relative(home, workspace)
    if (!isAbsolute(location) && location !== '..' && !location.startsWith('..' + sep)) throw new Error('Checkpoint workspace is inside private Desktop storage')
    const directory = join(home, 'checkpoints', digest(pathKey(workspace)), 'repo.git')
    if (create) await mkdir(directory, { recursive: true, mode: 0o700 })
    const canonical = await realpath(directory).catch(error => { if (!isMissing(error)) throw error })
    if (canonical === undefined && !create) return undefined
    if (!canonical || relative(directory, canonical)) throw new Error('Checkpoint storage is not an isolated directory')
    return { workspace, workspaceIdentity: `${info.dev}:${info.ino}`, home, directory, manifestPath: join(directory, 'manifest.json') }
  }

  async #open<T>(workspacePath: string, create: true, operation: (repository: Repository) => Promise<T>, signal?: AbortSignal): Promise<T>
  async #open<T>(workspacePath: string, create: false, operation: (repository: Repository) => Promise<T>, signal?: AbortSignal): Promise<T | undefined>
  async #open<T>(workspacePath: string, create: boolean, operation: (repository: Repository) => Promise<T>, signal?: AbortSignal): Promise<T | undefined> {
    const data = await this.#prepare(workspacePath, create)
    if (!data) return undefined
    const run = async (gitDirectory: string) => {
      signal?.throwIfAborted()
      if (!(await fileInfo(join(data.directory, 'config')))) {
        await writeFile(join(data.directory, '..', 'empty.gitconfig'), '', { mode: 0o600 })
        await runGit(this.options.gitPath, gitDirectory, data.workspace,
          ['init', '--bare', '--object-format=sha256', '--template=', gitDirectory], { init: true, signal, environment: this.options.getEnvironment?.() })
        await mkdir(join(data.directory, 'info'), { recursive: true, mode: 0o700 })
        await writeFile(join(data.directory, 'info', 'exclude'), PROTECTED_PATTERNS.join('\n') + '\n', { mode: 0o600 })
      }
      const info = await fileInfo(data.manifestPath)
      let manifest: Manifest = { version: 1, checkpoints: [] }
      if (info) {
        if (!info.isFile() || info.isSymbolicLink() || info.size > BigInt(MAX_MANIFEST_BYTES)) throw new Error('Invalid checkpoint manifest')
        manifest = JSON.parse(await readFile(data.manifestPath, 'utf8')) as Manifest
        if (manifest.version !== 1 || !Array.isArray(manifest.checkpoints)) throw new Error('Invalid checkpoint manifest')
        for (const checkpoint of manifest.checkpoints) validateCheckpoint(checkpoint)
        if (manifest.anchor) validateCheckpoint(manifest.anchor)
      }
      return operation({ ...data, gitDirectory, manifest })
    }
    return withFileLock(data.manifestPath, () => withGitDirectory(data.directory, run), { signal, waitMs: 8_000 })
  }

  #git(repository: Repository, args: string[], settings?: Parameters<typeof runGit>[4]): Promise<Buffer> {
    return runGit(this.options.gitPath, repository.gitDirectory, repository.workspace, args, { ...settings, environment: this.options.getEnvironment?.() })
  }

  #releaseWatch(key: string): void {
    const state = this.#watching.get(key)
    this.#watching.delete(key)
    this.#cache.delete(key)
    clearTimeout(state?.timer)
    state?.stop?.()
  }

  dispose(): void {
    for (const key of [...this.#watching.keys()]) this.#releaseWatch(key)
    for (const timer of this.#cleanup.values()) clearTimeout(timer)
    this.#cleanup.clear()
    this.#cache.clear()
  }

  #observe(repository: Repository): WatchState {
    const key = repository.directory
    let state = this.#watching.get(key)
    if (state && state.identity !== repository.workspaceIdentity) {
      this.#releaseWatch(key)
      state = undefined
    }
    if (!state) {
      const observation: WatchState = { identity: repository.workspaceIdentity, fullScanAt: 0, rescan: true, changes: new Set() }
      observation.stop = this.subscribeToChanges?.(repository.workspace, (event, filename) => {
        const path = process.platform === 'win32' ? filename?.replaceAll('\\', '/') : filename
        if (!path || /(?:^|\/)\.gitignore$/iu.test(path) || /\/\.git(?:_disabled)?$/iu.test(path)
          || observation.changes.size >= MAX_WATCH_CHANGES) {
          observation.rescan = true
          return
        }
        try { assertWorkspacePath(path) } catch { return }
        if (!observation.tree?.unchangedExclusion(path, event)) observation.changes.add(path)
      }, () => {
        observation.stop = undefined
        observation.rescan = true
      })
      state = observation
      if (this.#watching.size >= MAX_CACHED_WORKSPACES) this.#releaseWatch(this.#watching.keys().next().value!)
    } else this.#watching.delete(key)
    clearTimeout(state.timer)
    state.timer = setTimeout(() => this.#releaseWatch(key), WATCH_IDLE_MS).unref()
    this.#watching.set(key, state)
    return state
  }

  #remember(repository: Repository, tree: WorkspaceTree): void {
    this.#cache.delete(repository.directory)
    if (this.#cache.size >= MAX_CACHED_WORKSPACES) this.#cache.delete(this.#cache.keys().next().value!)
    this.#cache.set(repository.directory, { tree: tree.hash, entries: tree.entries })
  }

  async #changedSnapshot(repository: Repository, state: WatchState, signal?: AbortSignal): Promise<WorkspaceTree | undefined> {
    const prior = state.tree
    if (!state.stop || !prior || state.rescan || Date.now() - state.fullScanAt >= WATCH_REFRESH_MS) return
    const changes = [...state.changes]
    if (!changes.length) return prior
    if (changes.some(path => prior.isIgnored(path) || prior.isIgnored(path, true))) return
    const affected = changes
    const skipped = new Set(prior.skippedLargeFiles)
    let visited = prior.visited
    for (const path of affected) {
      const parent = path.slice(0, path.lastIndexOf('/') + 1)
      if (!prior.hasDirectory(parent) || prior.hasDirectory(path + '/')) return
      const info = await fileInfo(join(repository.workspace, ...path.split('/')))
      if (info?.isDirectory()) return
      if (info && !prior.entries.has(path) && !skipped.has(path) && ++visited > MAX_WORKSPACE_FILES) return
    }
    if (state.rescan || state.changes.size !== changes.length) return
    state.changes.clear()
    const difference = await snapshotFiles(repository.workspace, repository.directory, affected,
      prior.entries, this.#maxFileBytes, this.#maxBytes, signal)
    const entries = new Map(prior.entries)
    for (const path of affected) { entries.delete(path); skipped.delete(path) }
    for (const path of difference.skippedLargeFiles) skipped.add(path)
    for (const [path, entry] of difference.entries) entries.set(path, entry)
    let bytes = 0
    for (const item of entries.values()) bytes += Number(item.fingerprint.split(':')[2])
    if (bytes > this.#maxBytes) throw new Error('Workspace exceeds the checkpoint storage quota')
    const hash = sameEntries(prior.entries, entries) ? prior.hash : await writeGitTree(repository.directory, entries)
    return { ...prior, entries, hash, visited, skippedLargeFiles: [...skipped].sort() }
  }

  async #workingTree(repository: Repository, signal?: AbortSignal, forceFull = false): Promise<WorkspaceTree> {
    // Restore never authorizes writes from a watcher snapshot. The watcher
    // only accelerates background captures and always has a full-scan fallback.
    const watched = forceFull || !this.subscribeToChanges
      ? this.#watching.get(repository.directory) : this.#observe(repository)
    const observation = watched?.identity === repository.workspaceIdentity ? watched : undefined
    if (observation && !forceFull) {
      await flushChanges()
      signal?.throwIfAborted()
      const changed = await this.#changedSnapshot(repository, observation, signal).catch(error => {
        observation.rescan = true
        throw error
      })
      if (changed) {
        observation.tree = changed
        return changed
      }
    }
    if (observation) {
      observation.tree = undefined
      observation.rescan = false
      observation.changes.clear()
    }
    const privateRoots = process.platform === 'win32' ? [repository.home, windowsCheckpointScratchRoot()] : [repository.home]
    const { candidates, ignoredPaths, unchangedExclusion, isIgnored, visited, hasDirectory } = await collectWorkspace(repository.workspace, privateRoots, signal)
    const prior = repository.manifest.checkpoints[0]
    const cache = this.#cache.get(repository.directory)
    const known = prior && (cache?.tree === prior.treeHash ? cache.entries
      : await readFingerprints(repository.directory, prior.treeHash, () => this.#entries(repository, prior.treeHash, signal)))
    const scan = await snapshotFiles(repository.workspace, repository.directory, candidates,
      known || new Map<string, WorkspaceEntry>(), this.#maxFileBytes, this.#maxBytes, signal)
    const hash = prior && known && sameEntries(known, scan.entries)
      ? prior.treeHash : await writeGitTree(repository.directory, scan.entries)
    const tree = { ...scan, hash, ignoredPaths, unchangedExclusion, visited, hasDirectory, isIgnored }
    if (observation) {
      observation.tree = tree
      observation.fullScanAt = Date.now()
    }
    if (prior?.treeHash === hash) {
      this.#remember(repository, tree)
      if (!known) await writeFingerprints(repository.directory, hash, scan.entries)
    }
    return tree
  }

  async #entries(repository: Repository, tree: string, signal?: AbortSignal): Promise<Map<string, GitEntry>> {
    if (tree === EMPTY_TREE) return new Map()
    return parseEntries(await this.#git(repository, ['ls-tree', '-r', '-z', tree], { signal }))
  }

  async #statistics(repository: Repository, fromHash: string, toHash: string, allow?: ReadonlySet<string>, signal?: AbortSignal) {
    if (fromHash === toHash) return new Map<string, Pick<CheckpointFile, 'insertions' | 'deletions' | 'binary'>>()
    return parseStatistics(await this.#git(repository,
      ['--literal-pathspecs', 'diff', '--numstat', '-z', '--no-renames', '--no-ext-diff', '--no-textconv', fromHash, toHash, '--', ...(allow ?? [])], { signal }))
  }

  async #fileChanges(repository: Repository, fromHash: string, toHash: string, before: ReadonlyMap<string, GitEntry>,
    after: ReadonlyMap<string, GitEntry>, allow?: ReadonlySet<string>, signal?: AbortSignal): Promise<CheckpointFile[]> {
    const stats = await this.#statistics(repository, fromHash, toHash, allow, signal).catch(error => {
      // A large selection can exceed the OS command line limit. The exact
      // path filter below still applies when Git compares both complete trees.
      if (!allow?.size || (error?.code !== 'ENAMETOOLONG' && error?.code !== 'E2BIG')) throw error
      return this.#statistics(repository, fromHash, toHash, undefined, signal)
    })
    return Array.from(stats, ([path, numeric]) => {
      const status = before.has(path) ? after.has(path) ? 'modified' as const : 'deleted' as const : 'added' as const
      return { path, status, ...numeric }
    }).filter(file => !allow || allow.has(file.path))
  }

  async #record(repository: Repository, input: CaptureCheckpoint, tree: WorkspaceTree,
    stats: Checkpoint['stats'] | Promise<Checkpoint['stats']>, signal?: AbortSignal): Promise<Checkpoint> {
    assertCapture(input)
    const checkpointId = randomUUID()
    const timestamp = Date.now()
    const parentHash = repository.manifest.checkpoints[0]?.commitHash
    // One Git plumbing invocation commits the already-hashed tree and publishes
    // both shadow refs. Logical ancestry in the manifest allows independent GC.
    const message = JSON.stringify({ checkpointId, ...input, parentHash, timestamp })
    const stream = `commit refs/dsh/checkpoints/${checkpointId}\nmark :1\n`
      + `committer DSH Workspace Checkpoint <checkpoint@localhost> ${Math.floor(timestamp / 1000)} +0000\n`
      + `data ${Buffer.byteLength(message)}\n${message}\nM 040000 ${tree.hash} ""\n\nget-mark :1\n`
      + `reset refs/dsh/sessions/${digest(input.sessionId)}\nfrom :1\n\ndone\n`
    // The diff reader and fast-import both use the immutable object tree. Wait
    // for both before releasing the workspace lock, even if one fails.
    const [written, measured] = await Promise.allSettled([
      this.#git(repository, ['fast-import', '--quiet', '--force', '--done'], { input: stream, signal }), stats,
    ])
    const commitHash = written.status === 'fulfilled' ? written.value.toString('ascii').trim() : ''
    if (!VALID_OBJECT.test(commitHash) || measured.status === 'rejected') {
      await this.#restoreRefs(repository, checkpointId, input.sessionId)
      if (written.status === 'rejected') throw written.reason
      if (measured.status === 'rejected') throw measured.reason
      throw new Error('Invalid checkpoint commit hash')
    }
    const record: Checkpoint = { ...input, checkpointId, timestamp, parentHash, commitHash, treeHash: tree.hash,
      stats: measured.value, ignoredPaths: tree.ignoredPaths, skippedLargeFiles: tree.skippedLargeFiles }
    repository.manifest.checkpoints.unshift(record)
    try { await this.#writeManifest(repository) }
    catch (error) {
      repository.manifest.checkpoints.shift()
      await this.#restoreRefs(repository, checkpointId, input.sessionId)
      throw error
    }
    this.#remember(repository, tree)
    if (!parentHash) await writeFingerprints(repository.directory, tree.hash, tree.entries)
    this.#scheduleCleanup(repository)
    return record
  }

  async #restoreRefs(repository: Repository, checkpointId: string, sessionId: string): Promise<void> {
    const previous = repository.manifest.checkpoints.find(item => item.sessionId === sessionId)
    const sessionRef = 'refs/dsh/sessions/' + digest(sessionId)
    const input = `delete refs/dsh/checkpoints/${checkpointId}\n`
      + (previous ? `update ${sessionRef} ${previous.commitHash}\n` : `delete ${sessionRef}\n`)
    await this.#git(repository, ['update-ref', '--stdin'], { input })
  }

  async #writeManifest(repository: Repository): Promise<void> {
    const content = JSON.stringify(repository.manifest)
    if (Buffer.byteLength(content) > MAX_MANIFEST_BYTES) throw new Error('Checkpoint manifest exceeds its limit')
    await writeFileAtomic(repository.manifestPath, content, { mode: 0o600 })
  }

  #scheduleCleanup(repository: Repository): void {
    const key = repository.directory
    clearTimeout(this.#cleanup.get(key))
    const timer = setTimeout(() => {
      this.#cleanup.delete(key)
      void this.#open(repository.workspace, false, async state => {
        const cached = this.#cache.get(key)
        if (cached && state.manifest.checkpoints[0]?.treeHash === cached.tree) {
          await writeFingerprints(state.directory, cached.tree, cached.entries)
        }
        await this.#prune(state)
      }).catch(() => {})
    }, this.#idle).unref()
    this.#cleanup.set(key, timer)
  }

  async #objectBytes(repository: Repository): Promise<number> {
    const counts = (await this.#git(repository, ['count-objects', '-v'])).toString('ascii')
    return [...counts.matchAll(/^size(?:-pack)?: (\d+)$/gmu)].reduce((total, match) => total + Number(match[1]) * 1024, 0)
  }

  async #prune(repository: Repository): Promise<void> {
    const { checkpoints } = repository.manifest
    if (!checkpoints.length) return
    const maxAge = Date.now() - this.#maxAge
    const recent = checkpoints.filter((checkpoint, index) => index === 0 || (index < this.#maxItems && checkpoint.timestamp >= maxAge))
    const undo = recent.find(item => item.source === 'pre-restore')
    const protectedIds = new Set([recent[0]!.checkpointId, ...(undo ? [undo.checkpointId] : [])])
    const bytes = await this.#objectBytes(repository)
    const overQuota = bytes > this.#maxBytes
    const keepCount = overQuota ? Math.max(protectedIds.size, Math.floor(recent.length * this.#maxBytes / bytes)) : recent.length
    const retain = recent.filter((item, index) => index < keepCount || protectedIds.has(item.checkpointId))
    await this.#trim(repository, retain, true, overQuota)
    if (overQuota && (retain.length > protectedIds.size || repository.manifest.anchor)
      && await this.#objectBytes(repository) > this.#maxBytes) {
      // Bound idle work to two collections. Keep the current snapshot and its
      // recent undo even if those two needed trees alone exceed the disk budget.
      await this.#trim(repository, retain.filter(item => protectedIds.has(item.checkpointId)), false, true)
    }
  }

  async #trim(repository: Repository, retained: Checkpoint[], keepParent: boolean, collect: boolean): Promise<void> {
    const { checkpoints, anchor } = repository.manifest
    const oldest = retained.at(-1)!
    const previous = keepParent && [...checkpoints, ...(anchor ? [anchor] : [])].find(item => item.commitHash === oldest.parentHash)
    const ids = new Set([...retained, ...(previous ? [previous] : [])].map(item => item.checkpointId))
    const removed = [...checkpoints, ...(anchor ? [anchor] : [])].filter(item => !ids.has(item.checkpointId))
    if (retained.length !== checkpoints.length || removed.length) {
      repository.manifest = { version: 1, checkpoints: retained, anchor: previous || undefined }
      await this.#writeManifest(repository)
      const heads = new Map(retained.toReversed().map(item => [item.sessionId, item.commitHash]))
      const removedSessions = new Set(removed.map(item => item.sessionId))
      const refs = removed.map(item => `delete refs/dsh/checkpoints/${item.checkpointId}\n`)
        .concat(Array.from(removedSessions, id => heads.has(id) ? `update refs/dsh/sessions/${digest(id)} ${heads.get(id)}\n`
          : `delete refs/dsh/sessions/${digest(id)}\n`)).join('')
      if (refs) await this.#git(repository, ['update-ref', '--stdin'], { input: refs })
    }
    if (collect || removed.length) await this.#git(repository, ['gc', '--prune=now', '--quiet'])
  }

  async capture(workspacePath: string, input: CaptureCheckpoint, signal?: AbortSignal): Promise<Checkpoint | undefined> {
    assertCapture(input)
    return this.#open(workspacePath, true, async repository => {
      const tree = await this.#workingTree(repository, signal)
      const previous = repository.manifest.checkpoints[0]
      const prior = previous?.treeHash ?? EMPTY_TREE
      if (previous && prior === tree.hash && previous.ignoredPaths === tree.ignoredPaths
        && JSON.stringify(previous.skippedLargeFiles) === JSON.stringify(tree.skippedLargeFiles)) {
        if (input.source === 'post-turn' && input.turnId && previous.source === 'post-tool'
          && previous.sessionId === input.sessionId && previous.turnId === input.turnId) {
          const completed: Checkpoint = { ...previous, source: 'post-turn' }
          repository.manifest.checkpoints[0] = completed
          await this.#writeManifest(repository)
          return completed
        }
        return undefined
      }
      const base = repository.manifest.checkpoints.find(item => item.checkpointId === input.baseCheckpointId)
      const baseTree = base?.treeHash ?? prior
      if (!previous && tree.hash === EMPTY_TREE && input.source !== 'pre-turn' && input.source !== 'pre-tool') return undefined
      const statistics = this.#statistics(repository, baseTree, tree.hash, undefined, signal).then(rows => summarize(rows.values()))
      return this.#record(repository, { ...input, baseCheckpointId: base?.checkpointId }, tree, statistics, signal)
    }, signal)
  }

  async list(workspacePath: string, sessionId?: string, signal?: AbortSignal): Promise<Checkpoint[]> {
    const result = await this.#open(workspacePath, false, async repository => repository.manifest.checkpoints
      .filter(item => sessionId === undefined || item.sessionId === sessionId), signal)
    return result ?? []
  }

  async diff(workspacePath: string, checkpointId: string, options: CheckpointDiffOptions = {}, signal?: AbortSignal): Promise<CheckpointDiff> {
    if (options.path) assertWorkspacePath(options.path)
    const result = await this.#open(workspacePath, false, async repository => {
      const target = findCheckpoint(repository, checkpointId)
      const working = options.against === 'working' ? await this.#workingTree(repository, signal, true) : undefined
      const fromHash = working ? target.treeHash : comparisonBaseTree(repository.manifest, target, options.baseCheckpointId)
      const toHash = working?.hash ?? target.treeHash
      const before = await this.#entries(repository, fromHash, signal)
      const after = working?.entries ?? await this.#entries(repository, toHash, signal)
      const selection = options.path ? new Set([options.path]) : undefined
      const files = await this.#fileChanges(repository, fromHash, toHash, before, after, selection, signal)
      if (options.summariesOnly || files.length === 0) return { files, patch: '' }
      const patch = await this.#git(repository, ['--literal-pathspecs', 'diff', '--no-color', '--no-renames', '--no-ext-diff',
        '--no-textconv', fromHash, toHash, '--', ...(selection ?? [])], { signal, maxOutput: MAX_PATCH_BYTES, truncate: true })
      return { files, patch: patch.length < MAX_PATCH_BYTES ? patch.toString('utf8') : '' }
    }, signal)
    if (!result) throw new Error('Checkpoint is unavailable')
    return result
  }

  async #restorePlan(repository: Repository, checkpointId: string, paths?: string[], signal?: AbortSignal): Promise<RestorePlan> {
    const record = findCheckpoint(repository, checkpointId)
    const target = await this.#entries(repository, record.treeHash, signal)
    const current = await this.#workingTree(repository, signal, true)
    const chosen = paths ? new Set(paths.toSorted()) : undefined
    let baseEntries: Map<string, GitEntry> | undefined
    for (const path of chosen ?? []) {
      assertWorkspacePath(path)
      if (target.has(path) || current.entries.has(path)) continue
      // A deleted file in the turn diff is already restored when it is still absent.
      baseEntries ??= await this.#entries(repository, comparisonBaseTree(repository.manifest, record), signal)
      if (!baseEntries.has(path)) throw new Error('Selected path is not part of the checkpoint')
    }
    let files = await this.#fileChanges(repository, current.hash, record.treeHash, current.entries, target, chosen, signal)
    if (record.skippedLargeFiles.length) {
      // An uncaptured file is not evidence of absence. Protect its location
      // even when a file and directory have traded places since capture.
      const omitted = new Set(record.skippedLargeFiles.map(pathKey))
      const omittedParents = new Set<string>()
      for (const path of omitted) {
        for (let i = path.indexOf('/'); i !== -1; i = path.indexOf('/', i + 1)) omittedParents.add(path.slice(0, i))
      }
      files = files.filter(file => {
        if (file.status !== 'deleted') return true
        const path = pathKey(file.path)
        if (omitted.has(path) || omittedParents.has(path)) return false
        for (let i = path.indexOf('/'); i !== -1; i = path.indexOf('/', i + 1)) {
          if (omitted.has(path.slice(0, i))) return false
        }
        return true
      })
    }
    // The current scan uses today's ignore files. A newly visible workspace
    // file may already have existed when the target snapshot ignored it.
    if (files.some(file => file.status === 'deleted')) {
      const isIgnoreFile = (path: string) => pathKey(path.slice(path.lastIndexOf('/') + 1)) === '.gitignore'
      const ignoreFiles = new Map<string, string>()
      let rulesChanged = false
      for (const [path, entry] of target) {
        if (!isIgnoreFile(path)) continue
        ignoreFiles.set(pathKey(path), path)
        if (entry.id !== current.entries.get(path)?.id) rulesChanged = true
      }
      if (!rulesChanged) {
        for (const path of current.entries.keys()) {
          if (isIgnoreFile(path) && !target.has(path)) { rulesChanged = true; break }
        }
      }
      const legacy = record.ignoredPaths === undefined
      if (!legacy) {
        const excluded = excludedAtCapture(record.ignoredPaths!)
        files = files.filter(file => file.status !== 'deleted' || !excluded(pathKey(file.path)))
      } else {
        // A missing layer in an old tree could have ignored its own .gitignore.
        files = files.filter(file => {
          if (file.status !== 'deleted') return true
          let prefix = ''
          for (const part of file.path.split('/')) {
            if (!ignoreFiles.has(pathKey(prefix + '.gitignore'))) return false
            prefix += part + '/'
          }
          return true
        })
      }
      if ((rulesChanged || legacy) && ignoreFiles.size) {
        const needed = new Set<string>()
        for (const file of files) {
          if (file.status !== 'deleted') continue
          let prefix = ''
          for (const part of file.path.split('/')) {
            const path = ignoreFiles.get(pathKey(prefix + '.gitignore'))
            if (path) needed.add(path)
            prefix += part + '/'
          }
        }
        const paths = [...needed]
        const rules = snapshotIgnoreRules()
        const batchSize = Math.max(1, Math.floor(MAX_RESTORE_BATCH_BYTES / this.#maxFileBytes))
        for (let start = 0; start < paths.length; start += batchSize) {
          const batch = paths.slice(start, start + batchSize)
          const blobs = await this.#readBlobs(repository, target, batch, signal)
          for (const path of batch) rules.add(path, blobs.get(target.get(path)!.id)!)
        }
        files = files.filter(file => file.status !== 'deleted' || (!rules.isIgnored(file.path) && !(legacy && rules.isIgnored(file.path, true))))
      }
    }
    for (const { path } of files) {
      if (current.isIgnored(path)) throw new Error('An excluded path blocks checkpoint restore')
      await this.#checkedRestoreTarget(repository, path, current.entries.get(path), false)
    }
    const token = digest(JSON.stringify([repository.directory, current.hash, record.checkpointId, Array.from(chosen ?? []), !!chosen]))
    return { current, target, files, token }
  }

  async previewRestore(workspacePath: string, checkpointId: string, paths?: string[], signal?: AbortSignal): Promise<RestorePreview> {
    const result = await this.#open(workspacePath, false, async repository => {
      const { token, files } = await this.#restorePlan(repository, checkpointId, paths, signal)
      return { checkpointId, token, files }
    }, signal)
    if (!result) throw new Error('Checkpoint is unavailable')
    return result
  }

  async #checkedRestoreTarget(repository: Repository, path: string, expected: WorkspaceEntry | undefined, createParents: boolean): Promise<string> {
    const filename = await restoreTarget(repository.workspace, path, createParents)
    const current = await fileInfo(filename)
    if (expected ? !current?.isFile() || current.nlink !== 1n || fileFingerprint(current) !== expected.fingerprint : !!current) {
      throw new Error('The workspace changed or an excluded path blocks restore')
    }
    return filename
  }

  async #readBlobs(repository: Repository, entries: ReadonlyMap<string, GitEntry>, paths: readonly string[], signal?: AbortSignal): Promise<Map<string, Buffer>> {
    const ids = [...new Set(paths.map(path => entries.get(path)?.id).filter((id): id is string => id !== undefined))]
    if (!ids.length) return new Map()
    const response = await this.#git(repository, ['cat-file', '--batch'], {
      input: ids.join('\n') + '\n', signal, maxOutput: ids.length * (this.#maxFileBytes + 97),
    })
    return parseGitBatchBlobs(response, ids, this.#maxFileBytes)
  }

  async #apply(filename: string, data?: Buffer, entry?: GitEntry): Promise<void> {
    if (!entry || !data) { await unlink(filename); return }
    const info = await fileInfo(filename)
    const readWrite = info?.isFile() ? Number(info.mode & 0o666n) : 0o600
    const mode = entry.mode === '100755' ? readWrite | ((readWrite & 0o444) >> 2) : readWrite
    await writeFileAtomic(filename, data, { mode })
  }

  async restore(workspacePath: string, input: RestoreCheckpoints, signal?: AbortSignal): Promise<RestoreResult> {
    const origin = { sessionId: input.sessionId, turnId: input.turnId }
    assertCapture({ ...origin, source: 'pre-restore' })
    const result = await this.#open(workspacePath, false, async repository => {
      const plan = await this.#restorePlan(repository, input.checkpointId, input.paths, signal)
      if (input.token !== plan.token) throw new Error('The checkpoint restore preview is stale')
      if (!plan.files.length) throw new Error('No workspace changes to restore')
      input.beforeApply?.()
      const undoCheckpoint = await this.#record(repository, { ...origin, source: 'pre-restore' }, plan.current,
        { filesChanged: 0, insertions: 0, deletions: 0 }, signal)
      const applied: AppliedFile[] = []
      const observation = this.#watching.get(repository.directory)
      if (observation) observation.rescan = true
      const paths = plan.files.map(({ path }) => path)
      const batchSize = Math.max(1, Math.floor(MAX_RESTORE_BATCH_BYTES / this.#maxFileBytes))
      // All paths were checked before writing. Recheck each one immediately before replacement.
      try {
        for (let start = 0; start < paths.length; start += batchSize) {
          const batch = paths.slice(start, start + batchSize)
          const blobs = await this.#readBlobs(repository, plan.target, batch, signal)
          for (const path of batch) {
            const target = plan.target.get(path)
            input.beforeApply?.()
            const filename = await this.#checkedRestoreTarget(repository, path, plan.current.entries.get(path), !!target)
            input.beforeApply?.()
            signal?.throwIfAborted()
            await this.#apply(filename, target && blobs.get(target.id), target)
            // The write has succeeded even if its follow-up stat fails.
            const change: AppliedFile = { path }
            applied.push(change)
            const state = await fileInfo(filename)
            change.state = state ? fileFingerprint(state) : null
          }
        }
        const tree = await this.#workingTree(repository, undefined, true)
        // An editor may have saved an earlier file while the remaining batches were applied.
        for (const path of paths) {
          const actual = tree.entries.get(path)
          const expected = plan.target.get(path)
          if (actual?.id !== expected?.id || actual?.mode !== expected?.mode) {
            throw new Error('The workspace changed during checkpoint restore')
          }
        }
        const checkpoint = await this.#record(repository, { ...origin, source: 'restore' }, tree, summarize(plan.files))
        return { checkpoint, undoCheckpoint, files: plan.files }
      } catch (error) {
        // The final scan may have cached the restored files before the history
        // write failed. Compensation changes them again.
        if (observation) observation.rescan = true
        let incomplete = false
        applied.reverse()
        for (let start = 0; start < applied.length; start += batchSize) {
          const batch = applied.slice(start, start + batchSize)
          const backups = await this.#readBlobs(repository, plan.current.entries, batch.map(item => item.path)).catch(() => undefined)
          for (const { path, state } of batch) {
            try {
              const entry = plan.current.entries.get(path)
              // A corrupt object must not prevent compensation of the other
              // files in the batch.
              const data = entry && (backups ?? await this.#readBlobs(repository, plan.current.entries, [path])).get(entry.id)
              input.beforeApply?.()
              const filename = await restoreTarget(repository.workspace, path)
              const current = await fileInfo(filename)
              // The post-write stat may already describe an editor's subsequent
              // save. Verify that the bytes (or absence) still match our write.
              const written = plan.target.get(path)
              const fingerprint = current ? fileFingerprint(current) : null
              if (!!written !== !!current || (state !== undefined && state !== fingerprint)) {
                incomplete = true
                continue
              }
              if (written && current) {
                if (!current.isFile() || current.nlink !== 1n || current.size > BigInt(this.#maxFileBytes)) {
                  incomplete = true
                  continue
                }
                const bytes = await readWorkspaceFile(filename, current)
                const id = createHash('sha256').update(`blob ${bytes.length}\0`).update(bytes).digest('hex')
                if (id !== written.id) { incomplete = true; continue }
              }
              await this.#checkedRestoreTarget(repository, path, written && { ...written, fingerprint: fingerprint! }, false)
              input.beforeApply?.()
              await this.#apply(filename, data, entry)
            } catch { incomplete = true }
          }
        }
        if (incomplete) throw new Error('Restore was interrupted. Use the saved pre-restore checkpoint to undo remaining changes.', { cause: error })
        throw error
      }
    }, signal)
    if (!result) throw new Error('Checkpoint is unavailable')
    return result
  }
}

function summarize(files: Iterable<Pick<CheckpointFile, 'insertions' | 'deletions'>>): Checkpoint['stats'] {
  const stats = { filesChanged: 0, insertions: 0, deletions: 0 }
  for (const file of files) {
    stats.filesChanged++
    stats.insertions += file.insertions
    stats.deletions += file.deletions
  }
  return stats
}
