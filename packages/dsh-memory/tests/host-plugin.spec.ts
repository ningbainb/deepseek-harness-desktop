import { describe, expect, it, vi } from 'vitest'

const settingsMocks = vi.hoisted(() => ({
  install: vi.fn(),
}))

import { apply } from '../src/index.ts'

describe('memory host plugin', () => {
  it('does not reread the full log as a live turn streams events', async () => {
    const listeners = new Map<string, (...args: any[]) => unknown>()
    const session = { id: 'streaming-memory-fixture', header: { origin: 'manual' } }
    const scope = { principalId: 'principal-host', source: 'desktop' }
    const readSession = vi.fn(async () => ({ events: [] }))
    const ctx: any = {
      userScope: { currentScope: () => scope, availabilityState: () => 'blocked' },
      sessions: { list: () => [session] },
      sessionQuery: { readSession },
      tools: { register: () => vi.fn() },
      systemPrompt: { section: () => vi.fn(), variable: () => vi.fn() },
      on: (name: string, listener: (...args: any[]) => unknown) => { listeners.set(name, listener) },
      effect: (effect: () => unknown) => effect(),
      provide() {},
      inject() {},
    }
    apply(ctx, { version: 1, enabled: true, suggestAfterTurns: false })
    const deliver = listeners.get('session/event')!
    deliver(session, { seq: 0, type: 'turn/start' })
    for (let seq = 1; seq <= 100; seq++) deliver(session, { seq, type: 'assistant/message' })
    deliver(session, { seq: 101, type: 'turn/end' })
    expect(readSession).not.toHaveBeenCalled()
  })

  it('registers section, variable, local route and model tool', () => {
    const sections: unknown[] = []
    const variables: unknown[] = []
    const listeners = new Map<string, (this: unknown, ...args: any[]) => void>()
    const registrations: unknown[] = []
    const ctx: any = {
      settings: { installSection: settingsMocks.install },
      userScope: {
        availabilityState: () => 'ready',
        localPrincipal: () => ({ id: 'principal-host' }),
        currentScope: () => undefined,
        snapshot: () => ({ sessions: [] }),
        canAccess: () => ({ allowed: true }),
      },
      sessions: { list: () => [] },
      tools: { register: vi.fn((definition: unknown) => { registrations.push(definition); return vi.fn() }) },
      systemPrompt: {
        section: vi.fn((spec: unknown) => { sections.push(spec); return vi.fn() }),
        variable: vi.fn((name: string, provider: unknown) => { variables.push({ name, provider }); return vi.fn() }),
      },
      on: vi.fn((name: string, listener: (this: unknown, ...args: any[]) => void) => { listeners.set(name, listener) }),
      effect: (effect: () => unknown) => effect(),
      provide: vi.fn(),
      inject: vi.fn((dependencies: string[], callback: (scope: unknown) => unknown) => {
        if (dependencies.includes('settings')) return callback({ settings: ctx.settings })
        if (dependencies.includes('workspaceRegistry')) return callback({ workspaceRegistry: { list: () => [] } })
        if (dependencies.includes('webServer')) return callback({ webServer: { register: vi.fn(() => vi.fn()) } })
        return undefined
      }),
    }

    apply(ctx)

    expect(sections).toHaveLength(1)
    expect(variables).toHaveLength(1)
    expect(variables[0]).toMatchObject({ name: 'dsh_memory' })
    expect(registrations).toHaveLength(1)
    expect(ctx.provide).toHaveBeenCalledWith('memorySync', { exportMemory: expect.any(Function), importMemory: expect.any(Function) })
    expect(ctx.inject).toHaveBeenCalledWith(['webServer'], expect.any(Function))
  })
})

