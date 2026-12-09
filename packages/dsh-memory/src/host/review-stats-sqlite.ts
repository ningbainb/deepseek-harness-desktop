import type { DatabaseSync } from 'node:sqlite'
import {
  DEFAULT_MEMORY_REVIEW_STATS, isMemoryReviewMode, type MemoryReviewMode, type MemoryReviewStats,
} from '../core/review-stats.ts'
import { transaction } from './private-sqlite.ts'

const DAY_MS = 86_400_000
const REVIEW_DAYS = 30

export function initializeMemoryReview(db: DatabaseSync): void {
  db.exec(`CREATE TABLE IF NOT EXISTS memory_review_mode_v1 (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    mode TEXT NOT NULL CHECK (mode IN ('off', 'active', 'paused')),
    revision INTEGER NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS memory_review_daily_v1 (
    day INTEGER PRIMARY KEY,
    confirmed INTEGER NOT NULL,
    dismissed INTEGER NOT NULL
  ) STRICT;`)
}

export function openMemoryReview(db: DatabaseSync) {
  const readMode = db.prepare('SELECT mode, revision FROM memory_review_mode_v1 WHERE id = 1')
  const saveMode = db.prepare('INSERT OR REPLACE INTO memory_review_mode_v1 VALUES (1, ?, ?)')
  const recount = db.prepare(`SELECT p.mode, p.revision,
    coalesce(sum(d.confirmed), 0) AS confirmed, coalesce(sum(d.dismissed), 0) AS dismissed
    FROM memory_review_mode_v1 p LEFT JOIN memory_review_daily_v1 d
      ON p.mode <> 'off' AND d.day BETWEEN ? AND ?
    WHERE p.id = 1 GROUP BY p.mode, p.revision`)
  const dailyConfirmed = db.prepare(`SELECT day, confirmed FROM memory_review_daily_v1
    WHERE day BETWEEN ? AND ? AND confirmed > 0 ORDER BY day`)
  const record = db.prepare(`INSERT INTO memory_review_daily_v1 VALUES (?, ?, ?)
    ON CONFLICT(day) DO UPDATE SET confirmed = confirmed + excluded.confirmed, dismissed = dismissed + excluded.dismissed`)
  const expire = db.prepare('DELETE FROM memory_review_daily_v1 WHERE day NOT BETWEEN ? AND ?')
  const clear = db.prepare('DELETE FROM memory_review_daily_v1')

  function config(): Pick<MemoryReviewStats, 'mode' | 'revision'> {
    const row = readMode.get()
    return {
      mode: isMemoryReviewMode(row?.mode) ? row.mode : 'off',
      revision: Number(row?.revision ?? 0),
    }
  }

  function readDays(start: number, end: number): MemoryReviewStats {
    const row = recount.get(start, end)
    if (!isMemoryReviewMode(row?.mode)) return { ...DEFAULT_MEMORY_REVIEW_STATS }
    return { mode: row.mode, revision: Number(row.revision), confirmed: Number(row.confirmed), dismissed: Number(row.dismissed) }
  }

  function read(now: number): MemoryReviewStats {
    const day = Math.floor(now / DAY_MS)
    return readDays(day - REVIEW_DAYS + 1, day)
  }

  return {
    read,
    readReport(startAt: number, asOf: number) {
      const { mode, confirmed, dismissed } = readDays(Math.floor(startAt / DAY_MS), Math.floor(asOf / DAY_MS))
      return mode === 'off' ? undefined : { confirmed, dismissed }
    },
    readDailyConfirmed(startAt: number, asOf: number) {
      return dailyConfirmed.all(Math.floor(startAt / DAY_MS), Math.floor(asOf / DAY_MS))
        .map(row => ({ day: new Date(Number(row.day) * DAY_MS).toISOString().slice(0, 10), count: Number(row.confirmed) }))
    },
    setMode(mode: MemoryReviewMode, expectedRevision: number, now: number): MemoryReviewStats {
      return transaction(db, () => {
        const current = config()
        if (current.revision !== expectedRevision) {
          throw Object.assign(new Error('Memory review settings changed'), { code: 'memory-review-conflict' })
        }
        if (current.mode !== mode) {
          saveMode.run(mode, current.revision + 1)
          if (mode === 'off') clear.run()
        }
        return read(now)
      })
    },
    record(now: number, decision: 'confirmed' | 'dismissed'): void {
      if (config().mode !== 'active') return
      const day = Math.floor(now / DAY_MS)
      record.run(day, Number(decision === 'confirmed'), Number(decision === 'dismissed'))
      expire.run(day - REVIEW_DAYS + 1, day)
    },
  }
}
