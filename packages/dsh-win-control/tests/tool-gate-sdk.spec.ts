import { expect, it, vi } from 'vitest'
import { FixtureSessionData, SessionStore, enterFixtureSession, loadToolSdk } from './tool-sdk-adapter.ts'
import { defaultSettings } from '../src/core/settings.ts'
import { BRIDGE_TOOL_PREFIX, REVEAL_TOOL_NAME, WinControlGate, collectBridgedCatalog } from '../src/host/tool-gate.ts'

it('isolates native SDK tool declarations and dispatch across grants, lazy reveal and revocation', async () => {
  const { Context, createScope, ToolCallId, services } = await loadToolSdk()
  const ctx = new Context()
  const settings = defaultSettings()
  const gate = new WinControlGate({ ctx, home: 'unused', getSettings: () => settings })
  const first = BRIDGE_TOOL_PREFIX + 'fixture_one'
  const second = BRIDGE_TOOL_PREFIX + 'fixture_two'
  const called = vi.fn(() => ({ ok: true }))
  const fixture = (name: string) => ctx.tools.register({
    name, description: 'In-memory test fixture', parameters: { type: 'object', properties: {} },
    output: { schema: { type: 'object' }, render: () => [{ type: 'text', text: 'fixture' }] },
    execute: called,
  })
  type Session = ReturnType<typeof enterFixtureSession>
  const open = (parent?: Session, origin: 'subagent' | 'side' = 'subagent') => {
    const session = enterFixtureSession(ctx, undefined, parent ? { meta: { origin, parentSession: parent.id } } : {})
    const agent = { id: session.id, session }
    const scope = createScope(ctx, agent)
    Object.assign(agent, { ctx: scope.ctx })
    ctx.emit('agent/created', { agent })
    return agent
  }
  type Agent = ReturnType<typeof open>
  const visible = (agent: Agent) => ctx.tools.getAll(agent)
    .map((entry: { name: string }) => entry.name)
    .filter((name: string) => name === REVEAL_TOOL_NAME || name.startsWith(BRIDGE_TOOL_PREFIX))
    .sort()
  let index = 0
  const call = async (agent: Agent, name: string, args = {}) => {
    const { results } = await ctx.tools.execute({
      agent, signal: new AbortController().signal, log: { turn: 1, step: ++index },
      calls: [{ type: 'tool-call', id: ToolCallId('gate-' + index), name, arguments: JSON.stringify(args) }],
    })
    expect(results).toHaveLength(1)
    return results[0].result
  }
  let stop: (() => void) | undefined
  try {
    await ctx.plugin(FixtureSessionData)
    await ctx.plugin(SessionStore)
    for (const service of services) await ctx.plugin(service)
    fixture(first)
    stop = gate.mount()
    const owner = open()
    const unrelated = open()
    const child = open(owner.session)
    const side = open(owner.session, 'side')
    fixture(second)
    expect(collectBridgedCatalog(ctx.tools).map(entry => entry.name)).toEqual([first, second])
    for (const agent of [owner, unrelated, child, side]) expect(visible(agent)).toEqual([])
    expect(ctx.tools.checkGuards({ agent: owner, name: first })?.reason).toContain('尚未授权')
    expect((await call(owner, first)).isError).toBe(true)
    expect(called).not.toHaveBeenCalled()

    gate.setSessionGrant(owner.id, true)
    expect(visible(owner)).toEqual([REVEAL_TOOL_NAME])
    expect(visible(child)).toEqual([REVEAL_TOOL_NAME])
    expect(visible(side)).toEqual([])
    expect(ctx.tools.checkGuards({ agent: owner, name: first })?.reason).toContain(REVEAL_TOOL_NAME)
    expect((await call(owner, REVEAL_TOOL_NAME, { names: ['fixture_one'] })).value.revealed).toEqual([first])
    expect(visible(owner)).toEqual([first, REVEAL_TOOL_NAME])
    expect(visible(child)).toEqual([REVEAL_TOOL_NAME])
    expect(visible(unrelated)).toEqual([])
    expect((await call(owner, first)).isError).toBe(false)
    expect(called).toHaveBeenCalledOnce()

    expect((await call(child, REVEAL_TOOL_NAME)).value.revealed).toEqual([first, second])
    gate.setSessionGrant(child.id, false)
    expect(visible(child)).toEqual([])
    expect(visible(owner)).toEqual([first, REVEAL_TOOL_NAME])
    const inheriting = open(owner.session)
    expect(visible(inheriting)).toEqual([REVEAL_TOOL_NAME])
    gate.setSessionGrant(owner.id, false)
    for (const agent of [owner, unrelated, child, side, inheriting]) expect(visible(agent)).toEqual([])
    expect((await call(owner, first)).isError).toBe(true)
    expect(called).toHaveBeenCalledOnce()
    gate.setSessionGrant(owner.id, true)
    expect(visible(owner)).toEqual([REVEAL_TOOL_NAME])
    expect(visible(child)).toEqual([])

    settings.plugin.lazyTools = false
    gate.reapply()
    expect(visible(owner)).toEqual([first, second])
    expect(visible(inheriting)).toEqual([first, second])
    for (const agent of [unrelated, child, side]) expect(visible(agent)).toEqual([])
    gate.setSessionGrant(owner.id, false)
    expect(visible(owner)).toEqual([])
    expect(visible(inheriting)).toEqual([])
  } finally {
    stop?.()
    await ctx.fiber.dispose()
  }
})
