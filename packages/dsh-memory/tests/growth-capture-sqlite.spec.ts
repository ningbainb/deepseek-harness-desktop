import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { GrowthCaptureReference, GrowthObservationSource } from '../src/core/growth-observations.ts'
import { initializeGrowthObservations, openGrowthObservations } from '../src/host/growth-observations-sqlite.ts'

const start = 1_800_000_000_000
const now = start + 100
const retention = 30 * 86_400_000

function capture(sessionId: string, startSeq: number, startTime = start): GrowthCaptureReference {
  return {
    source: {
      workspaceId: 'workspace-a', sessionId, seq: startSeq + 2, time: startTime + 2,
      inputSeq: startSeq + 1, inputTime: startTime + 1, kind: 'correction',
    },
    startSeq, startTime, turn: startSeq, inputDigest: 'a'.repeat(64),
  }
}

const emptyQueue = { jobs: [] }

describe('Growth capture SQLite inbox', () => {
  let db: DatabaseSync
  let growth: ReturnType<typeof openGrowthObservations>

  beforeEach(() => {
    db = new DatabaseSync(':memory:')
    initializeGrowthObservations(db)
    growth = openGrowthObservations(db)
    growth.setMode('active', 0, start)
  })

  afterEach(() => db.close())

  it('recovers a committed inbox after reopening and counts the verified source once', () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-growth-inbox-'))
    const file = join(root, 'memories.v1.sqlite')
    const reference = capture('session-a', 100_000)
    try {
      {
        using writer = new DatabaseSync(file)
        initializeGrowthObservations(writer)
        const previous = openGrowthObservations(writer)
        previous.setMode('active', 0, start)
        const withUnexpectedData = { ...reference, rawInput: 'private input' }
        expect(previous.admitCapture(withUnexpectedData, 1, now)).toBe(true)
        expect(previous.read(now).corrections).toBe(0)
      }

      using reader = new DatabaseSync(file)
      using peer = new DatabaseSync(file)
      initializeGrowthObservations(reader)
      const reopened = openGrowthObservations(reader)
      const competing = openGrowthObservations(peer)
      expect(reopened.listCaptures(now)).toEqual({ jobs: [{ ...reference, revision: 1 }] })
      expect(reopened.admitCapture(reference, 1, now)).toBe(false)
      expect(reopened.settleCapture(reference, 1, now, 'verified')).toBe(true)
      expect(competing.settleCapture(reference, 1, now, 'verified')).toBe(false)
      expect(competing.listCaptures(now)).toEqual(emptyQueue)
      expect(competing.read(now)).toEqual({ mode: 'active', revision: 1, corrections: 1, memoryRequests: 0, lastObservedAt: start + 2 })
      expect(reader.prepare('SELECT * FROM memory_growth_observation_v1').get()).toEqual({
        workspace_id: 'workspace-a', session_id: 'session-a', event_seq: 100_002, event_time: start + 2,
        input_seq: 100_001, input_time: start + 1, grant_revision: 1, kind: 'correction',
      })
      expect(reader.prepare('SELECT * FROM memory_growth_capture_watermark_v1').get()).toEqual({
        session_id: 'session-a', event_seq: 100_002, event_time: start + 2,
      })
      expect(reopened.admitCapture(capture('session-a', 99_997), 1, now)).toBe(false)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('offers the oldest source per session and backs off only that session on retry', () => {
    const first = capture('session-a', 0)
    const next = capture('session-a', 3, start + 150)
    const independent = capture('session-b', 0)
    expect(growth.admitCapture(next, 1, now + 100)).toBe(true)
    expect(growth.admitCapture(first, 1, now)).toBe(true)
    expect(growth.listCaptures(now)).toEqual({ jobs: [{ ...first, revision: 1 }] })
    expect(growth.settleCapture(next, 1, now + 100, 'verified')).toBe(false)
    expect(growth.settleCapture(first, 1, now, 'retry')).toBe(true)
    expect(growth.admitCapture(independent, 1, now)).toBe(true)
    const queue = growth.listCaptures(now + 100)
    expect(queue.jobs).toEqual([{ ...independent, revision: 1 }])
    expect(queue.nextRetryAt).toBeGreaterThan(now + 100)
    expect(growth.read(now + 100).corrections).toBe(0)
    expect(db.prepare('SELECT * FROM memory_growth_capture_watermark_v1').all()).toEqual([])

    const retryAt = queue.nextRetryAt!
    expect(growth.settleCapture(first, 1, retryAt - 1, 'verified')).toBe(false)
    expect(growth.settleCapture(first, 1, retryAt, 'invalid')).toBe(true)
    expect(growth.listCaptures(retryAt).jobs).toEqual([{ ...independent, revision: 1 }, { ...next, revision: 1 }])
    expect(db.prepare('SELECT * FROM memory_growth_capture_watermark_v1').all()).toEqual([])
    expect(growth.settleCapture(independent, 1, retryAt, 'verified')).toBe(true)
    expect(growth.settleCapture(next, 1, retryAt, 'verified')).toBe(true)
    expect(growth.read(retryAt).corrections).toBe(2)
    expect(growth.admitCapture(first, 1, retryAt)).toBe(false)
  })

  it('retains a retryable head with a bounded future wake after repeated failures', () => {
    const reference = capture('session-a', 0)
    expect(growth.admitCapture(reference, 1, now)).toBe(true)
    let retryAt = now
    for (let attempts = 0; attempts < 12; attempts++) {
      expect(growth.settleCapture(reference, 1, retryAt, 'retry')).toBe(true)
      const queued = growth.listCaptures(retryAt)
      expect(queued.jobs).toEqual([])
      expect(queued.nextRetryAt).toBeGreaterThan(retryAt)
      expect(queued.nextRetryAt).toBeLessThanOrEqual(retryAt + 60_000)
      retryAt = queued.nextRetryAt!
    }
    expect(growth.listCaptures(retryAt).jobs).toEqual([{ ...reference, revision: 1 }])
    expect(growth.read(retryAt).corrections).toBe(0)
    expect(growth.settleCapture(reference, 1, retryAt, 'verified')).toBe(true)
    expect(growth.read(retryAt).corrections).toBe(1)
  })

  it('rejects different references for an admitted position and preserves its original identity', () => {
    const reference = capture('session-a', 0)
    const conflict = {
      ...reference, source: { ...reference.source, workspaceId: 'workspace-b' }, inputDigest: 'b'.repeat(64),
    }
    expect(growth.admitCapture(reference, 1, now)).toBe(true)
    expect(growth.admitCapture(conflict, 1, now)).toBe(false)
    expect(growth.settleCapture(conflict, 1, now, 'verified')).toBe(false)
    expect(growth.settleCapture({ ...reference, turn: 2 }, 1, now, 'invalid')).toBe(false)
    expect(growth.settleCapture({ ...reference, inputDigest: 'b'.repeat(64) }, 1, now, 'retry')).toBe(false)
    expect(growth.listCaptures(now).jobs).toEqual([{ ...reference, revision: 1 }])
    expect(growth.settleCapture(reference, 1, now, 'verified')).toBe(true)
    expect(growth.read(now).corrections).toBe(1)
  })

  it('rolls back evidence and watermark if consuming the pending row is interrupted', () => {
    const reference = capture('session-a', 0)
    expect(growth.admitCapture(reference, 1, now)).toBe(true)
    db.exec(`CREATE TEMP TRIGGER abort_capture_consume BEFORE DELETE ON memory_growth_capture_pending_v1
      BEGIN SELECT RAISE(ABORT, 'interrupted capture'); END`)
    expect(() => growth.settleCapture(reference, 1, now, 'verified')).toThrow('interrupted capture')
    expect(growth.listCaptures(now)).toEqual({ jobs: [{ ...reference, revision: 1 }] })
    expect(growth.read(now).corrections).toBe(0)
    expect(db.prepare('SELECT * FROM memory_growth_capture_watermark_v1').all()).toEqual([])
    db.exec('DROP TRIGGER abort_capture_consume')
    expect(growth.settleCapture(reference, 1, now, 'verified')).toBe(true)
    expect(growth.listCaptures(now)).toEqual(emptyQueue)
    expect(growth.read(now).corrections).toBe(1)
  })

  it('purges pending with predecessor consent writes and clears verified cursors on full revocation', () => {
    const verified = capture('session-a', 0)
    const pending = capture('session-a', 3)
    expect(growth.admitCapture(verified, 1, now)).toBe(true)
    expect(growth.settleCapture(verified, 1, now, 'verified')).toBe(true)
    expect(growth.admitCapture(pending, 1, now)).toBe(true)
    const oldModeWrite = db.prepare('INSERT OR REPLACE INTO memory_growth_mode_v1 VALUES (1, ?, ?, ?, ?)')
    const pendingRows = db.prepare('SELECT * FROM memory_growth_capture_pending_v1')
    oldModeWrite.run('paused', 2, start, -1)
    expect(pendingRows.all()).toEqual([])
    expect(growth.read(now)).toMatchObject({ mode: 'paused', revision: 2, corrections: 1 })
    expect(db.prepare('SELECT * FROM memory_growth_capture_watermark_v1').all()).toHaveLength(1)
    oldModeWrite.run('active', 3, now, -1)
    expect(growth.listCaptures(now)).toEqual(emptyQueue)
    expect(growth.settleCapture(pending, 1, now, 'verified')).toBe(false)
    expect(growth.admitCapture(pending, 3, now)).toBe(false)
    expect(growth.admitCapture(capture('session-a', 6, now), 3, now + 2)).toBe(true)
    const revoke = db.prepare("UPDATE memory_growth_mode_v1 SET mode = 'off', revision = 4, active_since = 0, expired_through = -1")
    db.exec('BEGIN IMMEDIATE; DELETE FROM memory_growth_observation_v1')
    revoke.run()
    db.exec('COMMIT')
    expect(pendingRows.all()).toEqual([])
    expect(db.prepare('SELECT * FROM memory_growth_capture_watermark_v1').all()).toEqual([])
    expect(growth.read(now + 2)).toEqual({ mode: 'off', revision: 4, corrections: 0, memoryRequests: 0 })
  })

  it('deduplicates an exact legacy observation and rejects a conflicting legacy row without publishing its cursor', () => {
    const reference = capture('session-a', 0)
    const incompatible = capture('session-b', 0)
    expect(growth.admitCapture(reference, 1, now)).toBe(true)
    expect(growth.admitCapture(incompatible, 1, now)).toBe(true)
    expect(growth.record(reference.source, 1, now)).toBe(true)
    expect(growth.record({ ...incompatible.source, kind: 'memory-request' }, 1, now)).toBe(true)
    expect(growth.settleCapture(reference, 1, now, 'verified')).toBe(true)
    expect(growth.settleCapture(incompatible, 1, now, 'verified')).toBe(false)
    expect(growth.listCaptures(now)).toEqual(emptyQueue)
    expect(growth.read(now)).toMatchObject({ corrections: 1, memoryRequests: 1 })
    expect(db.prepare('SELECT session_id FROM memory_growth_capture_watermark_v1').all()).toEqual([{ session_id: 'session-a' }])
  })

  it('bounds the inbox and prevents expiry from being undone by a backward clock', () => {
    const verified = capture('session-verified', 0)
    const first = capture('session-0', 0)
    expect(growth.admitCapture(verified, 1, now)).toBe(true)
    expect(growth.settleCapture(verified, 1, now, 'verified')).toBe(true)
    for (let index = 0; index < 32; index++) {
      expect(growth.admitCapture(capture(`session-${index}`, 0), 1, now)).toBe(true)
    }
    expect(growth.admitCapture(capture('session-overflow', 0), 1, now)).toBe(false)
    expect(growth.listCaptures(now).jobs).toHaveLength(32)
    const expiredAt = start + 2 + retention
    expect(growth.listCaptures(expiredAt)).toEqual(emptyQueue)
    expect(growth.listCaptures(now)).toEqual(emptyQueue)
    expect(growth.admitCapture(first, 1, now)).toBe(false)
    expect(growth.admitCapture(verified, 1, now)).toBe(false)
    expect(growth.record(verified.source, 1, now)).toBe(false)
    expect(growth.read(now).corrections).toBe(0)
    expect(db.prepare('SELECT * FROM memory_growth_capture_watermark_v1').all()).toEqual([])
    expect(growth.admitCapture(capture('session-fresh', 0, expiredAt), 1, expiredAt + 2)).toBe(true)
  })

  it('keeps the verified sequence for a session while any of its evidence is still retained', () => {
    const first = capture('session-a', 3, start + 100)
    const second = capture('session-a', 6, start + 10)
    const replay = capture('session-a', 0, start + 100)
    expect(growth.admitCapture(first, 1, first.source.time)).toBe(true)
    expect(growth.settleCapture(first, 1, first.source.time, 'verified')).toBe(true)
    expect(growth.admitCapture(second, 1, second.source.time)).toBe(true)
    expect(growth.settleCapture(second, 1, second.source.time, 'verified')).toBe(true)
    const expiredAt = second.source.time + retention
    expect(growth.listCaptures(expiredAt)).toEqual(emptyQueue)
    expect(growth.read(expiredAt)).toMatchObject({ corrections: 1, lastObservedAt: first.source.time })
    expect(growth.admitCapture(replay, 1, expiredAt)).toBe(false)
  })

  it('retries a verified job when the evidence ledger is full without moving its watermark', () => {
    for (let index = 0; index < 128; index++) {
      const source: GrowthObservationSource = capture(`legacy-${index}`, 0).source
      expect(growth.record(source, 1, now)).toBe(true)
    }
    const reference = capture('session-a', 0, now)
    expect(growth.admitCapture(reference, 1, now + 2)).toBe(true)
    expect(growth.settleCapture(reference, 1, now + 2, 'verified')).toBe(false)
    expect(growth.listCaptures(now + 2)).toMatchObject({ jobs: [], nextRetryAt: expect.any(Number) })
    expect(growth.read(now + 2).corrections).toBe(128)
    expect(db.prepare('SELECT * FROM memory_growth_capture_watermark_v1').all()).toEqual([])
    const expiredAt = start + 2 + retention
    expect(growth.settleCapture(reference, 1, expiredAt, 'verified')).toBe(true)
    expect(growth.listCaptures(expiredAt)).toEqual(emptyQueue)
    expect(growth.read(expiredAt).corrections).toBe(1)
  })

  it('requires an admitted generation, an active turn start and valid source locators', () => {
    const reference = capture('session-a', 0)
    expect(growth.admitCapture(reference, 0, now)).toBe(false)
    expect(growth.admitCapture(reference, 2, now)).toBe(false)
    expect(growth.admitCapture(reference, 1, start + 1)).toBe(false)
    expect(growth.admitCapture(capture('session-a', 0, start - 1), 1, now)).toBe(false)
    expect(growth.admitCapture({ ...reference, startSeq: 1 }, 1, now)).toBe(false)
    expect(growth.admitCapture({ ...reference, startTime: start + 2 }, 1, now)).toBe(false)
    expect(growth.admitCapture({ ...reference, turn: -1 }, 1, now)).toBe(false)
    expect(growth.admitCapture({ ...reference, inputDigest: 'a'.repeat(64) + '\n' }, 1, now)).toBe(false)
    expect(growth.listCaptures(now)).toEqual(emptyQueue)
    expect(growth.admitCapture(reference, 1, now)).toBe(true)
    expect(growth.settleCapture(reference, 0, now, 'verified')).toBe(false)
    expect(growth.listCaptures(now - 1)).toEqual({ ...emptyQueue, nextRetryAt: now })
    expect(growth.settleCapture(reference, 1, now, 'verified')).toBe(true)
  })

  it('checks current authorization for an exact pending input even during retry backoff', () => {
    const reference = capture('session-a', 0)
    expect(growth.isCaptureCurrent(reference, 1, now)).toBe(false)
    expect(growth.admitCapture(reference, 1, now)).toBe(true)
    expect(growth.isCaptureCurrent(reference, 1, now)).toBe(true)
    expect(growth.isCaptureCurrent(reference, 0, now)).toBe(false)
    expect(growth.isCaptureCurrent({ ...reference, startTime: start + 1 }, 1, now)).toBe(false)
    expect(growth.isCaptureCurrent(reference, 1, start + 2 + retention)).toBe(false)
    expect(growth.settleCapture(reference, 1, now, 'retry')).toBe(true)
    expect(growth.isCaptureCurrent(reference, 1, now)).toBe(true)
    growth.setMode('paused', 1, now)
    expect(growth.isCaptureCurrent(reference, 1, now)).toBe(false)
  })
})
