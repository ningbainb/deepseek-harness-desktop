import { Context, createScope } from './session-sdk-fixture.ts'
import type { ToolDefinition, ToolRegistry, ToolRunContext } from '@deepseek-ai/dsh-tools'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { capabilityIndex, createCapabilityBridge } from '../src/capability-request.ts'
import type { ConversationConnector } from '../src/connectors/conversation-connector.ts'
import { tencentDocsDefinitions, type withTencentDocsClient } from '../src/connectors/scoped-tencent-docs.ts'

type Source = Pick<ToolRegistry, 'get' | 'getAll'>
type Entry = { tool: ToolDefinition; source?: Source }

const simpleTool = (name: string): ToolDefinition => ({
  name, description: 'fixture', parameters: { type: 'object' },
  output: { schema: { type: 'string' }, render: () => [] },
  execute: vi.fn(async () => 'ran'),
})

function fixture() {
  const global = new Map<string, Entry>()
  const session = { id: 'session-1', header: {} }
  const other = { id: 'session-2', header: {} }
  const scope = { source: 'desktop', principalId: 'local' }
  const authority = {
    availabilityState: () => 'ready',
    localPrincipal: () => ({ id: 'local' }),
    currentScope: vi.fn(() => scope),
    desktopScope: () => scope,
    canAccess: () => ({ allowed: true }),
    visibleSessions: vi.fn(() => [session, other].map(({ id }) => ({ sessionId: id, createdByPrincipalId: 'local' }))),
  }
  const approval = { request: vi.fn(async (_request: unknown): Promise<string> => 'allowed-once') }
  const agents = new Map<string, object>()
  const services = { userScope: authority, approval, agents: { get: (id: string) => agents.get(id) } }
  function include(table: Map<string, Entry>, source: Source) {
    const definitions = source.getAll()
    for (const tool of definitions) {
      if (table.has(tool.name)) throw new Error('duplicate')
      table.set(tool.name, { tool, source })
    }
    return () => { for (const tool of definitions) table.delete(tool.name) }
  }
  const tools = {
    include: (source: Source) => include(global, source),
    get(name: string, owner?: { scoped: Map<string, Entry> }) {
      const entry = owner?.scoped.get(name) ?? global.get(name)
      return entry?.source ? entry.source.get(name, owner) : entry?.tool
    },
  }
  const ctx = {
    tools, sessions: { get: (id: string) => [session, other].find(value => value.id === id) },
    get: (key: keyof typeof services) => services[key],
  } as unknown as Context
  function agentFor(ownSession: typeof session) {
    const scoped = new Map<string, Entry>()
    const parent = new Context()
    parent.provide('tools', { include: (source: Source) => include(scoped, source) } as never)
    parent.provide('agents', services.agents as never)
    const agent = { id: ownSession.id, session: ownSession, scoped, ctx: parent }
    agent.ctx = createScope(parent, agent).ctx
    agents.set(agent.id, agent)
    onTestFinished(async () => { await parent.fiber.dispose() })
    return agent
  }
  const a = agentFor(session), b = agentFor(other)
  const execFor = (agent: typeof a, signal = new AbortController().signal) => ({
    agent, signal, callId: 'fixture-call',
  }) as unknown as ToolRunContext
  const exec = execFor(a), second = execFor(b)
  const item: { selection: ConversationConnector } = { selection: { state: 'available', revision: 'first' } }
  const registry = {
    conversationConnector: vi.fn(async () => item.selection),
    conversationConnectorAuthorization: vi.fn(async () => 'Bearer fixture-token'),
  }
  const connectorTool = simpleTool('mcp__connector_tencent-docs__search_doc')
  const prepare = vi.fn(async (..._args: unknown[]) => [connectorTool])
  const bridge = createCapabilityBridge(ctx, registry, prepare)
  return { bridge, tool: bridge.tool, exec, execFor, second, global, a, b, authority, approval, item, registry, prepare, connectorTool, agents }
}

