import { mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { PrincipalId } from '@ningbainb/dsh-user-scope'
import { describe, expect, it } from 'vitest'
import { MemoryStore } from '../src/store.ts'
import type { GrowthObservationSource } from '../src/core/growth-observations.ts'

const owner = 'growth-owner' as PrincipalId
const other = 'other-owner' as PrincipalId
const start = 1_800_000_000_000
const retention = 30 * 86_400_000

function source(seq: number, time = start + 10, kind: GrowthObservationSource['kind'] = 'correction'): GrowthObservationSource {
  return { workspaceId: 'workspace-a', sessionId: 'session-a', seq, time, inputSeq: seq - 1, inputTime: time - 1, kind }
}

describe('growth observation store', () => {
  it('defaults to off on a fresh owner and keeps existing memory controls independent', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-growth-default-'))
    const store = new MemoryStore({ rootDir: root, storage: 'sqlite' })
    const off = { mode: 'off', revision: 0, corrections: 0, memoryRequests: 0 }
    try {
      await expect(store.growthObservationState(owner, start)).resolves.toEqual(off)
      await expect(stat(join(root, owner, 'memories.v1.sqlite'))).rejects.toMatchObject({ code: 'ENOENT' })
      await store.setTurnRetention(owner, true)
      await store.setReviewMode(owner, 'active', 0, start)
      await expect(store.growthObservationState(owner, start)).resolves.toEqual(off)
      await expect(store.recordGrowthObservation(owner, source(2), 0, start + 11)).resolves.toBe(false)
    } finally {
      await store.close()
      await rm(root, { recursive: true, force: true })
    }
  })

  it('atomically admits an exact source under the current owner grant and clears it on revocation', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-growth-source-'))
    const store = new MemoryStore({ rootDir: root, storage: 'sqlite' })
    const peer = new MemoryStore({ rootDir: root, storage: 'sqlite' })
    const fixture = { ...source(2), prompt: 'private raw source text' }
    try {
      const changes = await Promise.allSettled([
        store.setGrowthObservationMode(owner, 'active', 0, start),
        peer.setGrowthObservationMode(owner, 'active', 0, start),
      ])
      expect(changes.filter(change => change.status === 'fulfilled')).toHaveLength(1)
      expect(changes.find(change => change.status === 'rejected')).toMatchObject({ reason: { code: 'conflict' } })
      await expect(store.recordGrowthObservation(owner, source(4, start), 1, start + 11)).resolves.toBe(false)
      await expect(store.recordGrowthObservation(owner, source(4, start + 12), 1, start + 11)).resolves.toBe(false)
      await expect(store.recordGrowthObservation(other, fixture, 1, start + 11)).resolves.toBe(false)
      const admissions = await Promise.all([
        store.recordGrowthObservation(owner, fixture, 1, start + 11),
        peer.recordGrowthObservation(owner, fixture, 1, start + 11),
      ])
      expect(admissions.filter(Boolean)).toHaveLength(1)
      await expect(peer.growthObservationState(owner, start + 11)).resolves.toEqual({
        mode: 'active', revision: 1, corrections: 1, memoryRequests: 0, lastObservedAt: fixture.time,
      })
      await peer.setGrowthObservationMode(owner, 'paused', 1, start + 12)
      await expect(store.recordGrowthObservation(owner, source(4, start + 13), 2, start + 13)).resolves.toBe(false)
      await expect(store.growthObservationState(owner, start + 13)).resolves.toMatchObject({ mode: 'paused', corrections: 1 })
      await peer.setGrowthObservationMode(owner, 'active', 2, start + 14)
      await expect(store.recordGrowthObservation(owner, source(4, start + 17), 1, start + 17)).resolves.toBe(false)
      await expect(store.recordGrowthObservation(owner, source(4, start + 17, 'memory-request'), 3, start + 17)).resolves.toBe(true)
      await store.close()
      await peer.close()
      const reopened = new MemoryStore({ rootDir: root, storage: 'sqlite' })
      try {
        await expect(reopened.growthObservationState(owner, start + 17)).resolves.toEqual({
          mode: 'active', revision: 3, corrections: 1, memoryRequests: 1, lastObservedAt: start + 17,
        })
        const database = new DatabaseSync(join(root, owner, 'memories.v1.sqlite'), { readOnly: true })
        try {
          expect(database.prepare('PRAGMA user_version').get()).toMatchObject({ user_version: 1 })
          expect(database.prepare('SELECT * FROM memory_growth_observation_v1 WHERE event_seq = 2').get()).toEqual({
            workspace_id: fixture.workspaceId, session_id: fixture.sessionId, event_seq: fixture.seq, event_time: fixture.time,
            input_seq: fixture.inputSeq, input_time: fixture.inputTime, grant_revision: 1, kind: 'correction',
          })
          await expect(reopened.setGrowthObservationMode(owner, 'off', 3, start + 18)).resolves.toEqual({
            mode: 'off', revision: 4, corrections: 0, memoryRequests: 0,
          })
          expect(database.prepare('SELECT COUNT(*) AS count FROM memory_growth_observation_v1').get()).toMatchObject({ count: 0 })
        } finally {
          database.close()
        }
        await reopened.setGrowthObservationMode(owner, 'active', 4, start + 19)
        await expect(reopened.recordGrowthObservation(owner, source(6, start + 21), 3, start + 21)).resolves.toBe(false)
        await expect(reopened.recordGrowthObservation(owner, fixture, 5, start + 21)).resolves.toBe(false)
      } finally {
        await reopened.close()
      }
    } finally {
      await store.close()
      await peer.close()
      await rm(root, { recursive: true, force: true })
    }
  })

  it('bounds live references and rejects expired replays after the wall clock moves backward', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-growth-bound-'))
    const store = new MemoryStore({ rootDir: root, storage: 'sqlite' })
    try {
      await store.setGrowthObservationMode(owner, 'active', 0, start)
      const firstBatch = await Promise.all(Array.from({ length: 128 }, (_, index) =>
        store.recordGrowthObservation(owner, source(2 + 2 * index), 1, start + 10)))
      expect(firstBatch.every(Boolean)).toBe(true)
      await expect(store.recordGrowthObservation(owner, source(258, start + 11), 1, start + 11)).resolves.toBe(false)
      const later = start + 10 + retention
      await expect(store.growthObservationState(owner, later)).resolves.toEqual({
        mode: 'active', revision: 1, corrections: 0, memoryRequests: 0,
      })
      await expect(store.recordGrowthObservation(owner, source(258, later), 1, later)).resolves.toBe(true)
      await expect(store.recordGrowthObservation(owner, source(2), 1, start + 11)).resolves.toBe(false)
      await expect(store.growthObservationState(owner, later)).resolves.toMatchObject({ corrections: 1, lastObservedAt: later })
    } finally {
      await store.close()
      await rm(root, { recursive: true, force: true })
    }
  })
})
