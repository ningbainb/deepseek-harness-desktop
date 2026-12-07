import type { PrincipalId } from '@ningbainb/dsh-user-scope'
import { assertMemorySnapshot, normalizeMemorySnapshot, type MemoryItem, type MemorySnapshot } from '../core/schema.ts'
import { findRecallRecord, summarizeRecall, type MemoryRecallQuery } from '../core/recall.ts'
import type { MemoryQuery } from '../core/rank.ts'
import type { MemoryTurnSource } from '../core/turn-queue.ts'
import type { MemoryReviewMode } from '../core/review-stats.ts'
import type { GrowthObservationSource } from '../core/growth-observations.ts'
import type { GrowthMemoryReviewCandidate, GrowthMemoryReviewDecision, GrowthMemoryReviewWork } from '../core/growth-memory-review.ts'
import type { GrowthReportWindow, MemoryGrowthReport } from '../core/growth-report.ts'
import { memoryIndexGeneration } from '../memory-index-generation.ts'
import { openPrivateSqlite, transaction } from './private-sqlite.ts'
import { initializeTurnQueue, openTurnQueue } from './turn-queue-sqlite.ts'
import { initializeMemoryReview, openMemoryReview } from './review-stats-sqlite.ts'
import { initializeGrowthObservations, openGrowthObservations } from './growth-observations-sqlite.ts'
import { initializeGrowthMemoryReview, openGrowthMemoryReview } from './growth-memory-review-sqlite.ts'

