import { describe, expect, it, vi } from 'vitest'
import type { MemoryConfig } from '../src/index.ts'
import { GROWTH_REPORT_MEMORY_SERVICE } from '../src/core/growth-report.ts'

const settingsMocks = vi.hoisted(() => ({
  install: vi.fn(),
}))

import { apply, MemoryService } from '../src/index.ts'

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

  it.each([
    'same turn', 'paused and resumed', 'switched owner', 'earlier close', 'inherited close', 'interrupted close',
    'live turn', 'live indented code', 'live revoked and renewed', 'live after a separate quoted message',
  ] as const)(
    'admits a passive suggestion only for authorized evidence (%s)', async scenario => {
      const config: MemoryConfig = { version: 1, enabled: true, suggestAfterTurns: true }
      const session = { id: 'session-owned', header: { id: 'session-owned', origin: 'manual' } }
      const owner = { principalId: 'principal-host', source: 'desktop' }
      let currentScope = owner
      const listeners = new Map<string, (...args: any[]) => unknown>()
      const preference = 'Remember to use a local fixture.'
      const input = scenario === 'live indented code' ? '    ' + preference : preference
      const messages = scenario === 'live after a separate quoted message' ? ['> Remember this quoted sample.', input] : [input]
      const finish = { type: 'turn/end', seq: messages.length + 1, time: 50, data: { turn: 1,
        reason: { kind: scenario === 'interrupted close' ? 'interrupted' : 'completed' },
      } }
      const events = [
        { type: 'turn/start', seq: 0, time: 10, data: { turn: 1 } },
        ...messages.map((text, index) => ({ type: 'user/message', seq: index + 1, time: 20 + index, data: {
          source: { kind: 'user' }, content: [{ type: 'text', text }],
        } })),
        finish,
      ]
      const dispose = vi.fn()
      const readEvents = vi.fn(() => events)
      const snapshot = {
        session: session.header, header: session.header,
        get events() { return readEvents() },
        inheritedEventCount: scenario === 'inherited close' ? 3 : 0,
        [Symbol.dispose]: dispose,
      }
      const pending = Promise.withResolvers<typeof snapshot>()
      const readSession = vi.fn(() => pending.promise)
      const observeSession = vi.fn(() => pending.promise)
      const flush = vi.fn(async () => true)
      const publish = vi.spyOn(MemoryService.prototype, 'suggestFromTurn').mockResolvedValue(undefined)
      const ctx: any = {
        userScope: {
          currentScope: () => currentScope, availabilityState: () => 'ready', localPrincipal: () => ({ id: owner.principalId }),
          snapshot: () => ({ sessions: [{ sessionId: session.id, createdByPrincipalId: owner.principalId }] }),
          canAccess: () => ({ allowed: true }),
        },
        sessions: { list: () => [session], flush },
        sessionQuery: { readSession, observeSession },
        tools: { register: () => () => {} },
        systemPrompt: { section: () => () => {}, variable: () => () => {} },
        on: (name: string, listener: (...args: any[]) => unknown) => { listeners.set(name, listener) },
        effect: (effect: () => unknown) => effect(),
        provide() {},
        inject() {},
      }
      try {
        apply(ctx, config)
        const deliver = listeners.get('session/event')!
        const live = scenario.startsWith('live ')
        if (live) for (const event of events.slice(0, -1)) deliver(session, event)
        const close = () => deliver(session, scenario === 'earlier close' ? { ...finish, seq: 5 } : finish)
        if (!live) close()
        if (scenario === 'paused and resumed' || scenario === 'live revoked and renewed') {
          config.suggestAfterTurns = false
          listeners.get('loader/volatile-update')?.()
          config.suggestAfterTurns = true
          listeners.get('loader/volatile-update')?.()
        }
        if (scenario === 'switched owner') currentScope = { ...owner, principalId: 'other-owner' }
        if (live) close()
        pending.resolve(snapshot)
        await new Promise<void>(resolve => setImmediate(resolve))
        if (scenario === 'same turn' || scenario === 'live turn' || scenario === 'live after a separate quoted message') {
          expect(publish).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ scope: owner, sessionId: session.id }),
            preference, { seq: finish.seq, time: finish.time }, expect.any(Function), expect.any(Function))
          const checkpoint = publish.mock.calls[0][4]!
          expect(await checkpoint()).toBe(true)
          expect(flush).toHaveBeenCalledExactlyOnceWith(session)
        } else expect(publish).not.toHaveBeenCalled()
        expect(readSession).not.toHaveBeenCalled()
        if (live || scenario === 'interrupted close') {
          expect(observeSession).not.toHaveBeenCalled()
          expect(dispose).not.toHaveBeenCalled()
        } else {
          expect(observeSession).toHaveBeenCalledWith(session.id, expect.objectContaining({ projectionMode: 'none' }))
          expect(dispose).toHaveBeenCalledOnce()
        }
        if (scenario !== 'same turn' && scenario !== 'earlier close') expect(readEvents).not.toHaveBeenCalled()
      } finally {
        publish.mockRestore()
      }
    },
  )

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
    expect(ctx.provide).toHaveBeenCalledWith(GROWTH_REPORT_MEMORY_SERVICE, expect.any(Function))
    expect(ctx.inject).toHaveBeenCalledWith(['webServer'], expect.any(Function))
  })
})

