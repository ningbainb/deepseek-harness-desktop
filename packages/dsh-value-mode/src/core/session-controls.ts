import type { Context } from '@deepseek-ai/cordis'
import type { TokenUsage } from '@deepseek-ai/dsh-llm'
import { defineTool, type ToolRunContext } from '@deepseek-ai/dsh-tools'
import { isConfigured, resolveResolvedConfig, resolveSessionConfig, type DefaultModelSelection, type ValueModeConfig } from './config.ts'
import { valueModeState } from './state.ts'
import type { DelegatedCostEstimate } from './request-tariff.ts'

export const VALUE_MODE_STATUS_TOOL = 'value_mode_status'
export const VALUE_MODE_SET_SESSION_TOOL = 'value_mode_set_session'

type Agent = NonNullable<ToolRunContext['agent']>
type Session = Agent['session']
type Scope = { principalId: string; source: string }
type DesktopScopeService = {
  currentScope(): Scope | undefined
  desktopScope(): Scope | undefined
  canAccess(scope: Scope, resource: { kind: 'session'; sessionId: string }): { allowed: boolean }
  visibleSessions(scope: Scope): readonly { sessionId: string; createdByPrincipalId: string }[]
}
type ApprovalService = {
  request(args: { agent: Agent; toolName: string; callId: ToolRunContext['callId']; reason: string; displayReason: Record<string, string>; signal: AbortSignal }): Promise<string>
}

const strategies = ['saver', 'balanced', 'powerful'] as const
const count = { type: 'integer', required: true } as const
const statusSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    selected: { type: 'boolean', required: true },
    enabled: { type: 'boolean', required: true },
    configured: { type: 'boolean', required: true },
    hasSessionOverride: { type: 'boolean', required: true },
    strategy: { type: 'string', enum: strategies, required: true },
    usage: {
      type: 'object',
      required: true,
      additionalProperties: false,
      properties: {
        inputTokens: count,
        outputTokens: count,
        reportedMessages: count,
        messagesWithoutUsage: count,
        coverage: { type: 'string', enum: ['committed-since-open'], required: true },
      },
    },
    latestDelegatedCost: {
      type: 'object',
      additionalProperties: false,
      properties: {
        coverage: { type: 'string', enum: ['latest-delegated-task'], required: true },
        source: { type: 'string', enum: ['configured-route-estimate'], required: true },
        requestCount: count,
        pricedRequests: count,
        unknownRequests: count,
        estimates: {
          type: 'array',
          required: true,
          items: {
            type: 'object',
            additionalProperties: false,
            properties: { currency: { type: 'string', required: true }, amount: { type: 'string', required: true } },
          },
        },
      },
    },
  },
} as const
type Usage = { inputTokens: number; outputTokens: number; reportedMessages: number; messagesWithoutUsage: number; coverage: 'committed-since-open' }

function isCount(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0
}

export function createSessionUsage() {
  const totals = new WeakMap<Session, Usage>()
  const empty: Usage = { inputTokens: 0, outputTokens: 0, reportedMessages: 0, messagesWithoutUsage: 0, coverage: 'committed-since-open' }
  return {
    record(session: Session, usage?: TokenUsage) {
      const total = totals.get(session) ?? { ...empty }
      const input = usage === undefined ? [] : [usage.inputTokens, usage.cacheReadTokens ?? 0, usage.cacheWriteTokens ?? 0]
      const reportedInput = input.reduce((sum, value) => sum + value, 0)
      if (usage && input.every(isCount) && isCount(usage.outputTokens)
        && isCount(total.inputTokens + reportedInput) && isCount(total.outputTokens + usage.outputTokens)) {
        total.inputTokens += reportedInput
        total.outputTokens += usage.outputTokens
        total.reportedMessages++
      } else {
        total.messagesWithoutUsage++
      }
      totals.set(session, total)
    },
    read(session: Session): Usage {
      return { ...totals.get(session) ?? empty }
    },
  }
}

/** An ID can be reused when a host closes and reopens the same conversation. */
export function isLiveSession(ctx: Context, session: Session): boolean {
  const sessions = ctx.get('sessions' as never, false) as { get?(id: Session['id']): Session | undefined } | undefined
  return sessions?.get?.(session.id) === session
}

function requireOwner(ctx: Context, exec: ToolRunContext): Agent {
  exec.signal.throwIfAborted()
  const registry = ctx.get('userScope' as never, false) as DesktopScopeService | undefined
  const desktop = registry?.desktopScope()
  const scope = registry?.currentScope() ?? desktop
  const agent = exec.agent
  const session = agent?.session
  if (!registry || !agent || !session || session.header.origin === 'subagent'
    || !isLiveSession(ctx, session)
    || scope?.source !== 'desktop' || desktop?.principalId !== scope.principalId
    || !registry.canAccess(scope, { kind: 'session', sessionId: session.id }).allowed
    || !registry.visibleSessions(scope).some(entry => entry.sessionId === session.id && entry.createdByPrincipalId === scope.principalId)) {
    throw new Error('Value Mode controls require the local owner of the current live conversation.')
  }
  return agent
}

