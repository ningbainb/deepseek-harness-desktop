import { randomUUID } from 'node:crypto'
import { link, lstat, mkdir, open, opendir, realpath, rename, rmdir, unlink } from 'node:fs/promises'
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import type { BigIntStats } from 'node:fs'
import type { DatabaseSync } from 'node:sqlite'
import { withMoveOwnership } from './organizer-ownership.ts'

const MAX_MOVES = 24
const MAX_SCAN = 1500
const MAX_PLANS = 32
const PLAN_LIFETIME = 15 * 60_000
const JOURNAL_LIMIT = 48 * 1024
const MOVE_ID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/u
const FILE_FOLDERS = new Map(Object.entries({
  Documents: ['pdf', 'txt', 'rtf', 'doc', 'docx', 'odt', 'epub'],
  Spreadsheets: ['csv', 'tsv', 'xls', 'xlsx', 'ods'],
  Presentations: ['ppt', 'pptx', 'odp'],
  Images: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'tif', 'tiff', 'heic', 'avif'],
  Media: ['mp3', 'flac', 'm4a', 'wav', 'mp4', 'mkv', 'mov', 'webm'],
  Archives: ['zip', '7z', 'rar', 'tar', 'gz'],
}).flatMap(([folder, extensions]) => extensions.map(extension => [`.${extension}`, folder])))

export interface OrganizeScope {
  root: string
  principalId: string
  workspaceId: string
  sessionId: string
}

interface Move {
  name: string
  revision: string
  destinationIdentity?: string
}

interface LegacyJournal {
  version: 1
  root: string
  principalId: string
  workspaceId: string
  folder: string
  moves: Move[]
}

interface DirectoryIdentity {
  rootIdentity: string
  folderIdentity: string
}

interface CurrentJournal extends Omit<LegacyJournal, 'version'>, DirectoryIdentity {
  version: 2
  id: string
  sessionId: string
  tracksOwnership?: true
}

type Journal = LegacyJournal | CurrentJournal
type Directory = DirectoryIdentity & { root: string; path: string }
type PublicMove = { from: string; to: string }

interface Plan {
  journal: CurrentJournal
  expires: number
  rolledBack?: boolean
}

type Side = 'original' | 'organized'
type Placement = Side | 'both'
type MovePlacement = { move: Move; initial: Placement }

class IncompleteMoveError extends Error {
  readonly pending: number
  constructor(id: string, pending: number, cause: unknown) {
    super(`Some file moves need recovery. Use fs_undo_organize with journal ID ${id}.`, { cause })
    this.pending = pending
  }
}

function nameAllowed(name: string): boolean {
  return name.length > 0 && name.length <= 220 && !name.startsWith('.') && !/[. ]$/u.test(name)
    && !/[<>:"/\\|?*\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(name)
    && !/^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/iu.test(name)
}

function folderPath(folder: string): string[] {
  const parts = folder.split(/[\\/]/u).filter(part => part !== '.' && part !== '')
  if (!folder || /^[\\/]/u.test(folder) || folder.length > 768 || parts.length > 12 || !parts.every(nameAllowed)) {
    throw new Error('Choose a relative folder path inside the current workspace.')
  }
  return parts
}

function category(name: string): string | undefined {
  return nameAllowed(name) ? FILE_FOLDERS.get(extname(name).toLowerCase()) : undefined
}

async function inspect(path: string): Promise<BigIntStats | undefined> {
  try { return await lstat(path, { bigint: true }) } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    return undefined
  }
}

function snapshot(stat: BigIntStats): string {
  return `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}`
}

function directoryIdentity(stat: BigIntStats): string {
  return `${stat.dev}:${stat.ino}:${stat.birthtimeNs}`
}

function moveSlot(base: Directory, move: Move): string {
  const [dev, ino] = move.revision.split(':')
  return `${base.folderIdentity}/${dev}:${ino}`
}

function moveOwner(db: DatabaseSync, slot: string): string | undefined {
  const row = db.prepare('SELECT journal FROM owners WHERE slot = ?').get(slot)
  if (!row) return
  if (typeof row.journal !== 'string' || !MOVE_ID.test(row.journal)) throw new Error('Invalid file move ownership.')
  return row.journal
}

