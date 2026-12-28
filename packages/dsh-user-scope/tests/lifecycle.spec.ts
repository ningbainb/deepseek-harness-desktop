import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { SessionId as DshSessionId } from '@deepseek-ai/dsh-session'
import { FixtureSessionData, SessionStore, enterFixtureSession } from '../../../shared/tests/session-fixture.ts'
import type { WorkspaceRegistry } from '@deepseek-ai/dsh-workspace'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  apply,
  asSessionId,
  asWorkspaceId,
  UserScopeService,
  type AccessScope,
} from '../src/index.ts'

interface WorkspaceRow {
  id: string
  sessionIds: readonly string[]
}

interface Fixture {
  ctx: Context
  service: UserScopeService
  workspaces: WorkspaceRow[]
}

let root: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'dsh-user-scope-lifecycle-'))
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

async function fixture(): Promise<Fixture> {
  const ctx = new Context()
  await ctx.plugin(FixtureSessionData)
  await ctx.plugin(SessionStore)
  const workspaces: WorkspaceRow[] = []
  ctx.provide('workspaceRegistry', {
    list: () => workspaces,
  } as unknown as WorkspaceRegistry)
  apply(ctx, { rootDir: root, now: () => 100 })
  const service = ctx.get('userScope')
  if (!(service instanceof UserScopeService)) throw new Error('user-scope service is missing')
  await service.ready()
  return { ctx, service, workspaces }
}

async function startAgent(ctx: Context, id: ReturnType<typeof DshSessionId>) {
  await ctx.serial('agent/created', { agent: { id, session: { id } } as Agent, source: 'startup' })
}

async function eventually(check: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    if (check()) return
    await new Promise<void>(resolve => setTimeout(resolve, 5))
  }
  throw new Error('ownership was not persisted')
}

describe('user-scope session lifecycle', () => {
  it('recognizes locally registered workspaces before session attachment without granting remote access', async () => {
    const { service, workspaces } = await fixture()
    const workspaceId = asWorkspaceId('workspace-before-attachment')!
    const local = { principalId: service.localPrincipal().id, source: 'desktop' as const }
    expect(service.canAccess(local, { kind: 'workspace', workspaceId }).allowed).toBe(false)
    workspaces.push({ id: workspaceId, sessionIds: [] })
    expect(service.canAccess(local, { kind: 'workspace', workspaceId }).allowed).toBe(true)
    const bound = await service.bindDevice('device-ungranted-workspace')
    expect(service.canAccess({ ...bound, source: 'remote' }, { kind: 'workspace', workspaceId }).allowed).toBe(false)
    expect(service.canAccess({ ...local, principalId: bound.principalId }, { kind: 'workspace', workspaceId }).allowed).toBe(false)
    workspaces.length = 0
    expect(service.canAccess(local, { kind: 'workspace', workspaceId }).allowed).toBe(false)
  })

  it('waits for this session ownership write before the first tool snapshot', async () => {
    const { ctx, service } = await fixture()
    const update = service.store.updateOwnership.bind(service.store)
    let release!: () => void
    const writing = new Promise<void>(resolve => { release = resolve })
    vi.spyOn(service.store, 'updateOwnership').mockImplementationOnce(async change => {
      await writing
      return update(change)
    })
    const session = enterFixtureSession(ctx, DshSessionId('session-new'), { meta: { createdAt: 7 } })
    const canRead = () => service.canAccess(service.desktopScope()!, { kind: 'session', sessionId: asSessionId(String(session.id))! }).allowed
    const visible = startAgent(ctx, session.id).then(canRead)
    try {
      await startAgent(ctx, DshSessionId('session-other'))
      expect(canRead()).toBe(false)
    } finally {
      release()
    }
    const captured = await visible
    await eventually(canRead)
    expect(captured).toBe(true)
  })

  it('keeps a failed session write denied without rejecting agent startup', async () => {
    const { ctx, service } = await fixture()
    vi.spyOn(service.store, 'updateOwnership').mockRejectedValueOnce(new Error('unavailable'))
    const session = enterFixtureSession(ctx, DshSessionId('session-unwritten'), { meta: { createdAt: 7 } })
    await startAgent(ctx, session.id)
    expect(service.canAccess(service.desktopScope()!, { kind: 'session', sessionId: asSessionId(String(session.id))! }).allowed).toBe(false)
  })

  it.each([false, true])('registers sessions that were already live when the authority mounts (existing profile: %s)', async existingProfile => {
    const existing = existingProfile ? (await fixture()).service.localPrincipal().id : undefined
    const ctx = new Context()
    await ctx.plugin(FixtureSessionData)
    await ctx.plugin(SessionStore)
    const session = enterFixtureSession(ctx, DshSessionId('session-before-scope'), { meta: { createdAt: 7 } })
    const workspaces: WorkspaceRow[] = [{ id: 'workspace-before-scope', sessionIds: [String(session.id)] }]
    ctx.provide('workspaceRegistry', { list: () => workspaces } as unknown as WorkspaceRegistry)
    apply(ctx, { rootDir: root, now: () => 100 })
    const service = ctx.get('userScope')
    if (!(service instanceof UserScopeService)) throw new Error('user-scope service is missing')
    await service.ready()

    if (existing) expect(service.localPrincipal().id).toBe(existing)
    await eventually(() => service.snapshot().sessions.some(item => String(item.sessionId) === String(session.id)))
    expect(service.snapshot().sessions).toContainEqual(expect.objectContaining({
      sessionId: asSessionId('session-before-scope'),
      workspaceId: asWorkspaceId('workspace-before-scope'),
      createdByPrincipalId: service.localPrincipal().id,
      createdAt: 7,
    }))
  })

  it('records a remote-created session under the current paired principal and workspace', async () => {
    const { ctx, service, workspaces } = await fixture()
    const bound = await service.bindDevice('device-lifecycle')
    await service.grantWorkspace(bound.principalId, 'workspace-remote')
    const sessionId = asSessionId('session-remote-lifecycle')!
    workspaces.push({ id: 'workspace-remote', sessionIds: [String(sessionId)] })
    const scope: AccessScope = { principalId: bound.principalId, deviceId: bound.deviceId, source: 'remote' }

    service.run(scope, () => {
      enterFixtureSession(ctx, DshSessionId(String(sessionId)), { meta: { createdAt: 9 } })
    })

    await eventually(() => service.snapshot().sessions.some(item => item.sessionId === sessionId))
    expect(service.snapshot().sessions).toContainEqual(expect.objectContaining({
      sessionId,
      workspaceId: asWorkspaceId('workspace-remote'),
      createdByPrincipalId: bound.principalId,
      createdAt: 9,
    }))
  })

  it('does not create an unscoped remote ownership record when workspace resolution is absent', async () => {
    const { ctx, service } = await fixture()
    const bound = await service.bindDevice('device-without-workspace')
    const scope: AccessScope = { principalId: bound.principalId, deviceId: bound.deviceId, source: 'remote' }
    const sessionId = asSessionId('session-without-workspace')!

    service.run(scope, () => { enterFixtureSession(ctx, DshSessionId(String(sessionId))) })
    await new Promise<void>(resolve => setTimeout(resolve, 25))

    expect(service.snapshot().sessions.some(item => item.sessionId === sessionId)).toBe(false)
  })
})