export function openSqliteEndpoint({ path, principal }: { path: string; principal: PrincipalId }) {
  const db = openPrivateSqlite(path)
  try {
    db.exec('PRAGMA foreign_keys = ON')
    transaction(db, () => {
      const current = Number(db.prepare('PRAGMA user_version').get()?.user_version)
      if (current === 0) {
        db.exec(`CREATE TABLE memory_snapshot (id INTEGER PRIMARY KEY CHECK (id = 1), revision INTEGER NOT NULL, payload TEXT NOT NULL) STRICT;
          PRAGMA user_version = 1;`)
      } else if (current !== 1) throw new Error('Unsupported memory database')
      // Leave the v1 snapshot readable by the previous Desktop build.
      db.exec(`CREATE TABLE IF NOT EXISTS memory_deletion_v1 (
        digest TEXT PRIMARY KEY CHECK (length(digest) = 64)
      ) STRICT, WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS memory_turn_confirmation_v1 (
        digest TEXT PRIMARY KEY CHECK (length(digest) = 64)
      ) STRICT, WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS memory_turn_source_v1 (
        id TEXT PRIMARY KEY,
        updated_at INTEGER NOT NULL,
        event_seq INTEGER NOT NULL,
        event_time INTEGER NOT NULL
      ) STRICT, WITHOUT ROWID;`)
      initializeTurnQueue(db)
      initializeMemoryReview(db)
      initializeGrowthObservations(db)
      initializeGrowthMemoryReview(db)
    })
  } catch (error) { db.close(); throw error }

  const read = db.prepare('SELECT revision, payload FROM memory_snapshot WHERE id = 1')
  const readRevision = db.prepare('SELECT revision FROM memory_snapshot WHERE id = 1')
  const readDeleted = db.prepare('SELECT digest FROM memory_deletion_v1 WHERE digest IN (SELECT value FROM json_each(?))')
  const recordDeletion = db.prepare('INSERT OR IGNORE INTO memory_deletion_v1 (digest) VALUES (?)')
  const confirmation = db.prepare('SELECT 1 FROM memory_turn_confirmation_v1 WHERE digest = ?')
  const recordConfirmation = db.prepare('INSERT OR IGNORE INTO memory_turn_confirmation_v1 (digest) VALUES (?)')
  const readSource = db.prepare(`SELECT m.payload, o.event_seq, o.event_time
    FROM memory_snapshot m JOIN memory_turn_source_v1 o ON o.id = ? AND o.updated_at = ?
    WHERE m.id = 1`)
  const sourcesExist = db.prepare('SELECT 1 FROM memory_turn_source_v1 LIMIT 1')
  const pruneSources = db.prepare(`DELETE FROM memory_turn_source_v1 WHERE id NOT IN (
    SELECT o.id FROM json_each(?, '$.items') j CROSS JOIN memory_turn_source_v1 o
    WHERE o.id = json_extract(j.value, '$.id') AND o.updated_at = json_extract(j.value, '$.updatedAt')
      AND json_extract(j.value, '$.scope') = 'session' AND json_extract(j.value, '$.source') = 'confirmed-suggestion')`)
  const recordSource = db.prepare('INSERT OR REPLACE INTO memory_turn_source_v1 VALUES (?, ?, ?, ?)')
  const review = openMemoryReview(db)
  const growth = openGrowthObservations(db)
  const onDismissed = (now: number) => review.record(now, 'dismissed')
  const growthReview = openGrowthMemoryReview(db, onDismissed)
  const turnQueue = openTurnQueue(db, principal, digest => confirmation.get(digest) !== undefined, onDismissed, growthReview)

  function readGrowthReport({ startAt, asOf }: GrowthReportWindow): MemoryGrowthReport | undefined {
    // Keep both consent checks and their projections in the same read snapshot.
    db.exec('BEGIN')
    try {
      const decisions = review.readReport(startAt, asOf)
      const conversation = growth.readReport(startAt, asOf)
      db.exec('COMMIT')
      if (decisions === undefined && conversation === undefined) return undefined
      return {
        ...(decisions === undefined ? {} : { decisions }),
        ...(conversation === undefined ? {} : { conversation }),
      }
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }

  return {
    dispatch(operation: string, args: readonly unknown[]) {
      if (operation === 'turn-retention') return turnQueue.policy()
      if (operation === 'set-turn-retention') return turnQueue.setRetention(args[0] === true)
      if (operation === 'read-turn-queue') return turnQueue.snapshot(Number(args[0]))
      if (operation === 'read-review-stats') return review.read(Number(args[0]))
      if (operation === 'set-review-mode') return review.setMode(...args as [MemoryReviewMode, number, number])
      if (operation === 'read-growth-report') return readGrowthReport(args[0] as GrowthReportWindow)
      if (operation === 'read-growth-observation-state') return growth.read(Number(args[0]))
      if (operation === 'set-growth-observation-mode') return growth.setMode(...args as [MemoryReviewMode, number, number])
      if (operation === 'record-growth-observation') return growth.record(...args as [GrowthObservationSource, number, number])
      if (operation === 'read-growth-memory-review-state') return growthReview.state(Number(args[0]))
      if (operation === 'set-growth-memory-review-enabled') return growthReview.setEnabled(...args as [boolean, number, number])
      if (operation === 'next-growth-memory-review-work') return growthReview.next(Number(args[0]))
      if (operation === 'is-growth-memory-review-work-current') return growthReview.isWorkCurrent(...args as [GrowthMemoryReviewWork, number])
      if (operation === 'finish-growth-memory-review-work') return growthReview.finish(...args as [GrowthMemoryReviewWork, GrowthMemoryReviewDecision, number])
      if (operation === 'list-growth-memory-review-candidates') return growthReview.candidates(Number(args[0]))
      if (operation === 'is-growth-memory-review-candidate-current') return growthReview.isCurrentCandidate(...args as [GrowthMemoryReviewCandidate, number])
      if (operation === 'dismiss-growth-memory-review-candidate') return growthReview.dismissCandidate(...args as [GrowthMemoryReviewCandidate, number])
      if (operation === 'dismiss-growth-memory-review-source') return growthReview.dismissSource(...args as [string, number])
      if (operation === 'retain-turn-candidate') return turnQueue.retain(...args as [MemoryItem, string, number, number])
      if (operation === 'discard-turn-candidate') return turnQueue.discard(String(args[0]))
      if (operation === 'dismiss-turn-candidate') return turnQueue.dismiss(...args as [string, string, number])
      if (operation === 'read-turn-source') {
        const [id, updatedAt] = args as [string, number]
        const row = readSource.get(id, updatedAt)
        if (!row) return undefined
        const snapshot = normalizeMemorySnapshot(JSON.parse(String(row.payload)), principal)
        const item = snapshot.items.find(record => record.id === id && record.updatedAt === updatedAt)
        if (item?.scope !== 'session' || item.source !== 'confirmed-suggestion' || !item.sessionId) return undefined
        return { item, source: { sessionId: item.sessionId, seq: Number(row.event_seq), time: Number(row.event_time) } }
      }
      if (operation === 'has-confirmed-turn' || operation === 'has-reviewed-turn') {
        const [digest] = args as [string]
        // A user can dismiss a suggestion before creating their first memory.
        if (operation === 'has-reviewed-turn' && turnQueue.wasDismissed(digest)) return { value: true }
        if (!readRevision.get()) return undefined
        return { value: confirmation.get(digest) !== undefined }
      }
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
        const [checks = []] = args as [checks?: readonly string[]]
        const deletedDigests = checks.length ? readDeleted.all(JSON.stringify(checks)).map(row => String(row.digest)) : []
        return { revision: Number(row.revision), snapshot, deletedDigests }
      }
      if (operation !== 'write') throw new Error('Invalid memory database operation')
      const [expected, snapshot, deletedDigests, confirmedTurnDigests, pendingTurn, sourceRecord] = args as [
        number | undefined, MemorySnapshot, readonly string[], readonly string[], { id: string; now: number }?,
        { id: string; source: MemoryTurnSource }?,
      ]
      assertMemorySnapshot(snapshot, principal)
      return transaction(db, () => {
        const stored = readRevision.get()?.revision
        const actual = stored === undefined ? undefined : Number(stored)
        if (actual !== expected) throw Object.assign(new Error('Memory was updated'), { code: 'write-conflict' })
        const revision = (actual ?? 0) + 1
        if (pendingTurn) {
          const [digest] = confirmedTurnDigests
          if (!digest || (!turnQueue.take(pendingTurn.id, digest, pendingTurn.now) && !growthReview.take(pendingTurn.id, digest, pendingTurn.now))) {
            throw Object.assign(new Error('Turn suggestion is unavailable'), { code: 'turn-candidate-unavailable' })
          }
        }
        for (const digest of deletedDigests) recordDeletion.run(digest)
        for (const digest of confirmedTurnDigests) {
          if (turnQueue.wasDismissed(digest)) {
            throw Object.assign(new Error('Turn suggestion is unavailable'), { code: 'turn-candidate-unavailable' })
          }
          if (recordConfirmation.run(digest).changes === 0) {
            throw Object.assign(new Error('Turn suggestion already confirmed'), { code: 'turn-already-confirmed' })
          }
          turnQueue.discardOrigin(digest)
          growthReview.discardOrigin(digest)
        }
        const payload = JSON.stringify(snapshot)
        if (sourcesExist.get()) pruneSources.run(payload)
        if (sourceRecord) {
          const { id, source } = sourceRecord
          const saved = snapshot.items.find(item => item.id === id && item.source === 'confirmed-suggestion' && item.sessionId === source.sessionId)
          if (!saved) throw new Error('Missing confirmed memory for turn source')
          recordSource.run(saved.id, saved.updatedAt, source.seq, source.time)
          review.record(saved.updatedAt, 'confirmed')
        }
        db.prepare('INSERT OR REPLACE INTO memory_snapshot VALUES (1, ?, ?)').run(revision, payload)
        return revision
      })
    },
    close() { db.close() },
  }
}
