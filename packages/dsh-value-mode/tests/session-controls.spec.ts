import type { Context } from '@deepseek-ai/cordis'
import type { ToolRunContext } from '@deepseek-ai/dsh-tools'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createSessionControlTools, createSessionUsage } from '../src/core/session-controls.ts'
import { valueModeState } from '../src/core/state.ts'

function fixture() {
  const session = { id: 'session-a', header: {} } as NonNullable<ToolRunContext['agent']>['session']
  const agent = { id: session.id, session } as NonNullable<ToolRunContext['agent']>
  const scope = { source: 'desktop', principalId: 'owner' }
  const services = {
    userScope: {
      currentScope: vi.fn(() => scope),
      desktopScope: () => scope,
      canAccess: vi.fn(() => ({ allowed: true })),
      visibleSessions: vi.fn(() => [{ sessionId: session.id, createdByPrincipalId: scope.principalId }]),
    },
    sessions: { get: vi.fn(id => id === session.id ? session : undefined) },
    approval: { request: vi.fn(async (): Promise<string> => 'allowed-once') },
  }
  const ctx = { get: (name: keyof typeof services) => services[name] } as unknown as Context
  const exec = { agent, signal: new AbortController().signal } as ToolRunContext
  const selected = vi.fn(() => true)
  const config = { enabled: true, strategy: 'balanced' as const, executor: { provider: 'local', model: 'faster' }, expert: { provider: 'local', model: 'full' } }
  const usage = createSessionUsage()
  const latestDelegatedCost = vi.fn((_sessionId: string) => ({
    taskId: 'private-input-id',
    requestCount: 3,
    pricedRequests: 2,
    unknownRequests: 1,
    estimates: [{ currency: 'CNY', amount: '0.000174' }],
  }))
  const [status, set] = createSessionControlTools(ctx, {
    selected, config: () => config, defaultExpert: () => undefined, usage: usage.read, latestDelegatedCost,
  })
  return { status, set, session, config, exec, selected, services, usage, latestDelegatedCost }
}

describe('conversational Value Mode controls', () => {
  beforeEach(() => valueModeState.resetAll())

  it('reports actual token counters only for its current live session, including cached input', async () => {
    const { status, exec, session, usage } = fixture()
    usage.record(session, { inputTokens: 100, outputTokens: 20, cacheReadTokens: 30, cacheWriteTokens: 7 })
    usage.record(session, undefined)
    usage.record({} as typeof session, { inputTokens: 999, outputTokens: 999 })
    const result = await status.execute({}, exec)
    expect(result).toMatchObject({
      selected: true, enabled: true, strategy: 'balanced',
      usage: { inputTokens: 137, outputTokens: 20, reportedMessages: 1, messagesWithoutUsage: 1, coverage: 'committed-since-open' },
    })
    expect(JSON.stringify(result)).not.toContain('faster')
  })

  it('reports the local owner a labeled estimate for the latest delegated task without exposing its message id', async () => {
    const { status, exec, session, latestDelegatedCost } = fixture()
    const result = await status.execute({}, exec)
    expect(latestDelegatedCost).toHaveBeenCalledExactlyOnceWith(session.id)
    expect(result).toMatchObject({
      latestDelegatedCost: {
        coverage: 'latest-delegated-task',
        source: 'configured-route-estimate',
        requestCount: 3,
        pricedRequests: 2,
        unknownRequests: 1,
        estimates: [{ currency: 'CNY', amount: '0.000174' }],
      },
    })
    expect(JSON.stringify(result)).not.toContain('private-input-id')
  })

  it('limits an approved change to the current runtime session and preserves other override fields', async () => {
    const { set, exec, session, config, services, latestDelegatedCost } = fixture()
    valueModeState.setSessionOverride(session.id, { expert: { provider: 'different', model: 'existing' } })
    expect(await set.execute({ enabled: false, strategy: 'saver' }, exec)).toMatchObject({ enabled: false, strategy: 'saver' })
    expect(services.approval.request).toHaveBeenCalledOnce()
    expect(valueModeState.getSessionOverride(session.id)).toMatchObject({ enabled: false, strategy: 'saver', expert: { model: 'existing' } })
    expect(config).toMatchObject({ enabled: true, strategy: 'balanced' })
    expect(latestDelegatedCost).not.toHaveBeenCalled()
  })

  it('rejects remote, non-owned, and inactive sessions before requesting approval', async () => {
    const { status, set, exec, selected, services, latestDelegatedCost } = fixture()
    services.userScope.currentScope.mockReturnValueOnce({ source: 'remote', principalId: 'owner' })
    await expect(status.execute({}, exec)).rejects.toThrow('local owner')
    services.userScope.visibleSessions.mockReturnValueOnce([])
    await expect(set.execute({ enabled: false }, exec)).rejects.toThrow('local owner')
    selected.mockReturnValueOnce(false)
    await expect(set.execute({ enabled: false }, exec)).rejects.toThrow('Select Value Mode')
    expect(services.approval.request).not.toHaveBeenCalled()
    expect(latestDelegatedCost).not.toHaveBeenCalled()
  })

  it('leaves the override alone if approval is denied or the live session changes while awaiting it', async () => {
    const { set, exec, session, services } = fixture()
    services.approval.request.mockResolvedValueOnce('rejected').mockImplementationOnce(async () => {
      services.sessions.get.mockReturnValue(undefined)
      return 'allowed-once'
    })
    await expect(set.execute({ enabled: false }, exec)).rejects.toThrow('not approved')
    await expect(set.execute({ enabled: false }, exec)).rejects.toThrow('local owner')
    expect(valueModeState.getSessionOverride(session.id)).toBeUndefined()
  })
})