async function pendingPlacement(db: DatabaseSync, id: string, journal: Journal, base: Directory, move: Move) {
  const owner = moveOwner(db, moveSlot(base, move))
  if (owner && owner !== id) return 'original'
  const initial = await placement(base, move, 'inspectUndo')
  // Older journals predate this index. Their order cannot be reconstructed
  // when both operations took place before the upgrade.
  if (!owner && journal.version === 2 && journal.tracksOwnership && initial !== 'original') {
    throw new Error('File move ownership is unavailable.')
  }
  return initial
}

function contains(parent: string, child: string): boolean {
  const path = relative(parent, child)
  return path !== '..' && !path.startsWith(`..${sep}`) && !isAbsolute(path)
}

async function directDirectory(path: string): Promise<BigIntStats> {
  const stat = await inspect(path)
  if (!stat?.isDirectory() || !stat.ino || relative(path, await realpath(path)) !== '') {
    throw new Error('The selected directory is unavailable or is a link.')
  }
  return stat
}

async function verifyDirectory({ root, path, rootIdentity, folderIdentity }: Directory): Promise<void> {
  if (directoryIdentity(await directDirectory(root)) !== rootIdentity
    || path !== root && directoryIdentity(await directDirectory(path)) !== folderIdentity) {
    throw new Error('The registered workspace or selected directory changed.')
  }
}

async function syncDirectory(path: string): Promise<void> {
  // Windows does not expose directory fsync through Node's filesystem API.
  if (process.platform === 'win32') return
  const handle = await open(path, 'r')
  try { await handle.sync() } finally { await handle.close() }
}

function movePaths(base: string, move: Move) {
  const directory = join(base, category(move.name)!)
  return { directory, original: join(base, move.name), organized: join(directory, move.name) }
}

async function placement(base: Directory, move: Move, purpose: 'change' | 'inspectUndo' = 'change'): Promise<Placement> {
  await verifyDirectory(base)
  const paths = movePaths(base.path, move)
  const original = await inspect(paths.original)
  // A single-link file with the recorded identity is already back, even if edited.
  // Leave it and any new occupant of the category path untouched.
  if (purpose === 'inspectUndo' && original?.isFile() && original.nlink === 1n
    && move.revision.startsWith(`${original.dev}:${original.ino}:`)) return 'original'
  const folder = await inspect(paths.directory)
  const identity = folder && directoryIdentity(await directDirectory(paths.directory))
  if (move.destinationIdentity && identity !== move.destinationIdentity && (folder || purpose === 'change')) {
    throw new Error(`A destination directory changed: ${move.name}`)
  }
  const organized = folder ? await inspect(paths.organized) : undefined
  for (const file of [original, organized]) {
    if (file && (!file.isFile() || snapshot(file) !== move.revision)) {
      throw new Error(`A file changed or its destination is occupied: ${move.name}`)
    }
  }
  const expectedLinks = original && organized ? 2n : 1n
  if (!(original || organized) || [original, organized].some(file => file && file.nlink !== expectedLinks)) {
    throw new Error(`A file changed or is no longer available: ${move.name}`)
  }
  return original ? (organized ? 'both' : 'original') : 'organized'
}

async function setPlacement(
  base: Directory, move: Move, desired: Placement, check: () => void, changed = () => {}, initial?: Placement,
): Promise<void> {
  const current = await placement(base, move)
  if (initial && current !== initial) throw new Error(`A file changed during the move: ${move.name}`)
  if (current === desired) return
  const paths = movePaths(base.path, move)
  if (current !== 'both') {
    check()
    if (await placement(base, move) !== current) throw new Error(`A file changed during the move: ${move.name}`)
    // A same-filesystem hard link never replaces an existing destination and does not copy the file.
    await link(paths[current], paths[current === 'original' ? 'organized' : 'original'])
    changed()
  }
  const [kept, removed] = desired === 'organized' ? [paths.directory, base.path] : [base.path, paths.directory]
  if (desired !== 'both') {
    await syncDirectory(kept)
    check()
  }
  if (await placement(base, move) !== 'both') throw new Error(`A file changed during the move: ${move.name}`)
  if (desired === 'both') return
  await unlink(paths[desired === 'organized' ? 'original' : 'organized'])
  changed()
  await syncDirectory(removed)
}

