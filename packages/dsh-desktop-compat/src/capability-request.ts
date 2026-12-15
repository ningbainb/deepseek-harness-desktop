import type { Context } from '@deepseek-ai/cordis'
import { scopeChainOf, scopeOf, type ScopeKey } from '@deepseek-ai/dsh-scope'
import { defineTool, ToolRegistryUnavailableError, type ToolDefinition, type ToolRunContext } from '@deepseek-ai/dsh-tools'
import { includeConversationTools } from './conversation-tool-registry.ts'
import { TENCENT_DOCS_CAPABILITY, type ConversationConnector } from './connectors/conversation-connector.ts'
import type { ConnectorRegistryService } from './connectors/connector-registry-service.ts'
import { tencentDocsDefinitions } from './connectors/scoped-tencent-docs.ts'
import { routineScope } from './personal-routines.ts'

export const CAPABILITY_REQUEST_TOOL = 'capability_request'
const localCatalog = {
  'pdf-image': { en: 'PDF and images', zh: 'PDF 与图片处理', tools: ['pdf_process', 'image_process'] },
  'office-files': { en: 'Word and Excel', zh: 'Word 与 Excel 交付物', tools: ['create_docx', 'create_xlsx'] },
  'data-analysis': { en: 'large-table analysis', zh: '大表分析', tools: ['fast_analyze_table'] },
  'document-read': { en: 'read documents', zh: '读取文档', tools: ['doc_inspect', 'doc_read', 'doc_read_scan'] },
  'file-organize': { en: 'organize files with undo', zh: '可撤回的文件整理', tools: ['fs_plan_organize', 'fs_apply_organize', 'fs_undo_organize'] },
  'browser-desktop': { en: 'browser and desktop tasks', zh: '浏览器与桌面任务', tools: ['ningbaiuse'] },
} as const
const remoteCatalog = { en: 'Tencent Docs', zh: '腾讯文档' }
type LocalCapability = keyof typeof localCatalog
const capabilities = [TENCENT_DOCS_CAPABILITY, ...Object.keys(localCatalog) as LocalCapability[]] as const
type Capability = typeof capabilities[number]
const states = ['unavailable', 'setup-required', 'available', 'connected', 'connection-failed'] as const
type CapabilityState = typeof states[number]
type ToolAgent = NonNullable<ToolRunContext['agent']>
type Registry = Pick<ConnectorRegistryService, 'conversationConnector' | 'conversationConnectorAuthorization'>
type TableCapability = {
  state(agent: ToolAgent): 'available' | 'connected' | 'unavailable'
  enable(agent: ToolAgent): boolean
}
type OwnerRegistry = {
  visibleSessions(scope: { source: string; principalId: string }): readonly { sessionId: string; createdByPrincipalId: string }[]
}
type Approval = {
  request(input: Pick<ToolRunContext, 'callId' | 'signal'> & {
    agent: ToolAgent; toolName: string; reason: string; displayReason: Record<string, string>
  }): Promise<string>
}
type Prompt = {
  section(options: { name: string; order: number; text(context: { agent?: ToolAgent }): string }): () => void
}

interface LocalRegistration {
  names: string[]
  scope?: ScopeKey
  approved: WeakSet<ToolAgent>
  dispose(): void
}

export interface DesktopCapabilityService {
  register(id: string, definitions: readonly ToolDefinition[], producer?: Context): () => void
}

declare module '@deepseek-ai/cordis' {
  interface Context { desktopCapabilities: DesktopCapabilityService }
}

function ownsConversation(ctx: Context, agent?: ToolAgent): boolean {
  if (!agent || agent.session.header.origin === 'subagent' || ctx.sessions.get(agent.session.id) !== agent.session) return false
  const scope = routineScope(ctx, { agent })
  const owners = ctx.get('userScope' as never, false) as OwnerRegistry | undefined
  return scope !== undefined && owners?.visibleSessions(scope)
    .some(entry => entry.sessionId === agent.session.id && entry.createdByPrincipalId === scope.principalId) === true
}

function localLabel(id: Capability) {
  return id === TENCENT_DOCS_CAPABILITY ? remoteCatalog : localCatalog[id]
}

