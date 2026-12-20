import type { IncomingMessage, ServerResponse } from 'node:http'
import { Readable } from 'node:stream'
import type { AccessScope, PrincipalId } from '@ningbainb/dsh-user-scope'
import { expect, it, vi } from 'vitest'
import { MemoryService } from '../src/core/service.ts'
import type { GrowthObservationState } from '../src/core/growth-observations.ts'
import { MemoryValidationError } from '../src/core/schema.ts'
import { makeMemoryRoutes } from '../src/routes.ts'
import type { MemoryStore } from '../src/store.ts'

const owner = 'owner-growth' as PrincipalId
const desktop = { source: 'desktop', principalId: owner } as const
const endpoint = '/api/dsh-memory/growth-observations'
const off = { mode: 'off', revision: 0, corrections: 0, memoryRequests: 0 } as const
const active = { ...off, mode: 'active', revision: 1 } as const

function fixture() {
  let currentScope: AccessScope | undefined = desktop
  let workspaceId = 'workspace-growth'
  let state: GrowthObservationState = off
  const store = {
    growthObservationState: vi.fn(async () => state),
    setGrowthObservationMode: vi.fn(async (_owner: PrincipalId, mode: string, revision: number) => {
      if (revision !== state.revision) throw new MemoryValidationError('changed', 'conflict')
      if (mode === 'active') state = active
      return state
    }),
    recordGrowthObservation: vi.fn(async () => true),
    admitGrowthCapture: vi.fn(async () => true),
  }
  const service = new MemoryService({
    store: store as unknown as MemoryStore,
    userScope: {
      availabilityState: () => 'ready',
      localPrincipal: () => ({ id: owner }),
      currentScope: () => currentScope,
      canAccess: scope => ({ allowed: scope.principalId === owner && scope.source === 'desktop' }),
      snapshot: () => ({ sessions: [{ sessionId: 'session-growth', createdByPrincipalId: owner, workspaceId }] }),
    },
    now: () => 10_000,
  })
  return {
    service, store,
    handleScope: (next: AccessScope | undefined) => { currentScope = next },
    pauseStore: () => { state = { ...off, mode: 'paused', revision: 2 } },
    moveWorkspace: () => { workspaceId = 'workspace-changed' },
  }
}

it('rejects guest catalog reads and writes before resolving the desktop owner', async () => {
  const { service } = fixture()
  const resolveOwner = vi.spyOn(service, 'desktopScope')
  const route = makeMemoryRoutes({ service }).find(candidate => candidate.kind === 'prefix')!
  for (const method of ['GET', 'POST']) {
    for (const path of ['items?view=manage&refresh=1', 'pending']) {
      const request = {
        method, url: '/api/dsh-memory/' + path,
        socket: { remoteAddress: '127.0.0.1' },
        headers: { host: '127.0.0.1:31000', 'sec-fetch-site': 'same-origin' },
      } as unknown as IncomingMessage
      const writeHead = vi.fn()
      const response = { writeHead, end: vi.fn(), destroyed: false } as unknown as ServerResponse
      await route.handler(request, response, { principal: { kind: 'guest' } } as never)
      expect(writeHead.mock.calls[0]?.[0]).toBe(403)
    }
  }
  expect(resolveOwner).not.toHaveBeenCalled()
})

