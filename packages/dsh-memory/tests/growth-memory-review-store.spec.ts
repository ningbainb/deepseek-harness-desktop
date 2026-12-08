import { mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { PrincipalId, SessionId } from '@ningbainb/dsh-user-scope'
import { describe, expect, it } from 'vitest'
import { createMemoryItem, MAX_PENDING_MEMORY_SUGGESTIONS } from '../src/core/schema.ts'
import type { GrowthObservationSource } from '../src/core/growth-observations.ts'
import type { GrowthMemoryReviewCandidate } from '../src/core/growth-memory-review.ts'
import { TURN_CANDIDATE_RETENTION_MS } from '../src/core/turn-queue.ts'
import { MemoryStore } from '../src/store.ts'

const owner = 'dream-owner' as PrincipalId
const other = 'other-dream-owner' as PrincipalId
const sessionId = 'dream-session' as SessionId
const start = 1_800_000_000_000
const now = start + 100
const digest = 'a'.repeat(64)
const off = { enabled: false, revision: 0, pending: 0 }

function source(seq: number, kind: GrowthObservationSource['kind'] = 'memory-request'): GrowthObservationSource {
  return { sessionId, workspaceId: 'dream-workspace', kind, seq, time: start + seq, inputSeq: seq - 1, inputTime: start + seq - 1 }
}

async function runWithStores(test: (store: MemoryStore, peer: MemoryStore, root: string) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), 'dsh-growth-memory-review-'))
  const store = new MemoryStore({ rootDir: root, storage: 'sqlite' })
  const peer = new MemoryStore({ rootDir: root, storage: 'sqlite' })
  try { await test(store, peer, root) }
  finally {
    await Promise.all([store.close(), peer.close()])
    await rm(root, { recursive: true, force: true })
  }
}

async function prepare(store: MemoryStore, ...sources: GrowthObservationSource[]) {
  await store.setGrowthObservationMode(owner, 'active', 0, start)
  for (const row of sources) await expect(store.recordGrowthObservation(owner, row, 1, now)).resolves.toBe(true)
  await store.setGrowthMemoryReviewEnabled(owner, true, 0, now)
}

async function publish(store: MemoryStore): Promise<GrowthMemoryReviewCandidate> {
  const work = (await store.nextGrowthMemoryReviewWork(owner, now))!
  await expect(store.finishGrowthMemoryReviewWork(owner, work, { kind: 'ready', contentDigest: digest }, now)).resolves.toBe(true)
  return (await store.growthMemoryReviewCandidates(owner, now))[0]!
}

function confirm(store: MemoryStore, candidate: GrowthMemoryReviewCandidate) {
  const item = createMemoryItem({
    id: candidate.id, principalId: owner, sessionId, scope: 'session', source: 'confirmed-suggestion',
    content: 'synthetic fixture memory', createdAt: now, updatedAt: now,
  })
  return store.update(owner, previous => ({ version: 1, items: [...previous.items, item] }), {
    confirmTurn: candidate.key, confirmTurnFor: candidate.id, pendingTurn: { id: candidate.id, now },
  })
}

