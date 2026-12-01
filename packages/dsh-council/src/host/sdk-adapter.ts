import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-agent'
import type { CommandInvocation, CommandResult } from '@deepseek-ai/dsh-commands'
import type { LlmRuntime, TokenUsage } from '@deepseek-ai/dsh-llm'
import {
  councilUsageService, memberLimit, routeKey, validRoute,
  type CouncilInput, type ModelRoute,
} from '../core/protocol.ts'
import { settle, type CouncilModel } from '../core/conduct.ts'

export type { CommandInvocation, CommandResult, Context }

declare module '@deepseek-ai/dsh-llm/types' {
  interface LlmRequestPurposeMap {
    'community-council': true
  }
}

interface UsageMeter {
  record(sample: TokenUsage & { model: string; dedupeKey: string }): void
}

const providerDiscoveryTimeout = 1800
const providerDiscoveryLimit = 8
const maxOutput = 12_000

export async function selectCouncilRoutes(
  llm: LlmRuntime,
  current: ModelRoute | undefined,
  input: CouncilInput,
  signal: AbortSignal,
): Promise<ModelRoute[]> {
  const registered = new Set(llm.listProviders().map(provider => provider.id))
  const usable = (route: ModelRoute | undefined): route is ModelRoute =>
    !!route && validRoute(route) && registered.has(route.provider)
  if (input.routes) return input.routes.filter(usable)

  const initial = usable(current) ? [current] : []
  const alternatives = [...registered].filter(provider => provider !== current?.provider)
    .slice(0, providerDiscoveryLimit)
  const choices = await Promise.all(alternatives.map(async provider => {
    const result = await settle(signal, providerDiscoveryTimeout, async () => llm.listModels(provider))
    if (!('value' in result)) return undefined
    return result.value
      .filter(model => !model.inputModalities || model.inputModalities.includes('text'))
      .map(model => ({ provider, model: model.id })).find(usable)
  }))
  return [...initial, ...choices.filter(usable)].slice(0, memberLimit)
}

export function makeCouncilModel(ctx: Context, invocation: CommandInvocation): CouncilModel {
  const sessionId = invocation.agent.session.id
  const llm = invocation.agent.ctx.llm
  const selected = invocation.agent.model.current()
  let ordinal = 0
  return async request => {
    const current = ordinal++
    let usage: TokenUsage | undefined
    let text = ''
    let finished = false
    try {
      for await (const chunk of llm.stream({
        ...request.route,
        ...(selected && routeKey(selected) === routeKey(request.route) && selected.reasoningEffort
          ? { reasoningEffort: selected.reasoningEffort } : {}),
        system: request.system,
        messages: [{ role: 'user', content: [{ type: 'text', text: request.input }] }],
        signal: request.signal,
        maxTokens: request.maxTokens,
        tools: [],
        sessionId,
        purpose: 'community-council',
      })) {
        if (chunk.type === 'usage') usage = chunk.usage
        request.signal.throwIfAborted()
        if (chunk.type === 'text-delta') {
          text += chunk.text
          if (text.length > maxOutput) throw new Error('council-output-limit')
        }
        if (chunk.type === 'tool-call-delta') throw new Error('council-tools-unavailable')
        if (chunk.type === 'finish') {
          const reason = chunk.reason.kind
          if (reason !== 'stop' && reason !== 'max-tokens') throw new Error('council-model-unavailable')
          finished = true
        }
      }
      if (!finished || !text.trim()) throw new Error('council-model-unavailable')
      return text
    } finally {
      try {
        const meter = ctx.get(councilUsageService as never, false) as UsageMeter | undefined
        if (usage && meter) meter.record({
          ...usage, model: request.route.model,
          dedupeKey: sessionId + ':council:' + invocation.commandId + ':' + current,
        })
      } catch { /* A usage-store error does not discard an answer. */ }
    }
  }
}