function createLocalCatalog(ctx: Context) {
  const registered = new Map<string, Set<LocalRegistration>>()
  const managed = new WeakSet<ToolDefinition>()
  function get(id: string, agent: ToolAgent) {
    // An unapproved definition is intentionally absent from the model's root.
    // Resolve the provider via the SDK's nearest-first scope chain instead.
    const groups = registered.get(id)
    if (!groups) return
    for (const scope of [...scopeChainOf(agent), undefined]) {
      for (const group of groups) if (group.scope === scope) return group
    }
  }
  const register: DesktopCapabilityService['register'] = (id, definitions, producer = ctx) => {
    if (!Object.hasOwn(localCatalog, id) || definitions.length === 0) {
      throw new Error('Invalid Desktop capability registration.')
    }
    const expected: readonly string[] = localCatalog[id as LocalCapability].tools
    if (definitions.some(({ name }) => !expected.includes(name))) throw new Error('Unexpected Desktop capability tool.')
    const names = definitions.map(({ name }) => name)
    const approved = new WeakSet<ToolAgent>()
    let active = true
    const eligible = (agent?: ToolAgent) => active && !!agent && approved.has(agent)
      && get(id, agent)?.approved === approved && ownsConversation(ctx, agent)
    const cleanups: Array<() => void> = []
    const wrappers: ToolDefinition[] = []
    function dispose() {
      active = false
      for (const stop of cleanups.splice(0).reverse()) stop()
    }
    try {
      for (const tool of definitions) {
        const wrapper: ToolDefinition = {
          ...tool,
          async execute(args, execution) {
            if (!eligible(execution.agent)) throw new Error('This tool needs approval in the current Desktop conversation.')
            return tool.execute(args, execution)
          },
        }
        wrappers.push(wrapper)
        managed.add(wrapper)
      }
      cleanups.push(includeConversationTools(producer, wrappers, eligible))
    } catch (error) {
      dispose()
      throw error
    }
    let registrations = registered.get(id)
    if (!registrations) { registrations = new Set(); registered.set(id, registrations) }
    const registration = { names, scope: scopeOf(producer), approved, dispose }
    registrations.add(registration)
    return () => {
      if (!registrations.delete(registration)) return
      if (registrations.size === 0) registered.delete(id)
      dispose()
    }
  }
  return {
    service: { register },
    get,
    isManaged: (tool: ToolDefinition) => managed.has(tool),
    dispose() {
      for (const registrations of registered.values()) {
        for (const item of registrations) item.dispose()
      }
      registered.clear()
    },
  }
}

export function capabilityIndex(ids: readonly Capability[]): string {
  if (ids.length === 0) return ''
  const catalog = ids.map(id => id + '=' + localLabel(id).en).join(', ')
  // ASCII only, so an upper bound of 449 bytes also bounds byte-token vocabularies below 450 tokens.
  return ('If requested Desktop tools are missing, call capability_request action enable, then resume the same request. ' + catalog).slice(0, 449)
}

type RequestState = { capability: Capability; state: CapabilityState; tools?: string[] }