function matches(journal: Journal, scope: OrganizeScope): boolean {
  return journal.principalId === scope.principalId && journal.workspaceId === scope.workspaceId
    && isAbsolute(journal.root) && relative(journal.root, scope.root) === ''
}

function publicMoveList(journal: Pick<Journal, 'folder' | 'moves'>): PublicMove[] {
  const prefix = journal.folder === '.' ? '' : `${journal.folder}/`
  return journal.moves.map(({ name }) => ({ from: `${prefix}${name}`, to: `${prefix}${category(name)}/${name}` }))
}

function previewTrees({ folder, moves }: Pick<Journal, 'folder' | 'moves'>) {
  const groups = new Map<string, string[]>()
  for (const { name } of moves) {
    const group = category(name)!
    const names = groups.get(group) ?? []
    names.push(name)
    groups.set(group, names)
  }
  const branch = (last: boolean) => last ? '└── ' : '├── '
  const label = (name: string) => name.replace(/[\u0085\u2028\u2029]/gu, char => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`)
  const beforeTree = [label(folder), ...moves.map(({ name }, index) => branch(index === moves.length - 1) + label(name))]
  const afterTree = [label(folder), ...[...groups.keys()].sort().flatMap((group, index) => {
    const last = index === groups.size - 1
    const names = groups.get(group)!
    return [branch(last) + group, ...names.map((name, i) => (last ? '    ' : '│   ') + branch(i === names.length - 1) + label(name))]
  })]
  return { beforeTree: beforeTree.join('\n'), afterTree: afterTree.join('\n') }
}

function publicPreview(journal: Journal) {
  return { moves: publicMoveList(journal), ...previewTrees(journal) }
}

function isDirectoryIdentity(value: unknown): value is string {
  return typeof value === 'string' && /^\d+:\d+:-?\d+$/u.test(value)
}

function validJournal(value: unknown): value is Journal {
  if (!value || typeof value !== 'object') return false
  const journal = value as Journal
  return (journal.version === 1 || journal.version === 2 && (journal.tracksOwnership === undefined || journal.tracksOwnership === true)
    && typeof journal.id === 'string' && MOVE_ID.test(journal.id)
    && typeof journal.sessionId === 'string' && isDirectoryIdentity(journal.rootIdentity)
    && isDirectoryIdentity(journal.folderIdentity))
    && typeof journal.root === 'string' && typeof journal.principalId === 'string'
    && typeof journal.workspaceId === 'string' && typeof journal.folder === 'string' && Array.isArray(journal.moves)
    && journal.moves.length > 0 && journal.moves.length <= MAX_MOVES
    && journal.moves.every(move => move && typeof move.name === 'string' && category(move.name)
      && typeof move.revision === 'string' && /^\d+:\d+:\d+:-?\d+$/u.test(move.revision)
      && (move.destinationIdentity === undefined || isDirectoryIdentity(move.destinationIdentity)))
    && new Set(journal.moves.map(move => move.name)).size === journal.moves.length
}

export class FileOrganizer {
  private readonly plans = new Map<string, Plan>()
  private readonly activeRoots = new Set<string>()

  private readonly profileRoot: string
  constructor(profileRoot: string) {
    this.profileRoot = profileRoot
  }

  private async directory(root: string, folder: string, journal?: Journal): Promise<Directory> {
    if (!isAbsolute(root)) throw new Error('An absolute workspace root is required.')
    const rootIdentity = directoryIdentity(await directDirectory(root))
    const profile = await realpath(this.profileRoot)
    let base = root
    let folderIdentity = rootIdentity
    for (const part of folderPath(folder)) {
      base = join(base, part)
      folderIdentity = directoryIdentity(await directDirectory(base))
    }
    if (contains(profile, base) || Array.from(FILE_FOLDERS.values()).some(folderName => contains(join(base, folderName), profile))) {
      throw new Error('The application profile cannot be organized.')
    }
    if (journal?.version === 2 && (journal.rootIdentity !== rootIdentity || journal.folderIdentity !== folderIdentity)) {
      throw new Error('The registered workspace or selected directory changed.')
    }
    return { root, path: base, rootIdentity, folderIdentity }
  }

  async plan(scope: OrganizeScope, folder: string, signal?: AbortSignal) {
    signal?.throwIfAborted()
    const parts = folderPath(folder)
    const base = await this.directory(scope.root, folder)
    const id = randomUUID()
    const journal: CurrentJournal = {
      version: 2, id, tracksOwnership: true, root: scope.root, principalId: scope.principalId, workspaceId: scope.workspaceId,
      sessionId: scope.sessionId, rootIdentity: base.rootIdentity, folderIdentity: base.folderIdentity,
      folder: parts.join('/') || '.', moves: [],
    }
    let scanned = 0
    let skipped = 0
    let limited = false
    for await (const entry of await opendir(base.path)) {
      signal?.throwIfAborted()
      if (++scanned > MAX_SCAN || journal.moves.length >= MAX_MOVES) {
        limited = true
        break
      }
      if (!entry.isFile() || !category(entry.name)) continue
      const file = await inspect(join(base.path, entry.name))
      if (!file?.isFile() || file.ino === 0n || file.nlink !== 1n) {
        skipped++
        continue
      }
      const move = { name: entry.name, revision: snapshot(file) }
      const target = movePaths(base.path, move)
      const destination = await inspect(target.directory)
      if (destination && (!destination.isDirectory() || relative(target.directory, await realpath(target.directory)) !== ''
        || await inspect(target.organized))) {
        skipped++
        continue
      }
      journal.moves.push(destination ? { ...move, destinationIdentity: directoryIdentity(destination) } : move)
    }
    signal?.throwIfAborted()
    await verifyDirectory(base)
    signal?.throwIfAborted()
    journal.moves.sort((a, b) => a.name.localeCompare(b.name))
    const result = { ...publicPreview(journal), skipped, limited, untrustedFileNames: true }
    if (!journal.moves.length) return result
    const now = Date.now()
    for (const [id, plan] of this.plans) {
      if (plan.expires <= now || this.plans.size >= MAX_PLANS) this.plans.delete(id)
    }
    this.plans.set(id, { journal, expires: now + PLAN_LIFETIME })
    return { id, ...result }
  }

  private preview(scope: OrganizeScope, id: string): Plan {
    const plan = this.plans.get(id)
    if (!plan || plan.expires <= Date.now() || plan.journal.sessionId !== scope.sessionId || !matches(plan.journal, scope)) {
      throw new Error('This file organization preview is unavailable. Create a new preview.')
    }
    return plan
  }

  approvalPreview(scope: OrganizeScope, id: string) {
    return publicPreview(this.preview(scope, id).journal)
  }

  previewMoves(scope: OrganizeScope, id: string) {
    return publicMoveList(this.preview(scope, id).journal)
  }

  previewTrees(scope: OrganizeScope, id: string) {
    return previewTrees(this.preview(scope, id).journal)
  }

  private async journalPath(id: string, create: boolean): Promise<string> {
    if (!MOVE_ID.test(id)) throw new Error('This file move journal is unavailable.')
    const root = await realpath(this.profileRoot)
    const directory = join(root, 'move_journal')
    if (create && !await inspect(directory)) {
      try { await mkdir(directory, { mode: 0o700 }) } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      }
      await syncDirectory(root)
    }
    if (!await inspect(directory)) throw new Error('This file move journal is unavailable.')
    await directDirectory(directory)
    return join(directory, `${id}.json`)
  }

  private async readJournal(path: string, scope: OrganizeScope, id: string): Promise<Journal> {
    const before = await inspect(path)
    if (!before?.isFile() || before.nlink !== 1n || before.size > JOURNAL_LIMIT) {
      throw new Error('This file move journal is unavailable.')
    }
    const handle = await open(path, 'r')
    try {
      if (snapshot(await handle.stat({ bigint: true })) !== snapshot(before)) {
        throw new Error('This file move journal is unavailable.')
      }
      const bytes = Buffer.alloc(Number(before.size) + 1)
      let position = 0
      while (position < bytes.length) {
        const { bytesRead } = await handle.read(bytes, position, bytes.length - position, position)
        if (!bytesRead) break
        position += bytesRead
      }
      if (position !== Number(before.size) || snapshot(await handle.stat({ bigint: true })) !== snapshot(before)) {
        throw new Error('The file move journal changed while it was being read.')
      }
      const journal: unknown = JSON.parse(bytes.subarray(0, position).toString('utf8'))
      if (!validJournal(journal) || !matches(journal, scope) || journal.version === 2 && journal.id !== id) {
        throw new Error('This file move journal is unavailable.')
      }
      return journal
    } finally { await handle.close() }
  }

  private async persistJournal(scope: OrganizeScope, plan: Plan): Promise<string> {
    const { journal } = plan
    const path = await this.journalPath(journal.id, true)
    const content = JSON.stringify(journal)
    if (Buffer.byteLength(content) > JOURNAL_LIMIT) throw new Error('This file move journal is too large.')
    if (await inspect(path)) {
      const previous = await this.readJournal(path, scope, journal.id)
      if (JSON.stringify(previous) !== content) throw new Error('This file move journal is unavailable.')
      if (await this.isRestored(path)) {
        // Only the same unfinished preview can retry its own completed rollback.
        if (!plan.rolledBack) throw new Error('This file move journal is unavailable.')
        await unlink(`${path}.restored`)
        plan.rolledBack = false
      }
    } else {
      // A single exclusive staging path reserves this journal ID until the complete record is published.
      const staged = `${path}.pending`
      const handle = await open(staged, 'wx', 0o600)
      try {
        try {
          await handle.writeFile(content)
          await handle.sync()
        } finally { await handle.close() }
        if (await inspect(path)) throw new Error('This file move journal is unavailable.')
        await rename(staged, path)
      } catch (error) {
        try { await unlink(staged) } catch { /* A staging file cannot authorize any move. */ }
        throw error
      }
    }
    await syncDirectory(dirname(path))
    return path
  }

  private async isRestored(path: string): Promise<boolean> {
    const marker = await inspect(`${path}.restored`)
    if (!marker) return false
    if (!marker.isFile() || marker.size !== 0n || marker.nlink !== 1n) {
      throw new Error('This file move journal is unavailable.')
    }
    return true
  }

  private async markRestored(path: string): Promise<void> {
    const handle = await open(`${path}.restored`, 'wx', 0o600)
    try { await handle.sync() } finally { await handle.close() }
    await syncDirectory(dirname(path))
  }

  async undoMoves(scope: OrganizeScope, id: string) {
    return this.pendingUndoMoves(scope, id)
  }

  async pendingUndoMoves(scope: OrganizeScope, id: string, signal?: AbortSignal) {
    return this.withJournal<PublicMove[]>(scope, id, () => [], async (_path, journal, db) => {
      const base = await this.directory(scope.root, journal.folder, journal)
      const pending: Move[] = []
      for (const move of journal.moves) {
        signal?.throwIfAborted()
        if (await pendingPlacement(db, id, journal, base, move) !== 'original') pending.push(move)
      }
      return publicMoveList({ ...journal, moves: pending })
    })
  }

  private async withJournal<T>(scope: OrganizeScope, id: string, finished: () => T,
    run: (path: string, journal: Journal, db: DatabaseSync) => Promise<T>) {
    return this.transaction(scope.root, async () => {
      const path = await this.journalPath(id, false)
      const journal = await this.readJournal(path, scope, id)
      if (await this.isRestored(path)) return finished()
      return withMoveOwnership(path, async db => await this.isRestored(path) ? finished() : run(path, journal, db))
    })
  }

  private async transaction<T>(root: string, run: () => Promise<T>): Promise<T> {
    const path = resolve(root)
    const key = process.platform === 'win32' ? path.toLowerCase() : path
    if (this.activeRoots.has(key)) throw new Error('Another file organization action is running in this workspace.')
    this.activeRoots.add(key)
    try { return await run() } finally { this.activeRoots.delete(key) }
  }

  private async change(base: Directory, items: MovePlacement[], target: Side, id: string, check: () => void) {
    const touched = new Set<MovePlacement>()
    try {
      for (const item of items) {
        if (item.initial === target) continue
        check()
        await setPlacement(base, item.move, target, check, () => { touched.add(item) }, item.initial)
      }
      check()
    } catch (error) {
      let pending = 0
      // A revoked or cancelled request can roll back only the file placements it already changed.
      for (const item of Array.from(touched).reverse()) {
        try { await setPlacement(base, item.move, item.initial, () => {}) } catch { pending++ }
      }
      if (pending) throw new IncompleteMoveError(id, pending, error)
      throw error
    }
    return touched.size
  }

  async apply(scope: OrganizeScope, id: string, check: () => void) {
    return this.transaction(scope.root, async () => {
      const plan = this.preview(scope, id)
      const { journal } = plan
      return withMoveOwnership(await this.journalPath(id, true), async db => {
        const base = await this.directory(scope.root, journal.folder, journal)
        for (const move of journal.moves) {
          if (await placement(base, move) !== 'original') throw new Error(`A file changed after preview: ${move.name}`)
        }
        check()
        const path = await this.persistJournal(scope, plan)
        const folders = new Set(journal.moves.map(move => movePaths(base.path, move).directory))
        const created = new Map<string, string>()
        try {
          db.exec('BEGIN IMMEDIATE')
          try {
            const claim = db.prepare('INSERT INTO owners (slot, journal) VALUES (?, ?) ON CONFLICT(slot) DO UPDATE SET journal = excluded.journal')
            for (const move of journal.moves) {
              const slot = moveSlot(base, move)
              moveOwner(db, slot)
              claim.run(slot, id)
            }
            db.exec('COMMIT')
          } catch (error) {
            db.exec('ROLLBACK')
            throw error
          }
          for (const folder of folders) {
            if (!await inspect(folder)) {
              check()
              await verifyDirectory(base)
              await mkdir(folder)
              created.set(folder, directoryIdentity(await directDirectory(folder)))
              await syncDirectory(base.path)
            }
            await directDirectory(folder)
          }
          const moved = await this.change(base, journal.moves.map(move => ({ move, initial: 'original' })), 'organized', id, check)
          this.plans.delete(id)
          return { id, moved }
        } catch (error) {
          for (const [folder, identity] of created) {
            try {
              await verifyDirectory(base)
              if (directoryIdentity(await directDirectory(folder)) === identity) await rmdir(folder)
            } catch { /* Keep any nonempty or unavailable folder. */ }
          }
          if (error instanceof IncompleteMoveError) {
            this.plans.delete(id)
            return { id, moved: error.pending, recoveryRequired: true as const }
          }
          await this.markRestored(path)
          plan.rolledBack = true
          throw error
        }
      })
    })
  }

  async undo(scope: OrganizeScope, id: string, check: () => void, expectedMoves?: readonly PublicMove[]) {
    return this.withJournal(scope, id, () => {
      check()
      this.plans.delete(id)
      return { id, restored: 0 }
    }, async (path, journal, db) => {
      check()
      const base = await this.directory(scope.root, journal.folder, journal)
      const items: MovePlacement[] = []
      for (const move of journal.moves) {
        const initial = await pendingPlacement(db, id, journal, base, move)
        if (initial !== 'original') items.push({ move, initial })
      }
      if (expectedMoves && items.length) {
        const moves = publicMoveList({ folder: journal.folder, moves: items.map(item => item.move) })
        if (moves.length !== expectedMoves.length || moves.some((move, i) => move.from !== expectedMoves[i]?.from || move.to !== expectedMoves[i]?.to)) {
          throw new Error('The pending file moves changed after confirmation.')
        }
      }
      const restored = await this.change(base, items, 'original', id, check)
      await this.markRestored(path)
      this.plans.delete(id)
      return { id, restored }
    })
  }
}
