import type { AccessScope, PrincipalId } from '@ningbainb/dsh-user-scope'
import { expect, it, vi } from 'vitest'
import { MemoryService } from '../src/core/service.ts'
import type { GrowthMemoryReviewCandidate } from '../src/core/growth-memory-review.ts'
import type { MemoryStore, MemoryUpdateOptions } from '../src/store.ts'
import type { MemorySnapshot } from '../src/core/schema.ts'

const owner = 'conversation-review-owner' as PrincipalId
const desktop: AccessScope = { source: 'desktop', principalId: owner }
const candidate: GrowthMemoryReviewCandidate = {
  id: 'review-candidate-1',
  key: JSON.stringify(['review-session', 6, 900]),
  source: { workspaceId: 'owned-workspace', sessionId: 'review-session', seq: 6, time: 900, inputSeq: 2, inputTime: 600, kind: 'memory-request' },
  createdAt: 1_000,
  contentDigest: 'a'.repeat(64),
  reviewRevision: 1,
}

function fixture() {
  let scope: AccessScope | undefined = desktop
  let allowed = true
  let resolvedDigest = candidate.contentDigest
  const store = {
    readTurnQueue: vi.fn(async () => ({ enabled: false, revision: 0, candidates: [] })),
    growthMemoryReviewCandidates: vi.fn(async () => [candidate]),
    isGrowthMemoryReviewCandidateCurrent: vi.fn(async () => allowed),
    dismissGrowthMemoryReviewCandidate: vi.fn(async () => allowed),
    update: vi.fn(async (_owner: PrincipalId, mutate: (snapshot: MemorySnapshot, ids: Set<string>) => MemorySnapshot, _options: MemoryUpdateOptions) =>
      mutate({ version: 1, items: [] }, new Set())),
  }
  const readGrowthMemoryRequest = vi.fn(async () => ({ kind: 'ready' as const, content: 'Team meetings start on Wednesday.', contentDigest: resolvedDigest }))
  const service = new MemoryService({
    userScope: {
      availabilityState: () => 'ready',
      localPrincipal: () => ({ id: owner }),
      currentScope: () => scope,
      snapshot: () => ({ sessions: [{ sessionId: candidate.source.sessionId, workspaceId: candidate.source.workspaceId, createdByPrincipalId: owner }] }),
      canAccess: target => ({ allowed: target.principalId === owner && target.source === 'desktop' }),
    },
    store: store as unknown as MemoryStore,
    readGrowthMemoryRequest,
    now: () => 2_000,
  })
  return { service, store, readGrowthMemoryRequest,
    rawScope: (next: AccessScope | undefined) => { scope = next },
    revoke: () => { allowed = false },
    alterSource: () => { resolvedDigest = 'b'.repeat(64) },
  }
}

it('materializes scoped references only with an authenticated desktop request', async () => {
  const { service, store, readGrowthMemoryRequest, rawScope, alterSource } = fixture()
  const context = service.localContext()!
  expect((await service.listReviewableSuggestions(context)).items).toEqual([])
  rawScope(undefined)
  expect((await service.listReviewableSuggestions(context, true)).items).toEqual([])
  expect(store.growthMemoryReviewCandidates).not.toHaveBeenCalled()
  rawScope(desktop)
  expect((await service.listReviewableSuggestions(context, true)).items).toMatchObject([{
    id: candidate.id, item: { scope: 'session', sessionId: 'review-session', content: 'Team meetings start on Wednesday.' },
  }])
  expect(readGrowthMemoryRequest).toHaveBeenCalledTimes(1)
  alterSource()
  expect((await service.listReviewableSuggestions(context, true)).items).toEqual([])
  await expect(service.confirm(context, candidate.id, undefined, true)).rejects.toThrow('unavailable')
  expect(store.update).not.toHaveBeenCalled()
})

it('omits an earlier candidate dismissed while a later source is being read', async () => {
  const { service, store, readGrowthMemoryRequest } = fixture()
  const later: GrowthMemoryReviewCandidate = {
    ...candidate, id: 'review-candidate-2', key: JSON.stringify(['review-session', 10, 950]),
    source: { ...candidate.source, seq: 10, time: 950, inputSeq: 7, inputTime: 925 },
  }
  let dismissed = false
  store.growthMemoryReviewCandidates.mockImplementation(async () => dismissed ? [later] : [candidate, later])
  readGrowthMemoryRequest.mockResolvedValueOnce({
    kind: 'ready', content: 'Team meetings start on Wednesday.', contentDigest: candidate.contentDigest,
  }).mockImplementationOnce(async () => {
    dismissed = true
    return { kind: 'ready', content: 'Team reviews start on Friday.', contentDigest: later.contentDigest }
  })

  const result = await service.listReviewableSuggestions(service.localContext()!, true)
  expect(result.items).toMatchObject([{ id: later.id, item: { content: 'Team reviews start on Friday.' } }])
})

it('reuses exact turn confirmation and denies a withdrawn reference', async () => {
  const { service, store, revoke } = fixture()
  const context = service.localContext()!
  await expect(service.confirm(context, candidate.id, undefined, true)).resolves.toMatchObject({
    id: candidate.id, content: 'Team meetings start on Wednesday.', source: 'confirmed-suggestion',
  })
  expect(store.update).toHaveBeenCalledWith(owner, expect.any(Function), expect.objectContaining({
    confirmTurn: candidate.key, pendingTurn: { id: candidate.id, now: 2_000 },
  }))
  revoke()
  expect((await service.listReviewableSuggestions(context, true)).items).toEqual([])
  expect(await service.cancelReviewableSuggestion(context, candidate.id, true)).toBe(false)
  await expect(service.confirm(context, candidate.id, undefined, true)).rejects.toThrow('unavailable')
  expect(store.update).toHaveBeenCalledTimes(1)
})
