import { constants, closeSync, fstatSync, lstatSync, openSync, readSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { digest, privatePaths, protectDatabase, verifyFiles } from './index-store.ts'

export const MAX_STORE_BYTES = 32 * 1024 * 1024
const MAX_SOURCES = 128
const require = createRequire(import.meta.url)

export type KnowledgeSource =
  | { workspaceId: string; path: string; kind: 'path' }
  | { workspaceId: string; path: string; kind: 'document'; markdown: string; updatedAt: number }

export type KnowledgeSourceSummary = Pick<KnowledgeSource, 'workspaceId' | 'path'> & (
  | { kind: 'path' }
  | { kind: 'document'; contentRevision: string }
)

export function sourceKey(source: Pick<KnowledgeSource, 'workspaceId' | 'path'>): string {
  return digest(source.workspaceId + '\0' + (process.platform === 'win32' ? source.path.toLowerCase() : source.path))
}

export function documentSourceRevision(source: Extract<KnowledgeSource, { kind: 'document' }>): string {
  return digest(source.markdown + '\0' + source.updatedAt)
}

function isSource(value: unknown): value is KnowledgeSource {
  if (!value || typeof value !== 'object') return false
  const row = value as KnowledgeSource
  return typeof row.workspaceId === 'string' && typeof row.path === 'string' && (row.kind === 'path'
    || row.kind === 'document' && typeof row.markdown === 'string' && Number.isSafeInteger(row.updatedAt))
}

function readLegacy(filename: string): KnowledgeSource[] {
  let info
  try { info = lstatSync(filename) }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
  if (!info.isFile() || info.nlink !== 1 || info.size > MAX_STORE_BYTES) throw new Error('Invalid knowledge store')
  const fd = openSync(filename, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
  try {
    const opened = fstatSync(fd)
    if (!opened.isFile() || opened.nlink !== 1 || opened.ino !== info.ino || opened.dev !== info.dev
      || opened.size > MAX_STORE_BYTES) throw new Error('Invalid knowledge store')
    const bytes = Buffer.alloc(opened.size)
    let offset = 0
    while (offset < bytes.length) {
      const amount = readSync(fd, bytes, offset, bytes.length - offset, offset)
      if (amount === 0) break
      offset += amount
    }
    const after = fstatSync(fd)
    if (offset !== opened.size || after.mtimeMs !== opened.mtimeMs || after.size !== opened.size) {
      throw new Error('Knowledge store changed during migration')
    }
    const value = JSON.parse(new TextDecoder().decode(bytes)) as unknown
    if (!Array.isArray(value) || value.length > MAX_SOURCES || !value.every(isSource)) throw new Error('Invalid knowledge store')
    return value
  } finally { closeSync(fd) }
}

/** Authoritative source database kept separately from the disposable FTS/vec0 index. */
export class KnowledgeDatabase {
  private readonly db: DatabaseSync

  constructor(home: string, principal: string) {
    const directory = dirname(privatePaths(home, principal))
    const database = join(directory, 'knowledge.v2.sqlite')
    verifyFiles(database)
    protectDatabase(database)
    const { DatabaseSync: Database } = require('node:sqlite') as typeof import('node:sqlite')
    const db = new Database(database)
    this.db = db
    try {
      db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA busy_timeout = 3000; PRAGMA cache_size = -1024')
      this.migrate(join(directory, 'knowledge.v1.json'))
    } catch (error) {
      db.close()
      throw error
    }
  }

  close(): void { this.db.close() }

  private migrate(legacy: string): void {
    const version = Number(this.db.prepare('PRAGMA user_version').get()?.user_version)
    if (version === 2) return
    if (version !== 0) throw new Error('Unsupported knowledge store')
    this.transaction(() => {
      // Another Host may have completed migration while we waited for the write lock.
      const lockedVersion = Number(this.db.prepare('PRAGMA user_version').get()?.user_version)
      if (lockedVersion === 2) return
      if (lockedVersion !== 0) throw new Error('Unsupported knowledge store')
      this.db.exec(`
        CREATE TABLE knowledge_sources (
          source_key TEXT NOT NULL UNIQUE, workspace_id TEXT NOT NULL, path TEXT NOT NULL,
          kind TEXT NOT NULL CHECK (kind IN ('path', 'document')), markdown TEXT,
          updated_at INTEGER, content_revision TEXT, source_bytes INTEGER NOT NULL
        ) STRICT;
        CREATE INDEX knowledge_workspace ON knowledge_sources (workspace_id);
      `)
      for (const source of readLegacy(legacy)) this.insert(source)
      this.checkCapacity()
      this.db.exec('PRAGMA user_version = 2')
    })
  }

  list(workspaceId?: string): KnowledgeSourceSummary[] {
    const where = workspaceId === undefined ? '' : ' WHERE workspace_id = ?'
    const rows = this.db.prepare('SELECT workspace_id, path, kind, content_revision FROM knowledge_sources' + where + ' ORDER BY rowid')
      .all(...(workspaceId === undefined ? [] : [workspaceId]))
    return rows.map(row => row.kind === 'document'
      ? { workspaceId: String(row.workspace_id), path: String(row.path), kind: 'document', contentRevision: String(row.content_revision) }
      : { workspaceId: String(row.workspace_id), path: String(row.path), kind: 'path' })
  }

  get(key: string): KnowledgeSource | undefined {
    const row = this.db.prepare('SELECT workspace_id, path, kind, markdown, updated_at FROM knowledge_sources WHERE source_key = ?').get(key)
    if (!row) return undefined
    return row.kind === 'document'
      ? { workspaceId: String(row.workspace_id), path: String(row.path), kind: 'document', markdown: String(row.markdown), updatedAt: Number(row.updated_at) }
      : { workspaceId: String(row.workspace_id), path: String(row.path), kind: 'path' }
  }

  change(action: 'save' | 'remove', source: KnowledgeSource): void {
    if (!isSource(source) || (action !== 'save' && action !== 'remove')) throw new Error('Invalid source')
    this.transaction(() => {
      if (action === 'save') {
        this.insert(source)
        this.checkCapacity()
      } else this.db.prepare('DELETE FROM knowledge_sources WHERE source_key = ?').run(sourceKey(source))
    })
  }

  private insert(source: KnowledgeSource): void {
    const body = source.kind === 'document' ? source : undefined
    this.db.prepare(`INSERT OR REPLACE INTO knowledge_sources
      (source_key, workspace_id, path, kind, markdown, updated_at, content_revision, source_bytes)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(
      sourceKey(source), source.workspaceId, source.path, source.kind, body?.markdown ?? null,
      body?.updatedAt ?? null, body ? documentSourceRevision(body) : null, Buffer.byteLength(JSON.stringify(source)),
    )
  }

  private checkCapacity(): void {
    const counts = this.db.prepare('SELECT COUNT(*) AS count, COALESCE(SUM(source_bytes), 0) AS bytes FROM knowledge_sources').get()!
    const count = Number(counts.count)
    if (count > MAX_SOURCES || Number(counts.bytes) + Math.max(0, count - 1) + 2 > MAX_STORE_BYTES) {
      throw new Error('Knowledge source limit reached')
    }
  }

  private transaction(action: () => void): void {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      action()
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }
}