describe('Desktop conversation capability request', () => {
  it('uses a bounded ASCII catalog for the recognized capabilities', () => {
    const index = capabilityIndex(['tencent-docs', 'pdf-image', 'office-files', 'data-analysis', 'document-read', 'file-organize', 'browser-desktop'])
    expect(Buffer.byteLength(index)).toBeLessThan(450)
    expect(index).toMatch(/^[-\x20-\x7e]+$/u)
    expect(index).toContain('browser-desktop')
  })

  it('reports readiness and lists only mounted groups without touching a connector', async () => {
    const { bridge, tool, exec, global, approval, prepare } = fixture()
    global.set('doc_read', { tool: simpleTool('doc_read') })
    expect(bridge.index(exec.agent)).toContain('document-read')
    expect(bridge.index(exec.agent)).not.toContain('pdf-image')
    await expect(tool.execute({ capability: 'document-read', action: 'status' }, exec)).resolves.toEqual({
      capability: 'document-read', state: 'connected', tools: ['doc_read'],
    })
    await expect(tool.execute({ capability: 'tencent-docs', action: 'status' }, exec)).resolves.toEqual({ capability: 'tencent-docs', state: 'available' })
    expect(prepare).not.toHaveBeenCalled()
    expect(approval.request).not.toHaveBeenCalled()
  })

  it('prepares Tencent Docs after exact approval and admits it only in this live SDK agent scope', async () => {
    const { bridge, tool, exec, second, approval, prepare, a, b, connectorTool } = fixture()
    approval.request.mockResolvedValueOnce('rejected')
    await expect(tool.execute({ capability: 'tencent-docs', action: 'enable' }, exec)).rejects.toThrow('not approved')
    expect(prepare).not.toHaveBeenCalled()
    await expect(tool.execute({ capability: 'tencent-docs', action: 'enable' }, exec)).resolves.toEqual({
      capability: 'tencent-docs', state: 'connected', tools: [connectorTool.name],
    })
    expect(approval.request).toHaveBeenLastCalledWith(expect.objectContaining({ callId: 'fixture-call', agent: a }))
    expect(prepare.mock.calls[0]?.slice(0, 3)).toEqual([a.ctx, a, 'first'])
    expect(a.scoped.get(connectorTool.name)?.tool).toBe(connectorTool)
    expect(a.scoped.get(connectorTool.name)?.source?.get(connectorTool.name, a)).toBe(connectorTool)
    expect(a.scoped.get(connectorTool.name)?.source?.getAll(b)).toEqual([])
    expect(b.scoped.size).toBe(0)
    await expect(tool.execute({ capability: 'tencent-docs', action: 'status' }, second)).resolves.toMatchObject({ state: 'available' })
    bridge.release(exec.agent!)
    expect(a.scoped.size).toBe(0)
  })

  it('never asks for bypassed ownership or unavailable connector authorization', async () => {
    const { bridge, tool, exec, approval, item, authority, prepare } = fixture()
    authority.currentScope.mockReturnValueOnce({ source: 'remote', principalId: 'local' })
    expect(bridge.index(exec.agent)).toBe('')
    authority.visibleSessions.mockReturnValueOnce([])
    await expect(tool.execute({ capability: 'tencent-docs', action: 'enable' }, exec)).rejects.toThrow('local owner')
    item.selection = { state: 'setup-required' }
    await expect(tool.execute({ capability: 'tencent-docs', action: 'enable' }, exec)).resolves.toMatchObject({ state: 'setup-required' })
    item.selection = { state: 'unavailable' }
    await expect(tool.execute({ capability: 'tencent-docs', action: 'enable' }, exec)).resolves.toMatchObject({ state: 'unavailable' })
    expect(approval.request).not.toHaveBeenCalled()
    expect(prepare).not.toHaveBeenCalled()
  })

  it('drops consent when the connector profile or authorization changes before approval', async () => {
    const { tool, exec, item, approval, prepare } = fixture()
    approval.request.mockImplementationOnce(async () => {
      item.selection = { state: 'available', revision: 'rotated' }
      return 'allowed-once'
    })
    await expect(tool.execute({ capability: 'tencent-docs', action: 'enable' }, exec)).rejects.toThrow('configuration changed')
    expect(prepare).not.toHaveBeenCalled()
  })

  it('hot-enables locally registered tools for the next step of just the approved conversation', async () => {
    const { bridge, tool, exec, second, global, approval, agents, authority } = fixture()
    const pdf = simpleTool('pdf_process')
    const stop = bridge.local.service.register('pdf-image', [pdf])
    const registered = global.get(pdf.name)!
    const visible = (execution: ToolRunContext) => registered.source!.get(pdf.name, execution.agent) === registered.tool
    expect(visible(exec)).toBe(false)
    expect(registered.source!.getAll(exec.agent)).toEqual([])
    await expect(registered.tool.execute({}, exec)).rejects.toThrow('needs approval')
    await expect(tool.execute({ capability: 'pdf-image', action: 'enable' }, exec)).resolves.toEqual({
      capability: 'pdf-image', state: 'connected', tools: ['pdf_process'],
    })
    expect(approval.request).toHaveBeenCalledOnce()
    expect(visible(exec)).toBe(true)
    expect(registered.source!.getAll(exec.agent)).toEqual([registered.tool])
    expect(visible(second)).toBe(false)
    authority.currentScope.mockReturnValueOnce({ source: 'remote', principalId: 'local' })
    expect(visible(exec)).toBe(false)
    await expect(registered.tool.execute({}, exec)).resolves.toBe('ran')
    await expect(registered.tool.execute({}, second)).rejects.toThrow('needs approval')
    agents.set(exec.agent!.id, { ...exec.agent })
    expect(visible(exec)).toBe(false)
    stop()
    expect(global.has(pdf.name)).toBe(false)
  })

  it('discards a local grant when the exact tool registration changes during consent', async () => {
    const { bridge, tool, exec, approval } = fixture()
    const stop = bridge.local.service.register('pdf-image', [simpleTool('pdf_process')])
    approval.request.mockImplementationOnce(async () => {
      stop()
      bridge.local.service.register('pdf-image', [simpleTool('image_process')])
      return 'allowed-once'
    })
    await expect(tool.execute({ capability: 'pdf-image', action: 'enable' }, exec)).rejects.toThrow('configuration changed')
    await expect(tool.execute({ capability: 'pdf-image', action: 'status' }, exec)).resolves.toMatchObject({ state: 'available' })
  })

  it('honors SDK producer scopes when two presets register the same capability', async () => {
    const { bridge, tool, exec, second, a, b } = fixture()
    bridge.local.service.register('pdf-image', [simpleTool('pdf_process')], a.ctx as unknown as Context)
    bridge.local.service.register('pdf-image', [simpleTool('pdf_process')], b.ctx as unknown as Context)
    await expect(tool.execute({ capability: 'pdf-image', action: 'enable' }, exec)).resolves.toMatchObject({ state: 'connected' })
    await expect(tool.execute({ capability: 'pdf-image', action: 'status' }, second)).resolves.toMatchObject({ state: 'available' })
    await expect(b.scoped.get('pdf_process')!.tool.execute({}, exec)).rejects.toThrow('needs approval')
  })

  it('projects scoped connector tools with the official SDK and rechecks the saved grant before each call', async () => {
    const { exec, second } = fixture()
    const token = 'fixture-connector-authorization'
    const callTool = vi.fn(async () => ({ content: [{ type: 'text', text: 'returned ' + token }] }))
    const listTools = vi.fn(async () => ({ tools: [{
      name: 'search_doc', inputSchema: { type: 'object' },
    }] }))
    const withClient: typeof withTencentDocsClient = async (_credential, signal, action) =>
      action({ listTools, callTool } as never, signal)
    const authorizationFor = vi.fn(async (): Promise<string | undefined> => 'Bearer ' + token)
    const [search] = await tencentDocsDefinitions({} as Context, exec.agent!, 'first', exec.signal,
      authorizationFor, () => true, withClient)
    await expect(search!.execute({}, second)).rejects.toThrow('approved conversation')
    const response = await search!.execute({}, exec)
    expect(JSON.stringify(response)).toContain('[redacted]')
    expect(JSON.stringify(response)).not.toContain(token)
    expect(callTool).toHaveBeenCalledOnce()
    authorizationFor.mockResolvedValueOnce(undefined)
    await expect(search!.execute({}, exec)).rejects.toThrow('authorization changed')
    expect(callTool).toHaveBeenCalledOnce()
  })
})

