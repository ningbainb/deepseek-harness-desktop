import { Context } from '@deepseek-ai/cordis'
import { tmpdir } from 'node:os'
import { expect, it, vi } from 'vitest'
import { resolveCodeWorkspace, withEditWorkspace } from '../src/host/edit-workspace.ts'

function fixture() {
  const ctx = new Context() as Context & Record<string, unknown>
  const agent = { session: { id: 'session-a' }, workspace: { path: tmpdir() } }
  const scope = { source: 'remote', principalId: 'paired-owner', deviceId: 'device-a' }
  const canAccess = vi.fn(() => ({ allowed: true }))
  const ensure = vi.fn(async () => tmpdir())
  ctx.userScope = { currentScope: () => scope, canAccess }
  ctx.workingDirectory = { ensure }
  return { ctx, agent, scope, canAccess, ensure }
}

it('consults the paired session grant before resolving a remote read directory', async () => {
  const { ctx, agent, canAccess, ensure } = fixture()
  canAccess.mockReturnValue({ allowed: false })
  expect(await resolveCodeWorkspace(ctx, agent)).toBeUndefined()
  expect(ensure).not.toHaveBeenCalled()
})

it.each(['grant', 'device', 'session'] as const)('rechecks the %s after a pending directory resolution', async change => {
  const { ctx, agent, scope, canAccess, ensure } = fixture()
  const waiting = Promise.withResolvers<string>()
  ensure.mockImplementationOnce(() => waiting.promise)
  const resolved = resolveCodeWorkspace(ctx, agent)
  expect(ensure).toHaveBeenCalledOnce()
  if (change === 'grant') canAccess.mockReturnValue({ allowed: false })
  if (change === 'device') scope.deviceId = 'device-b'
  if (change === 'session') agent.session.id = 'session-b'
  waiting.resolve(tmpdir())
  expect(await resolved).toBeUndefined()
})

it('resolves permitted remote and unscoped local read directories', async () => {
  const { ctx, agent, scope, canAccess } = fixture()
  expect(await resolveCodeWorkspace(ctx, agent)).toBe(tmpdir())
  expect(canAccess).toHaveBeenCalledWith(scope, { kind: 'session', sessionId: 'session-a' })
  expect(await resolveCodeWorkspace(new Context(), { cwd: tmpdir() })).toBe(tmpdir())
})

it('does not fall back to a local path for a session on an execution host', async () => {
  const { ctx, agent, ensure } = fixture()
  ctx.workingDirectory = { ensure, host: () => ({ id: 'build-host', cwd: '/project' }) }
  expect(await resolveCodeWorkspace(ctx, agent)).toBeUndefined()
  expect(ensure).not.toHaveBeenCalled()
})

it('rechecks the execution host after resolution and before writing', async () => {
  const { ctx, agent, ensure } = fixture()
  const remote = { id: 'build-host', cwd: '/project' }
  let host: typeof remote | undefined
  ctx.workingDirectory = { ensure, host: () => host }
  ensure.mockImplementationOnce(async () => {
    host = remote
    return tmpdir()
  })
  expect(await resolveCodeWorkspace(ctx, agent)).toBeUndefined()
  host = undefined
  const run = vi.fn(async (_root, _agent, checkWrite) => {
    expect(checkWrite()).toBeUndefined()
    host = remote
    return checkWrite()
  })
  expect(await withEditWorkspace(ctx, { agent }, false, run)).toBe('workspace-unavailable')
  expect(run).toHaveBeenCalledOnce()
})

it('propagates cancellation even if the directory service completes normally', async () => {
  const { ctx, agent, ensure } = fixture()
  const controller = new AbortController()
  ensure.mockImplementationOnce(async () => {
    controller.abort()
    return tmpdir()
  })
  await expect(resolveCodeWorkspace(ctx, agent, controller.signal)).rejects.toMatchObject({ name: 'AbortError' })
})