describe('idle growth memory review store', () => {
  it('requires independent consent and fences delayed or rewritten evidence while preserving paused decisions', async () => {
    await runWithStores(async (store, peer, root) => {
      await expect(store.growthMemoryReviewState(owner, now)).resolves.toEqual(off)
      await expect(stat(join(root, owner, 'memories.v1.sqlite'))).rejects.toMatchObject({ code: 'ENOENT' })
      await store.setGrowthObservationMode(owner, 'active', 0, start)
      const memory = source(4)
      await store.recordGrowthObservation(owner, source(2, 'correction'), 1, now)
      await store.recordGrowthObservation(owner, memory, 1, now)
      await expect(store.nextGrowthMemoryReviewWork(owner, now)).resolves.toBeUndefined()
      await expect(store.setGrowthMemoryReviewEnabled(owner, true, 0, now)).resolves.toEqual({ enabled: true, revision: 1, pending: 0 })
      await expect(peer.setGrowthMemoryReviewEnabled(owner, false, 0, now)).rejects.toMatchObject({ code: 'conflict' })
      await expect(store.nextGrowthMemoryReviewWork(other, now)).resolves.toBeUndefined()
      const work = (await store.nextGrowthMemoryReviewWork(owner, now))!
      expect(work).toEqual({ source: memory, growthRevision: 1, reviewRevision: 1 })
      await expect(store.isGrowthMemoryReviewWorkCurrent(owner, { ...work, source: { ...memory, inputSeq: 2 } }, now)).resolves.toBe(false)
      await peer.setGrowthObservationMode(owner, 'paused', 1, now)
      await expect(store.finishGrowthMemoryReviewWork(owner, work, { kind: 'ready', contentDigest: digest }, now)).resolves.toBe(false)
      await expect(store.nextGrowthMemoryReviewWork(owner, now)).resolves.toBeUndefined()
      await peer.setGrowthObservationMode(owner, 'active', 2, now)
      const draft = await publish(store)
      await peer.setGrowthObservationMode(owner, 'paused', 3, now)
      await expect(store.growthMemoryReviewCandidates(owner, now)).resolves.toEqual([draft])
      await confirm(store, draft)
      await expect(peer.hasReviewedTurn(owner, draft.key)).resolves.toBe(true)
      await expect(store.growthMemoryReviewCandidates(owner, now)).resolves.toEqual([])
      await peer.setGrowthObservationMode(owner, 'active', 4, now)
      const correction = await publish(peer)
      expect(correction.source).toEqual(source(2, 'correction'))
    })
  })

  it('publishes one reference against concurrent workers and preserves dismissal across generations', async () => {
    await runWithStores(async (store, peer, root) => {
      await prepare(store, source(2))
      const work = (await store.nextGrowthMemoryReviewWork(owner, now))!
      const decisions = await Promise.all([store, peer].map(actor =>
        actor.finishGrowthMemoryReviewWork(owner, work, { kind: 'ready', contentDigest: digest }, now)))
      expect(decisions.filter(Boolean)).toHaveLength(1)
      const [draft] = await peer.growthMemoryReviewCandidates(owner, now)
      expect(draft).toMatchObject({ key: JSON.stringify([sessionId, 2, start + 2]), source: source(2), createdAt: now, contentDigest: digest, reviewRevision: 1 })
      expect(Object.keys(draft!).sort()).toEqual(['contentDigest', 'createdAt', 'id', 'key', 'reviewRevision', 'source'])
      await store.close()
      const sqlite = new DatabaseSync(join(root, owner, 'memories.v1.sqlite'), { readOnly: true })
      try {
        expect(sqlite.prepare('PRAGMA user_version').get()).toMatchObject({ user_version: 1 })
        expect(sqlite.prepare('SELECT candidate_id, content_digest, status FROM memory_growth_review_work_v1').all())
          .toEqual([{ candidate_id: draft!.id, content_digest: digest, status: 'ready' }])
      } finally { sqlite.close() }
      await expect(store.growthMemoryReviewCandidates(owner, now)).resolves.toEqual([draft])
      await expect(store.isGrowthMemoryReviewCandidateCurrent(owner, draft!, now)).resolves.toBe(true)
      await expect(store.isGrowthMemoryReviewCandidateCurrent(owner, { ...draft!, contentDigest: 'b'.repeat(64) }, now)).resolves.toBe(false)
      await peer.dismissGrowthMemoryReviewCandidate(owner, draft!, now)
      await expect(store.hasReviewedTurn(owner, draft!.key)).resolves.toBe(true)
      await expect(confirm(store, draft!)).rejects.toMatchObject({ code: 'conflict' })
      await store.setGrowthMemoryReviewEnabled(owner, false, 1, now)
      await store.setGrowthMemoryReviewEnabled(owner, true, 2, now)
      const replay = await store.nextGrowthMemoryReviewWork(owner, now)
      if (replay) await store.finishGrowthMemoryReviewWork(owner, replay, { kind: 'ready', contentDigest: digest }, now)
      await expect(peer.growthMemoryReviewCandidates(owner, now)).resolves.toEqual([])
      await expect(peer.nextGrowthMemoryReviewWork(owner, now)).resolves.toBeUndefined()
    })
  })

  it('shares exact dismissal and origin deduplication with the existing retained queue', async () => {
    await runWithStores(async (store, peer) => {
      const early = source(2)
      const existing = source(4)
      const independent = source(6)
      const earlyKey = JSON.stringify([early.sessionId, early.seq, early.time])
      const existingKey = JSON.stringify([existing.sessionId, existing.seq, existing.time])
      await prepare(store, early, existing, independent)
      await expect(peer.dismissGrowthMemoryReviewSource(owner, JSON.stringify([early.sessionId, early.seq, early.time + 1]), now)).resolves.toBe(false)
      await expect(peer.dismissGrowthMemoryReviewSource(owner, earlyKey, now)).resolves.toBe(true)
      await expect(store.hasReviewedTurn(owner, earlyKey)).resolves.toBe(true)
      const receipt = await store.setTurnRetention(owner, true)
      const item = createMemoryItem({ id: 'existing-turn', principalId: owner, sessionId, scope: 'session',
        source: 'confirmed-suggestion', content: 'existing fixture', createdAt: now, updatedAt: now })
      await expect(store.retainTurnCandidate(owner, item, existingKey, receipt.revision, now)).resolves.toMatchObject({ key: existingKey })
      for (const source of [early, existing]) {
        const work = await peer.nextGrowthMemoryReviewWork(owner, now)
        expect(work?.source).toEqual(source)
        await peer.finishGrowthMemoryReviewWork(owner, work!, { kind: 'ready', contentDigest: digest }, now)
        await expect(store.growthMemoryReviewCandidates(owner, now)).resolves.toEqual([])
      }
      const draft = await publish(peer)
      expect(draft.source).toEqual(independent)
      await expect(store.retainTurnCandidate(owner, { ...item, id: 'duplicate-turn' }, draft.key, receipt.revision, now)).resolves.toBeUndefined()
      await expect(store.readTurnQueue(owner, now)).resolves.toMatchObject({ candidates: [{ key: existingKey }] })
    })
  })

  it('revocation resets review and candidate together and rolls back a stale confirmation', async () => {
    await runWithStores(async (store, peer, root) => {
      await prepare(store, source(2))
      const original = await publish(store)
      await peer.setGrowthMemoryReviewEnabled(owner, false, 1, now)
      await peer.setGrowthMemoryReviewEnabled(owner, true, 2, now)
      const draft = await publish(peer)
      expect(draft.id).not.toBe(original.id)
      await expect(store.isGrowthMemoryReviewCandidateCurrent(owner, original, now)).resolves.toBe(false)
      await expect(confirm(store, original)).rejects.toMatchObject({ code: 'conflict' })
      await peer.setGrowthObservationMode(owner, 'off', 1, now)
      await expect(store.growthMemoryReviewState(owner, now)).resolves.toEqual({ enabled: false, revision: 4, pending: 0 })
      await expect(confirm(store, draft)).rejects.toMatchObject({ code: 'conflict' })
      await expect(peer.load(owner)).resolves.toEqual({ version: 1, items: [] })
      await expect(peer.hasReviewedTurn(owner, draft.key)).resolves.toBe(false)
      const sqlite = new DatabaseSync(join(root, owner, 'memories.v1.sqlite'), { readOnly: true })
      try { expect(sqlite.prepare('SELECT count(*) AS count FROM memory_growth_review_work_v1').get()).toEqual({ count: 0 }) }
      finally { sqlite.close() }
    })
  })

  it('backs off a failed source read and reserves queue capacity shared with older retained suggestions', async () => {
    await runWithStores(async (store, peer) => {
      await prepare(store, source(2), source(4))
      const failed = (await store.nextGrowthMemoryReviewWork(owner, now))!
      await expect(store.finishGrowthMemoryReviewWork(owner, failed, { kind: 'retry' }, now)).resolves.toBe(true)
      await expect(peer.nextGrowthMemoryReviewWork(owner, now)).resolves.toMatchObject({ source: source(4) })
      const draft = await publish(store)
      const retention = await store.setTurnRetention(owner, true)
      for (let index = 0; index < MAX_PENDING_MEMORY_SUGGESTIONS; index += 1) {
        const id = `existing-${index}`
        const item = createMemoryItem({ id, principalId: owner, sessionId, scope: 'session',
          source: 'confirmed-suggestion', content: 'existing fixture', createdAt: now, updatedAt: now })
        const result = await peer.retainTurnCandidate(owner, item, JSON.stringify([sessionId, 100 + index, now]), retention.revision, now)
        if (index === MAX_PENDING_MEMORY_SUGGESTIONS - 1) expect(result).toBeUndefined()
        else expect(result?.item.id).toBe(id)
      }
      const later = now + 60 * 60_000
      await expect(store.nextGrowthMemoryReviewWork(owner, later)).resolves.toBeUndefined()
      await expect(peer.dismissGrowthMemoryReviewCandidate(owner, draft, later)).resolves.toBe(true)
      await expect(store.nextGrowthMemoryReviewWork(owner, later)).resolves.toMatchObject({ source: source(2) })
      await expect(store.isGrowthMemoryReviewWorkCurrent(owner, failed, now)).resolves.toBe(false)
    })
  })

  it('retires an expired browser reference across a clock rollback without promoting it again', async () => {
    await runWithStores(async (store, peer) => {
      await prepare(store, source(2))
      const draft = await publish(store)
      const expired = now + TURN_CANDIDATE_RETENTION_MS
      await expect(peer.isGrowthMemoryReviewCandidateCurrent(owner, draft, expired)).resolves.toBe(false)
      await expect(store.isGrowthMemoryReviewCandidateCurrent(owner, draft, now)).resolves.toBe(false)
      await expect(confirm(store, draft)).rejects.toMatchObject({ code: 'conflict' })
      await expect(store.nextGrowthMemoryReviewWork(owner, now)).resolves.toBeUndefined()
    })
  })
})
