import { createHash, randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { isAbsolute, join, relative } from 'node:path'
import { containedPath, readContained, replaceContained, type Snapshot } from './files.ts'
import { CLI_TARGETS, McpSyncError, isServerName, planInsertion, readPortableServer, type CliTarget, type PortableServer } from './formats.ts'

const JOURNAL_DIRECTORY = 'cross-cli-mcp'
const ACTIVE = [JOURNAL_DIRECTORY, 'active.json'] as const
const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/u
const SHA256 = /^[0-9a-f]{64}$/u
const DEFAULT_OPEN = ['.config', 'opencode', 'opencode.json'] as const

type TargetPosition = { target: CliTarget; jsonc?: true }
type FilePreview = { target: CliTarget; path: string }
type CheckAuthority = (target?: CliTarget) => void

interface FileJournal extends TargetPosition {
  pathId: string
  before: string | null
  after: string
  offset: number
  length: number
}

interface Journal {
  schema: 1
  id: string
  files: FileJournal[]
}

type Edit = { record: FileJournal; before: Snapshot; after: Buffer }
export type SyncPlan = Readonly<{
  preview: Readonly<PortableServer & { source: CliTarget; files: readonly Readonly<FilePreview>[] }>
}>

export type RollbackPlan = Readonly<{
  transactionId: string
  files: readonly Readonly<FilePreview>[]
}>

function digest(bytes?: Buffer): string | null {
  return bytes === undefined ? null : createHash('sha256').update(bytes).digest('hex')
}

function pathId(path: string): string {
  return createHash('sha256').update(process.platform === 'win32' ? path.toLowerCase() : path).digest('hex')
}

function asText({ bytes }: Snapshot): string | undefined {
  if (bytes === undefined) return
  try { return new TextDecoder('utf-8', { ignoreBOM: true, fatal: true }).decode(bytes) }
  catch { throw new McpSyncError('unsupported-config') }
}

function isCliTarget(value: unknown): value is CliTarget {
  return typeof value === 'string' && (CLI_TARGETS as readonly string[]).includes(value)
}

function checkedTargets(source: CliTarget, targets: readonly CliTarget[]) {
  if (!isCliTarget(source) || !Array.isArray(targets) || targets.length < 1 || targets.length > 2
    || targets.some(target => !isCliTarget(target) || target === source) || new Set(targets).size !== targets.length) {
    throw new McpSyncError('invalid-selection')
  }
  return targets
}

function validateJournal(bytes: Buffer | undefined): Journal | undefined {
  if (!bytes) return
  const fail = () => new McpSyncError('journal-unavailable')
  if (bytes.length > 8192) throw fail()
  let journal: Journal
  try { journal = JSON.parse(bytes.toString('utf8')) as Journal }
  catch { throw fail() }
  if (!journal || journal.schema !== 1 || typeof journal.id !== 'string' || !UUID.test(journal.id) || !Array.isArray(journal.files)
    || journal.files.length < 1 || journal.files.length > 2
    || journal.files.some(file => !file || !isCliTarget(file.target)
      || file.jsonc !== undefined && (file.target !== 'opencode' || file.jsonc !== true)
      || typeof file.pathId !== 'string' || !SHA256.test(file.pathId)
      || file.before !== null && (typeof file.before !== 'string' || !SHA256.test(file.before))
      || typeof file.after !== 'string' || !SHA256.test(file.after)
      || !Number.isSafeInteger(file.offset) || file.offset < 0
      || !Number.isSafeInteger(file.length) || file.length < 1 || file.length > 2048)
    || new Set(journal.files.map(file => file.target)).size !== journal.files.length) throw fail()
  return journal
}

function unchanged(a: Snapshot, b: Snapshot): boolean {
  return a.path === b.path && a.version === b.version && digest(a.bytes) === digest(b.bytes)
}

function userConfigPath(home: string, target: CliTarget): readonly string[] {
  const withinHome = (value: string | undefined, fallback: readonly string[]) => {
    if (!value) return fallback
    if (!isAbsolute(value)) throw new McpSyncError('unsafe-path')
    const path = relative(home, value)
    const parts = path ? path.split(/[\\/]/u) : []
    if (isAbsolute(path) || parts.some(part => !part || part === '.' || part === '..' || /[:\u0000-\u001f\u007f]/u.test(part))) {
      throw new McpSyncError('unsafe-path')
    }
    return parts
  }
  if (target === 'claude-code') return [...withinHome(process.env.CLAUDE_CONFIG_DIR, []), '.claude.json']
  if (target === 'codex') return [...withinHome(process.env.CODEX_HOME, ['.codex']), 'config.toml']
  // A custom override may silently take precedence over either default file.
  if (Object.hasOwn(process.env, 'OPENCODE_CONFIG') || Object.hasOwn(process.env, 'OPENCODE_CONFIG_CONTENT')) {
    throw new McpSyncError('unsupported-config')
  }
  const xdg = withinHome(process.env.XDG_CONFIG_HOME, ['.config'])
  return [...withinHome(process.env.OPENCODE_CONFIG_DIR, [...xdg, 'opencode']), 'opencode.json']
}

export class McpSync {
  readonly #plans = new WeakMap<SyncPlan, { source: TargetPosition; sourceState: Snapshot; edits: Edit[]; noOps: Array<{ position: TargetPosition; state: Snapshot }> }>()
  readonly #rollbacks = new WeakMap<RollbackPlan, { journal: Journal; saved: Snapshot }>()
  #running = false

  constructor(
    readonly home: string,
    readonly state: string,
    readonly configPath: (target: CliTarget) => readonly string[] = target => ({
      'claude-code': ['.claude.json'], codex: ['.codex', 'config.toml'], opencode: DEFAULT_OPEN,
    })[target],
  ) {}

  static desktop(): McpSync {
    const home = homedir()
    return new McpSync(home, process.env.DSH_HOME ?? join(home, '.dsh'), target => userConfigPath(home, target))
  }

  #components({ target, jsonc }: TargetPosition): readonly string[] {
    const components = this.configPath(target)
    return jsonc ? [...components.slice(0, -1), 'opencode.jsonc'] : components
  }

  async #read(position: TargetPosition): Promise<Snapshot> {
    return readContained(this.home, this.#components(position))
  }

  async #select(target: CliTarget): Promise<{ position: TargetPosition; state: Snapshot }> {
    const position: TargetPosition = { target }
    const state = await this.#read(position)
    if (target !== 'opencode') return { position, state }
    const jsonc: TargetPosition = { target, jsonc: true }
    const commented = await this.#read(jsonc)
    if (state.bytes && commented.bytes) throw new McpSyncError('ambiguous-config')
    return commented.bytes ? { position: jsonc, state: commented } : { position, state }
  }

  async prepare(source: CliTarget, name: string, targets: readonly CliTarget[]): Promise<SyncPlan> {
    checkedTargets(source, targets)
    if (!isServerName(name)) throw new McpSyncError('invalid-selection')
    const sourceFile = await this.#select(source)
    const original = asText(sourceFile.state)
    if (original === undefined) throw new McpSyncError('entry-not-portable')
    const server = readPortableServer(original, source, name, sourceFile.position.jsonc === true)
    const edits: Edit[] = []
    const noOps: Array<{ position: TargetPosition; state: Snapshot }> = []
    for (const target of targets) {
      const { position, state } = await this.#select(target)
      const text = asText(state)
      const insertion = planInsertion(text, target, server, position.jsonc === true)
      if (!insertion) { noOps.push({ position, state }); continue }
      const offset = Buffer.byteLength(text?.slice(0, insertion.offset) ?? '')
      const insert = Buffer.from(insertion.text)
      const after = Buffer.concat([state.bytes?.subarray(0, offset) ?? Buffer.alloc(0), insert, state.bytes?.subarray(offset) ?? Buffer.alloc(0)])
      edits.push({ before: state, after, record: {
        ...position, pathId: pathId(state.path), before: digest(state.bytes), after: digest(after)!, offset, length: insert.length,
      } })
    }
    const paths = [sourceFile.state.path, ...edits.map(({ before }) => before.path), ...noOps.map(({ state }) => state.path)]
    if (new Set(paths.map(path => process.platform === 'win32' ? path.toLowerCase() : path)).size !== paths.length) {
      throw new McpSyncError('unsafe-path')
    }
    const plan: SyncPlan = Object.freeze({ preview: Object.freeze({
      source, ...server, files: Object.freeze(edits.map(({ record, before }) => Object.freeze({ target: record.target, path: before.path }))),
    }) })
    this.#plans.set(plan, { source: sourceFile.position, sourceState: sourceFile.state, edits, noOps })
    return plan
  }

  async #assertSelected(position: TargetPosition, state: Snapshot) {
    const selected = await this.#select(position.target)
    if (selected.position.jsonc !== position.jsonc || !unchanged(state, selected.state)) throw new McpSyncError('config-changed')
  }

  async #exclusive<T>(run: () => Promise<T>): Promise<T> {
    if (this.#running) throw new McpSyncError('transaction-busy')
    this.#running = true
    try { return await run() } finally { this.#running = false }
  }

  async apply(plan: SyncPlan, authorize: CheckAuthority): Promise<{ transactionId?: string; changed: number }> {
    return this.#exclusive(async () => {
      const prepared = this.#plans.get(plan)
      if (!prepared) throw new McpSyncError('plan-expired')
      this.#plans.delete(plan)
      authorize()
      await this.#assertSelected(prepared.source, prepared.sourceState)
      for (const { record, before } of prepared.edits) await this.#assertSelected(record, before)
      for (const { position, state } of prepared.noOps) await this.#assertSelected(position, state)
      if (prepared.edits.length === 0) return { changed: 0 }
      const active = await readContained(this.state, ACTIVE)
      if (active.bytes !== undefined) throw new McpSyncError('recovery-required')
      const journal: Journal = { schema: 1, id: randomUUID(), files: prepared.edits.map(({ record }) => record) }
      const bytes = Buffer.from(JSON.stringify(journal) + '\n')
      await replaceContained(this.state, ACTIVE, active, bytes, () => authorize())
      try {
        for (const { record, before, after } of prepared.edits) {
          await this.#assertSelected(record, before)
          await replaceContained(this.home, this.#components(record), before, after, () => authorize(record.target))
        }
        const archive = this.#archive(journal.id)
        await replaceContained(this.state, archive, await readContained(this.state, archive), bytes)
        await this.#clearActive(journal.id)
        return { transactionId: journal.id, changed: journal.files.length }
      } catch {
        try {
          await this.#restoreFiles(journal)
          await this.#clearActive(journal.id)
        } catch {
          throw new McpSyncError('recovery-required')
        }
        throw new McpSyncError('apply-failed')
      }
    })
  }

  #archive(id: string) { return [JOURNAL_DIRECTORY, id + '.json'] }

  async pendingTransaction(): Promise<string | undefined> {
    return validateJournal((await readContained(this.state, ACTIVE)).bytes)?.id
  }

  async #clearActive(id: string) {
    const active = await readContained(this.state, ACTIVE)
    if (active.bytes && validateJournal(active.bytes)?.id === id) await replaceContained(this.state, ACTIVE, active, undefined)
  }

  async #journalFor(id: string) {
    if (typeof id !== 'string' || !UUID.test(id)) throw new McpSyncError('journal-unavailable')
    const active = await readContained(this.state, ACTIVE)
    if (validateJournal(active.bytes)?.id === id) return active
    if (active.bytes) throw new McpSyncError('recovery-required')
    return readContained(this.state, this.#archive(id))
  }

  async prepareRollback(transactionId: string): Promise<RollbackPlan> {
    const saved = await this.#journalFor(transactionId)
    const journal = validateJournal(saved.bytes)
    if (journal?.id !== transactionId) throw new McpSyncError('journal-unavailable')
    const files = await Promise.all(journal.files.map(async record => {
      const path = await containedPath(this.home, this.#components(record))
      if (pathId(path) !== record.pathId) throw new McpSyncError('config-changed')
      return Object.freeze({ target: record.target, path })
    }))
    const plan = Object.freeze({ transactionId, files: Object.freeze(files) })
    this.#rollbacks.set(plan, { journal, saved })
    return plan
  }

  async rollback(plan: RollbackPlan, authorize: CheckAuthority): Promise<{ restored: number }> {
    return this.#exclusive(async () => {
      const prepared = this.#rollbacks.get(plan)
      if (!prepared) throw new McpSyncError('plan-expired')
      this.#rollbacks.delete(plan)
      authorize()
      const { journal, saved } = prepared
      if (!unchanged(saved, await this.#journalFor(plan.transactionId))) throw new McpSyncError('config-changed')
      for (const [index, record] of journal.files.entries()) {
        if (await containedPath(this.home, this.#components(record)) !== plan.files[index].path) throw new McpSyncError('config-changed')
      }
      const active = await readContained(this.state, ACTIVE)
      if (!active.bytes) {
        for (const record of journal.files) {
          const current = await this.#read(record)
          if (pathId(current.path) !== record.pathId || ![record.before, record.after].includes(digest(current.bytes))) {
            throw new McpSyncError('config-changed')
          }
        }
        await replaceContained(this.state, ACTIVE, active, saved.bytes, () => authorize())
      }
      const restored = await this.#restoreFiles(journal, authorize)
      await this.#clearActive(journal.id)
      return { restored }
    })
  }

  async #restoreFiles(journal: Journal, authorize: CheckAuthority = () => {}): Promise<number> {
    let restored = 0
    let conflict = false
    for (const record of [...journal.files].reverse()) {
      try {
        const current = await this.#read(record)
        if (pathId(current.path) !== record.pathId) { conflict = true; continue }
        const hash = digest(current.bytes)
        if (hash === record.before) continue
        if (!current.bytes || hash !== record.after) { conflict = true; continue }
        const previous = record.before === null ? undefined : Buffer.concat([
          current.bytes.subarray(0, record.offset), current.bytes.subarray(record.offset + record.length),
        ])
        if (digest(previous) !== record.before) { conflict = true; continue }
        await replaceContained(this.home, this.#components(record), current, previous, () => authorize(record.target))
        restored++
      } catch { conflict = true }
    }
    if (conflict) throw new McpSyncError('recovery-required')
    return restored
  }
}
