import type { LlmCallConfig, LlmModelReasoningInfo, LlmRuntime, TokenUsage } from '@deepseek-ai/dsh-llm'
import type { ModelRouteSelection } from './config.ts'
import { selectAdaptiveReasoningEffort, type AdaptiveReasoningInput } from './adaptive-effort.ts'

export type AgentModelSelection = Pick<LlmCallConfig, 'provider' | 'model' | 'reasoningEffort'>
export type ConfiguredRoute = ModelRouteSelection & { provider: string; model: string }

export function hasReportedUsage(usage: TokenUsage): boolean {
  // A zero-initialized trailer must not replace an earlier provider receipt.
  return [usage.inputTokens, usage.outputTokens, usage.totalTokens, usage.cacheReadTokens,
    usage.cacheWriteTokens, usage.reasoningTokens].some(counter => typeof counter === 'number' && counter > 0)
}

export function sameModel(left: ModelRouteSelection | undefined, right: ConfiguredRoute): boolean {
  return left?.provider === right.provider && left.model === right.model
}

export function sameSelection(left: AgentModelSelection | undefined, right: AgentModelSelection): boolean {
  return sameModel(left, right) && left?.reasoningEffort === right.reasoningEffort
}

/** A selection on this model can override its saved default. Validate every candidate against the destination. */
export function selectRoutedModel(
  source: AgentModelSelection | undefined,
  route: ConfiguredRoute,
  reasoning: LlmModelReasoningInfo | undefined,
  adaptive?: Omit<AdaptiveReasoningInput, 'reasoning'>,
): AgentModelSelection {
  const candidates = [
    sameModel(source, route) ? source?.reasoningEffort : undefined,
    route.reasoningEffort?.trim(),
    source?.reasoningEffort,
  ]
  for (const candidate of candidates) {
    const effort = reasoning?.efforts.find(item => item.id === candidate)
    if (effort) return { provider: route.provider, model: route.model, reasoningEffort: effort.id }
  }
  const hasExplicitCandidate = candidates.some(candidate => typeof candidate === 'string' && candidate.trim() !== '')
  if (!hasExplicitCandidate && adaptive) {
    const adaptiveEffort = selectAdaptiveReasoningEffort({ ...adaptive, reasoning })
    if (adaptiveEffort) return { provider: route.provider, model: route.model, reasoningEffort: adaptiveEffort }
  }
  return { provider: route.provider, model: route.model }
}

const MAX_CACHED_ROUTES = 64
const REASONING_LOOKUP_TIMEOUT_MS = 3_000

/** Prime exact capability reads for the synchronous SDK events that precede step preparation. */
export function createRouteReasoningCache(llm: LlmRuntime) {
  const entries = new Map<string, { task: Promise<void>; cancel?: () => void; reasoning?: LlmModelReasoningInfo }>()
  const keyFor = (route: ConfiguredRoute) => JSON.stringify([route.provider, route.model])

  return {
    clear() {
      for (const entry of entries.values()) entry.cancel?.()
      entries.clear()
    },
    read: (route: ConfiguredRoute) => entries.get(keyFor(route))?.reasoning,
    warm(route: ConfiguredRoute): Promise<void> {
      const key = keyFor(route)
      const existing = entries.get(key)
      if (existing) return existing.task

      // The adapter may ignore cancellation. Release all readers at the same deadline.
      const controller = new AbortController()
      const deadline = Promise.withResolvers<undefined>()
      const cancel = () => {
        deadline.resolve(undefined)
        controller.abort()
      }
      const timer = setTimeout(cancel, REASONING_LOOKUP_TIMEOUT_MS)
      const lookup = Promise.resolve().then(() => controller.signal.aborted
        ? undefined : llm.resolveModelInfo(route.provider, route.model, controller.signal)).catch(() => undefined)
      const task = Promise.race([lookup, deadline.promise]).then(info => {
        clearTimeout(timer)
        const current = entries.get(key)
        if (current?.task !== task) return
        current.cancel = undefined
        if (info) current.reasoning = info.reasoning
        // A transient lookup failure uses the adapter's default. Retry on the next input.
        else entries.delete(key)
      })
      entries.set(key, { task, cancel })
      if (entries.size > MAX_CACHED_ROUTES) {
        const oldest = entries.keys().next().value
        if (oldest !== undefined) {
          entries.get(oldest)?.cancel?.()
          entries.delete(oldest)
        }
      }
      return task
    },
  }
}
