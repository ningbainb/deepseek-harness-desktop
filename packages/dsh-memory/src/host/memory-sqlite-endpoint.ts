import type { PrincipalId } from '@ningbainb/dsh-user-scope'
import { assertMemorySnapshot, normalizeMemorySnapshot, type MemorySnapshot } from '../core/schema.ts'
import { findRecallRecord, summarizeRecall, type MemoryRecallQuery } from '../core/recall.ts'
import type { MemoryQuery } from '../core/rank.ts'
import { memoryIndexGeneration } from '../memory-index-generation.ts'
import { openPrivateSqlite, transaction } from './private-sqlite.ts'

export function openSqliteEndpoint({ path, principal }: { path: string; principal: PrincipalId }) {
  const db = openPrivateSqlite(path)
  try {
    transaction(db, () => {
      const current = Number(db.prepare('PRAGMA user_version').get()?.user_version)
      if (current === 1) return
      if (current !== 0) throw new Error('Unsupported memory database')
      db.exec(`CREATE TABLE memory_snapshot (id INTEGER PRIMARY KEY CHECK (id = 1), revision INTEGER NOT NULL, payload TEXT NOT NULL) STRICT;
        PRAGMA user_version = 1;`)
    })
  } catch (error) { db.close(); throw error }

  const read = db.prepare('SELECT revision, payload FROM memory_snapshot WHERE id = 1')
  return {
    dispatch(operation: string, args: readonly unknown[]) {
      if (operation === 'read' || operation === 'recall' || operation === 'read-record') {
        const row = read.get()
        if (!row) return undefined
        const snapshot = normalizeMemorySnapshot(JSON.parse(String(row.payload)), principal)
        if (operation === 'recall') {
          const [query] = args as [MemoryRecallQuery]
          const indexed = query.indexed !== undefined && memoryIndexGeneration(snapshot).revision === query.indexed.revision
          return { value: summarizeRecall(snapshot.items, query, indexed) }
        }
        if (operation === 'read-record') {
          const [query, id, updatedAt] = args as [MemoryQuery, string, number]
          return { value: findRecallRecord(snapshot.items, query, id, updatedAt) }
        }
        return { revision: Number(row.revision), snapshot }
      }
      if (operation !== 'write') throw new Error('Invalid memory database operation')
      const [expected, snapshot] = args as [number | undefined, MemorySnapshot]
      assertMemorySnapshot(snapshot, principal)
      return transaction(db, () => {
        const stored = db.prepare('SELECT revision FROM memory_snapshot WHERE id = 1').get()?.revision
        const actual = stored === undefined ? undefined : Number(stored)
        if (actual !== expected) throw Object.assign(new Error('Memory was updated'), { code: 'write-conflict' })
        const revision = (actual ?? 0) + 1
        db.prepare('INSERT OR REPLACE INTO memory_snapshot VALUES (1, ?, ?)').run(revision, JSON.stringify(snapshot))
        return revision
      })
    },
    close() { db.close() },
  }
}
