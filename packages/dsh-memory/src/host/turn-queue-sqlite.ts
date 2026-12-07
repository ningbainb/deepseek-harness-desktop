import { createHash } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import type { PrincipalId } from '@ningbainb/dsh-user-scope'
import { assertMemoryItem, MAX_PENDING_MEMORY_SUGGESTIONS, type MemoryItem } from '../core/schema.ts'
import { TURN_CANDIDATE_RETENTION_MS, parseTurnSource, type RetainedTurnCandidate, type TurnRetention } from '../core/turn-queue.ts'
import { transaction } from './private-sqlite.ts'

export function initializeTurnQueue(db: DatabaseSync): void {
  db.exec(`CREATE TABLE IF NOT EXISTS memory_turn_retention_v1 (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
      revision INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS memory_turn_candidate_v1 (
      id TEXT PRIMARY KEY,
      origin_digest TEXT NOT NULL UNIQUE,
      expires_at INTEGER NOT NULL,
      payload TEXT NOT NULL
    ) STRICT, WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS memory_turn_dismissal_v1 (
      digest TEXT PRIMARY KEY CHECK (length(digest) = 64)
    ) STRICT, WITHOUT ROWID;`)
}

export function openTurnQueue(
  db: DatabaseSync, principal: PrincipalId, confirmed: (digest: string) => boolean, onDismissed: (time: number) => void,
  growthReview: { occupiedCount(now: number): number; hasPendingOrigin(digest: string, now: number): boolean },
) {
  const selectPolicy = db.prepare('SELECT enabled, revision FROM memory_turn_retention_v1 WHERE id = 1')
  const savePolicy = db.prepare('INSERT OR REPLACE INTO memory_turn_retention_v1 VALUES (1, ?, ?)')
  const clear = db.prepare('DELETE FROM memory_turn_candidate_v1')
  const expire = db.prepare('DELETE FROM memory_turn_candidate_v1 WHERE expires_at <= ?')
  const count = db.prepare('SELECT count(*) AS count FROM memory_turn_candidate_v1')
  const selectAll = db.prepare(`SELECT p.enabled, p.revision, c.payload
    FROM memory_turn_retention_v1 p
    LEFT JOIN memory_turn_candidate_v1 c ON p.enabled = 1 AND c.expires_at > ?
    WHERE p.id = 1 ORDER BY c.expires_at, c.id`)
  const selectOrigin = db.prepare('SELECT payload FROM memory_turn_candidate_v1 WHERE origin_digest = ?')
  const insert = db.prepare('INSERT INTO memory_turn_candidate_v1 VALUES (?, ?, ?, ?)')
  const remove = db.prepare('DELETE FROM memory_turn_candidate_v1 WHERE id = ?')
  const removeOrigin = db.prepare('DELETE FROM memory_turn_candidate_v1 WHERE origin_digest = ?')
  const take = db.prepare('DELETE FROM memory_turn_candidate_v1 WHERE id = ? AND origin_digest = ? AND expires_at > ?')
  const selectDismissal = db.prepare('SELECT 1 FROM memory_turn_dismissal_v1 WHERE digest = ?')
  const recordDismissal = db.prepare('INSERT INTO memory_turn_dismissal_v1 (digest) VALUES (?)')

  function policy(): TurnRetention {
    const row = selectPolicy.get()
    return { enabled: row?.enabled === 1, revision: Number(row?.revision ?? 0) }
  }

  function validateCandidate(candidate: RetainedTurnCandidate): void {
    assertMemoryItem(candidate.item, principal)
    if (candidate.item.scope !== 'session' || candidate.item.source !== 'confirmed-suggestion'
      || [...candidate.item.content].length > 320 || typeof candidate.key !== 'string' || candidate.key.length > 256) {
      throw new Error('Invalid turn candidate')
    }
    if (parseTurnSource(candidate.key)?.sessionId !== candidate.item.sessionId) {
      throw new Error('Invalid turn candidate reference')
    }
  }

  function read(payload: unknown): RetainedTurnCandidate {
    const candidate = JSON.parse(String(payload)) as RetainedTurnCandidate
    validateCandidate(candidate)
    return candidate
  }

  function wasDismissed(digest: string): boolean {
    return selectDismissal.get(digest) !== undefined
  }

  return {
    policy,
    wasDismissed,
    setRetention(enabled: boolean): TurnRetention {
      return transaction(db, () => {
        const current = policy()
        if (current.enabled === enabled) return current
        const revision = current.revision + 1
        savePolicy.run(Number(enabled), revision)
        if (!enabled) clear.run()
        return { enabled, revision }
      })
    },
    snapshot(now: number) {
      const rows = selectAll.all(now)
      return {
        enabled: rows[0]?.enabled === 1,
        revision: Number(rows[0]?.revision ?? 0),
        candidates: rows.filter(row => row.payload !== null).map(row => read(row.payload)),
      }
    },
    retain(item: MemoryItem, key: string, revision: number, now: number): RetainedTurnCandidate | undefined {
      const candidate = { item, key }
      validateCandidate(candidate)
      const digest = createHash('sha256').update(key).digest('hex')
      return transaction(db, () => {
        const current = policy()
        if (!current.enabled || current.revision !== revision || confirmed(digest) || wasDismissed(digest)) return undefined
        expire.run(now)
        const existing = selectOrigin.get(digest)
        if (existing) return read(existing.payload)
        if (growthReview.hasPendingOrigin(digest, now)
          || Number(count.get()?.count) + growthReview.occupiedCount(now) >= MAX_PENDING_MEMORY_SUGGESTIONS) return undefined
        insert.run(item.id, digest, now + TURN_CANDIDATE_RETENTION_MS, JSON.stringify(candidate))
        return candidate
      })
    },
    dismiss(id: string, digest: string, now: number): boolean {
      return transaction(db, () => {
        if (take.run(id, digest, now).changes === 0) return false
        recordDismissal.run(digest)
        onDismissed(now)
        return true
      })
    },
    discard(id: string): boolean { return remove.run(id).changes > 0 },
    discardOrigin(digest: string): void { removeOrigin.run(digest) },
    take(id: string, digest: string, now: number): boolean { return take.run(id, digest, now).changes > 0 },
  }
}