it('accepts only the authenticated desktop pipe and returns current state for a stale setting', async () => {
  const { service, store, handleScope } = fixture()
  const route = makeMemoryRoutes({ service }).find(candidate => candidate.path === endpoint)!
  expect(route.kind).toBe('exact')
  async function send(body?: unknown, options: { peer?: string; site?: string; url?: string } = {}) {
    const input = Object.assign(Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]), {
      url: options.url ?? endpoint,
      method: body === undefined ? 'GET' : 'POST',
      socket: { remoteAddress: '127.0.0.1' },
      headers: { host: '127.0.0.1:31000', 'sec-fetch-site': options.site ?? 'same-origin' },
    }) as unknown as IncomingMessage
    const writeHead = vi.fn()
    const end = vi.fn()
    const response = { writeHead, end, destroyed: false } as unknown as ServerResponse
    await route.handler(input, response, { principal: { kind: options.peer ?? 'owner' } } as never)
    return { status: writeHead.mock.calls[0]?.[0], headers: writeHead.mock.calls[0]?.[1], body: JSON.parse(end.mock.calls[0][0]) }
  }

  expect(await send(undefined, { peer: 'guest' })).toMatchObject({ status: 403 })
  expect(await send(undefined, { site: 'cross-site' })).toMatchObject({ status: 403 })
  handleScope(undefined)
  expect(await send()).toMatchObject({ status: 403 })
  handleScope({ principalId: owner, source: 'remote' })
  expect(await send()).toMatchObject({ status: 403 })
  expect(store.growthObservationState).not.toHaveBeenCalled()
  handleScope(desktop)
  expect(await send(undefined, { url: endpoint + '?sessionId=other' })).toMatchObject({ status: 400 })
  expect(await send()).toMatchObject({ status: 200, headers: { 'cache-control': 'no-store' }, body: { ok: true, growth: off } })
  expect(await send({ mode: 'active', revision: 0, principalId: 'external' })).toMatchObject({ status: 400 })
  expect(await send({ mode: 'active', revision: 0 })).toMatchObject({ status: 200, body: { ok: true, growth: active } })
  expect(await send({ mode: 'off', revision: 0 })).toMatchObject({ status: 409, body: { ok: false, growth: active } })
  expect(await send({ mode: 'active', revision: -1 })).toMatchObject({ status: 400 })
  expect(store.setGrowthObservationMode).toHaveBeenCalledTimes(2)
})

it('checks the exact authorized session and workspace, and discards cached grants after external pause', async () => {
  const { service, store, pauseStore, moveWorkspace } = fixture()
  const context = service.contextFor(desktop, { sessionId: 'session-growth' })!
  const source = { sessionId: 'session-growth', workspaceId: 'workspace-growth', seq: 5, time: 9_900,
    inputSeq: 2, inputTime: 9_500, kind: 'correction' } as const

  expect(service.hasActiveGrowthObservationGrant()).toBe(false)
  await service.setGrowthObservationMode(service.localContext()!, 'active', 0)
  expect(service.getGrowthObservationGrant(context)).toEqual({ mode: 'active', revision: 1 })
  expect(await service.verifyGrowthObservationGrant(context, 1)).toBe(true)
  expect(await service.recordGrowthObservation(context, { ...source, sessionId: 'other-session' }, 1, () => true)).toBe(false)
  expect(await service.recordGrowthObservation(context, source, 1, () => false)).toBe(false)
  expect(store.recordGrowthObservation).not.toHaveBeenCalled()
  expect(await service.recordGrowthObservation(context, source, 1, () => true)).toBe(true)
  moveWorkspace()
  expect(await service.recordGrowthObservation(context, source, 1, () => true)).toBe(false)
  const moved = service.contextFor(desktop, { sessionId: 'session-growth' })!
  pauseStore()
  expect(await service.verifyGrowthObservationGrant(moved, 1)).toBe(false)
  expect(service.hasActiveGrowthObservationGrant()).toBe(false)
  expect(store.recordGrowthObservation).toHaveBeenCalledTimes(1)
})

it('admits only the locally authorized durable source and closes admission during consent revocation', async () => {
  const { service, store } = fixture()
  const settings = service.localContext()!
  const context = service.contextFor(desktop, { sessionId: 'session-growth' })!
  const source = { sessionId: context.sessionId!, workspaceId: context.workspaceId!, seq: 5, time: 9_900,
    inputSeq: 2, inputTime: 9_500, kind: 'correction' } as const
  const reference = { source, startSeq: 1, startTime: 9_400, turn: 1, inputDigest: 'a'.repeat(64) }
  expect(await service.admitGrowthCapture(context, reference, 0, () => true)).toBe(false)
  await service.setGrowthObservationMode(settings, 'active', 0)
  expect(await service.admitGrowthCapture(context, { ...reference, source: { ...source, workspaceId: 'another-workspace' } }, 1, () => true))
    .toBe(false)
  expect(await service.admitGrowthCapture(context, reference, 1, () => true)).toBe(true)

  const write = Promise.withResolvers<GrowthObservationState>()
  store.setGrowthObservationMode.mockReturnValueOnce(write.promise)
  const revocation = service.setGrowthObservationMode(settings, 'off', 1)
  expect(service.growthCaptureOwner()).toBeUndefined()
  expect(await service.admitGrowthCapture(context, reference, 1, () => true)).toBe(false)
  write.resolve({ ...off, revision: 2 })
  await revocation
  expect(service.isGrowthCaptureGrantCurrent(owner, 1)).toBe(false)
  expect(store.admitGrowthCapture).toHaveBeenCalledExactlyOnceWith(owner, reference, 1, 10_000)
})