interface ControlSource {
  config(): ValueModeConfig
  defaultExpert(): DefaultModelSelection | undefined
  selected(agent: Agent): boolean
  usage(session: Session): Usage
  latestDelegatedCost?(sessionId: string): DelegatedCostEstimate | undefined
}

export function createSessionControlTools(ctx: Context, source: ControlSource) {
  function status(agent: Agent) {
    const override = valueModeState.getSessionOverride(agent.session.id)
    const config = resolveSessionConfig(source.config(), override)
    const defaultExpert = source.defaultExpert()
    const { enabled, strategy } = resolveResolvedConfig(config, defaultExpert)
    return {
      selected: source.selected(agent),
      enabled,
      strategy,
      configured: isConfigured(config, defaultExpert),
      hasSessionOverride: override !== undefined,
      usage: source.usage(agent.session),
    }
  }

  return [
    defineTool({
      name: VALUE_MODE_STATUS_TOOL,
      description: 'When asked, report Value Mode settings and provider-reported tokens on committed assistant messages in the local conversation since it opened in this host. Input includes reported cache reads and writes. When available, report the latest delegated task separately, with costs labeled as estimates using configured rates and unknown requests shown as unknown.',
      parameters: {},
      output: { schema: statusSchema, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
      presentCall: () => ({ card: 'generic', title: 'Read Value Mode session status', kind: 'read' }),
      async execute(_args, exec) {
        const agent = requireOwner(ctx, exec)
        const result = status(agent)
        const delegated = source.latestDelegatedCost?.(agent.id)
        if (!delegated) return result
        const { requestCount, pricedRequests, unknownRequests, estimates } = delegated
        return { ...result, latestDelegatedCost: {
          coverage: 'latest-delegated-task' as const,
          source: 'configured-route-estimate' as const,
          requestCount, pricedRequests, unknownRequests, estimates: [...estimates],
        } }
      },
    }),
    defineTool({
      name: VALUE_MODE_SET_SESSION_TOOL,
      description: 'Only when the user explicitly asks, request one-time approval to enable or disable Value Mode or change its routing strategy in the current local conversation. The Value Mode preset must already be selected. The setting expires when this live session closes and does not affect global settings.',
      parameters: {
        enabled: { type: 'boolean', description: 'Enable or disable Value Mode for this session.' },
        strategy: { type: 'string', enum: strategies, description: 'Routing strategy for this session.' },
      },
      output: { schema: statusSchema, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
      presentCall: args => ({ card: 'generic', title: 'Change Value Mode for this conversation', rawInput: args }),
      async execute({ enabled, strategy }, exec) {
        const agent = requireOwner(ctx, exec)
        if (!source.selected(agent)) throw new Error('Select Value Mode for this conversation before changing its settings.')
        if (enabled === undefined && strategy === undefined) throw new Error('Provide a Value Mode enabled state or strategy.')
        const sessionId = agent.session.id
        const previous = valueModeState.getSessionOverride(sessionId)
        const current = status(agent)
        if ((enabled === undefined || enabled === current.enabled) && (strategy === undefined || strategy === current.strategy)) return current
        const approval = ctx.get('approval' as never, false) as ApprovalService | undefined
        const en = ['Apply to this conversation until it closes', enabled === undefined ? undefined : enabled ? 'Enable Value Mode' : 'Disable Value Mode', strategy && 'Strategy ' + strategy].filter(Boolean).join('\n')
        const strategyNames = { saver: '更省', balanced: '平衡', powerful: '更强' }
        const zh = ['仅应用到当前会话，关闭会话后失效', enabled === undefined ? undefined : enabled ? '开启性价比模式' : '关闭性价比模式', strategy && '策略 ' + strategyNames[strategy]].filter(Boolean).join('\n')
        const decision = await approval?.request({
          agent, callId: exec.callId, toolName: VALUE_MODE_SET_SESSION_TOOL, reason: en, displayReason: { en, zh, 'zh-CN': zh }, signal: exec.signal,
        })
        if (decision !== 'allowed-once') throw new Error('The Value Mode change was not approved.')
        requireOwner(ctx, exec)
        if (!source.selected(agent) || valueModeState.getSessionOverride(sessionId) !== previous) {
          throw new Error('Value Mode settings changed while approval was open. Review the current state before retrying.')
        }
        valueModeState.setSessionOverride(sessionId, {
          ...previous,
          ...(enabled === undefined ? {} : { enabled }),
          ...(strategy === undefined ? {} : { strategy }),
        })
        return status(agent)
      },
    }),
  ] as const
}
