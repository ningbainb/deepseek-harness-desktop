import type { Context } from '@deepseek-ai/cordis'
import type { ToolRunContext } from '@deepseek-ai/dsh-tools'
import { describe, expect, it, vi } from 'vitest'
import { createConversationSettingsTool } from '../src/mcp-sync/conversation-settings.ts'

const signal = new AbortController().signal
const hidden = 'synthetic-secret-value'

function fixture() {
  const session = { id: 'session-a', header: { origin: 'user' } }
  const agent = { session }
  const scope = { principalId: 'owner', source: 'desktop' }
  const userScope = {
    availabilityState: () => 'ready',
    currentScope: () => scope,
    localPrincipal: () => ({ id: 'owner' }),
    canAccess: () => ({ allowed: true }),
    visibleSessions: () => [{ sessionId: session.id, createdByPrincipalId: 'owner' }],
  }
  let revision = 1
  let visible = true
  const settings = {
    documentPath: 'fixture-profile/cordis.patch.yml',
    writable: true,
    describe: vi.fn(() => [{ ns: 'pet', revision, value: { visible, unrelatedField: hidden } }]),
    mutate: vi.fn(async (_ns, ops, expected) => {
      if (revision !== expected) throw Object.assign(new Error(hidden), { code: 'SETTINGS_CONFLICT' })
      visible = ops[0].value
      revision++
    }),
  }
  const approval = { request: vi.fn(async (_input: unknown) => 'allowed-once') }
  const ctx = {
    sessions: { get: () => session },
    get: (name: string) => ({ approval, userScope, settings: new Proxy(settings, {}) })[name],
  } as unknown as Context
  const tool = createConversationSettingsTool(ctx)
  const exec = { callId: 'test', agent, signal } as unknown as ToolRunContext
  return { scope, settings, approval, tool, exec, changeRevision: () => revision++ }
}

describe('conversation settings allowlist', () => {
  it('reads only a selected safe field through redaction', async () => {
    const { settings, tool, exec } = fixture()
    expect(await tool.execute({ action: 'read', setting: 'petVisibility' }, exec)).toEqual({ setting: 'petVisibility', value: true })
    expect(settings.describe).toHaveBeenCalledWith({ redactSecrets: true })
    await expect(tool.execute({ action: 'read', setting: 'unrelatedField' }, exec)).rejects.toThrow('"setting" must be one of')
  })

  it('requires local owner authority and a one-time approval to change one whitelisted field', async () => {
    const { scope, settings, approval, tool, exec } = fixture()
    const input = { action: 'set', setting: 'petVisibility', value: false }
    approval.request.mockResolvedValueOnce('allowed-always')
    await expect(tool.execute(input, exec)).rejects.toThrow('not approved')
    expect(settings.mutate).not.toHaveBeenCalled()
    await expect(tool.execute(input, exec)).resolves.toEqual({ setting: 'petVisibility', value: false })
    expect(settings.mutate).toHaveBeenCalledWith('pet', [{ op: 'set', path: ['visible'], value: false }], 1)
    scope.source = 'remote'
    await expect(tool.execute(input, exec)).rejects.toThrow('local owner')
  })

  it('declines stale approval and does not echo SDK error text', async () => {
    const { approval, settings, tool, exec, changeRevision } = fixture()
    approval.request.mockImplementationOnce(async () => { changeRevision(); return 'allowed-once' })
    await expect(tool.execute({ action: 'set', setting: 'petVisibility', value: false }, exec))
      .rejects.toThrow('changed while approval was open')
    expect(settings.mutate).not.toHaveBeenCalled()
  })
})