export function createCapabilityBridge(ctx: Context, registry: Registry, prepareTencent = tencentDocsDefinitions) {
  const local = createLocalCatalog(ctx)
  const remote = new Map<ToolAgent, { revision: string; dispose(): void; names: string[] }>()
  const pending = new WeakMap<ToolAgent, Set<Capability>>()
  const tableCapability = () => ctx.get('fastOpsTableCapability' as never, false) as TableCapability | undefined

  function release(agent: ToolAgent) {
    remote.get(agent)?.dispose()
    remote.delete(agent)
  }

  function requireOwner(exec: ToolRunContext): ToolAgent {
    exec.signal.throwIfAborted()
    if (!exec.agent || !ownsConversation(ctx, exec.agent)) {
      throw new Error('Capability requests require the local owner of the current live conversation.')
    }
    return exec.agent
  }

  function localTools(id: LocalCapability, agent: ToolAgent): string[] {
    try {
      return localCatalog[id].tools.filter(name => {
        const tool = ctx.tools.get(name, agent)
        return tool !== undefined && !local.isManaged(tool)
      })
    } catch (error) {
      if (error instanceof ToolRegistryUnavailableError) return []
      throw error
    }
  }

  async function connectorState(agent: ToolAgent): Promise<ConversationConnector & { tools?: string[] }> {
    const result = await registry.conversationConnector()
    const active = remote.get(agent)
    if (active && result.state === 'available' && active.revision === result.revision) {
      return { state: 'connected', tools: active.names }
    }
    if (active) release(agent)
    return result
  }

  function result(id: Capability, state: CapabilityState, tools?: string[]): RequestState {
    return { capability: id, state, ...(tools?.length ? { tools } : {}) }
  }

  async function request(id: Capability, action: 'status' | 'enable', exec: ToolRunContext): Promise<RequestState> {
    const agent = requireOwner(exec)
    const isRemote = id === TENCENT_DOCS_CAPABILITY
    const connector = isRemote ? await connectorState(agent) : undefined
    const group = local.get(id, agent)
    const table = id === 'data-analysis' ? tableCapability() : undefined
    const tools = connector?.tools ?? group?.names ?? (isRemote ? [] : localTools(id, agent))
    const state = connector?.state ?? table?.state(agent)
      ?? (group ? group.approved.has(agent) ? 'connected' : 'available' : tools.length ? 'connected' : 'unavailable')
    requireOwner(exec)
    if (action === 'status' || state !== 'available') return result(id, state, state === 'connected' ? tools : [])
    let requests = pending.get(agent)
    if (!requests) { requests = new Set(); pending.set(agent, requests) }
    if (requests.has(id)) throw new Error('This Desktop capability request is already pending.')
    requests.add(id)
    try {
      const purpose = localLabel(id)
      const en = isRemote
        ? 'Enable Tencent Docs in this conversation and connect to mcp.docs.qq.com using the saved authorization?'
        : 'Enable ' + purpose.en + ' tools in this conversation?'
      const zh = isRemote
        ? '要在当前对话启用腾讯文档，并使用已保存授权连接 mcp.docs.qq.com 吗？'
        : '要在当前对话启用' + purpose.zh + '工具吗？'
      const approval = ctx.get('approval' as never, false) as Approval | undefined
      const decision = await approval?.request({
        agent, toolName: CAPABILITY_REQUEST_TOOL, callId: exec.callId, signal: exec.signal,
        reason: en, displayReason: { en, zh, 'zh-CN': zh },
      })
      requireOwner(exec)
      if (decision !== 'allowed-once') throw new Error('Desktop capability activation was not approved.')
      if (table) {
        if (!tableCapability()?.enable(agent)) throw new Error('Table analysis was disabled while approval was open.')
        return result(id, 'connected', ['fast_analyze_table'])
      }
      if (group) {
        if (group !== local.get(id, agent)) throw new Error('Desktop capability configuration changed while approval was open.')
        group.approved.add(agent)
        return result(id, 'connected', group.names)
      }
      const latest = await registry.conversationConnector()
      requireOwner(exec)
      if (connector?.state !== 'available' || latest.state !== 'available' || latest.revision !== connector.revision) {
        throw new Error('Tencent Docs configuration changed while approval was open.')
      }
      const revision = latest.revision
      const cleanups: Array<() => void> = []
      const dispose = () => { for (const stop of cleanups.splice(0).reverse()) stop() }
      try {
        const definitions = await prepareTencent(agent.ctx, agent, revision, exec.signal,
          value => registry.conversationConnectorAuthorization(value), candidate => ownsConversation(ctx, candidate))
        const current = await registry.conversationConnector()
        requireOwner(exec)
        if (current.state !== 'available' || current.revision !== revision) throw new Error('Tencent Docs authorization changed.')
        cleanups.push(includeConversationTools(agent.ctx, definitions,
          candidate => candidate === agent && ownsConversation(ctx, candidate)))
        const names = definitions.map(definition => definition.name)
        remote.set(agent, { revision, dispose, names })
        return result(id, 'connected', names)
      } catch {
        dispose()
        requireOwner(exec)
        return result(id, 'connection-failed')
      }
    } finally {
      requests.delete(id)
    }
  }

  const tool = defineTool({
    name: CAPABILITY_REQUEST_TOOL,
    description: 'Check or enable an available Desktop capability for the current conversation. Ask for one-time approval, then continue the original request using the newly available tools. Tencent Docs needs a saved account in Connectors.',
    parameters: {
      capability: { type: 'string', required: true, enum: capabilities },
      action: { type: 'string', required: true, enum: ['status', 'enable'] as const },
    },
    output: {
      schema: { type: 'object', additionalProperties: false, properties: {
        capability: { type: 'string', required: true, enum: capabilities },
        state: { type: 'string', required: true, enum: states },
        tools: { type: 'array', items: { type: 'string' } },
      } },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    presentCall: ({ action, capability }) => ({ card: 'generic', title: (action === 'enable' ? 'Enable ' : 'Check ') + localLabel(capability).en }),
    execute: ({ capability, action }, exec) => request(capability, action, exec),
  })

  return {
    tool, local, release,
    index(agent?: ToolAgent) {
      if (!agent || !ownsConversation(ctx, agent)) return ''
      return capabilityIndex(capabilities.filter(id => {
        if (id === TENCENT_DOCS_CAPABILITY) return true
        const table = id === 'data-analysis' ? tableCapability() : undefined
        if (table) return table.state(agent) !== 'unavailable'
        return !!local.get(id, agent) || localTools(id, agent).length > 0
      }))
    },
    dispose() {
      for (const agent of remote.keys()) release(agent)
      local.dispose()
    },
  }
}

export function registerCapabilityRequest(ctx: Context, registry: ConnectorRegistryService): () => void {
  const prompt = ctx.get('systemPrompt' as never, false) as Prompt | undefined
  const bridge = createCapabilityBridge(ctx, registry)
  const unprovide = ctx.provide('desktopCapabilities', bridge.local.service)
  const disposeTool = includeConversationTools(ctx, [bridge.tool], agent => ownsConversation(ctx, agent))
  const disposeAgent = ctx.on('agent/disposed', ({ agent }) => bridge.release(agent))
  const disposePrompt = prompt?.section({
    name: 'desktop:capability-index', order: 66, text: ({ agent }) => bridge.index(agent),
  })
  return () => {
    disposePrompt?.()
    disposeAgent()
    disposeTool()
    unprovide()
    bridge.dispose()
  }
}

