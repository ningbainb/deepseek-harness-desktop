/**
 * Multi-provider prompt-cache discipline & observability middleware.
 * Tracks cache-read hit efficiency across DeepSeek, Claude, GPT, and Gemini
 * without mutating message order or breaking existing adapters.
 */
import { createHash } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import type { TokenUsage } from '@deepseek-ai/dsh-llm'
import { classifyModelFamily, type ModelTokenizerFamily } from './context-budget.ts'

export interface CacheFamilyMetrics {
  requests: number
  cacheHitRequests: number
  inputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
}

export interface CacheOptimizerSnapshot {
  totalRequests: number
  totalInputTokens: number
  totalCacheReadTokens: number
  totalCacheWriteTokens: number
  hitRatio: number
  prefixBustCount: number
  byFamily: Record<ModelTokenizerFamily, CacheFamilyMetrics>
}

export interface CacheOptimizerService {
  snapshot(): CacheOptimizerSnapshot
  reset(): void
}

function emptyFamily(): CacheFamilyMetrics {
  return { requests: 0, cacheHitRequests: 0, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }
}

function createByFamily(): Record<ModelTokenizerFamily, CacheFamilyMetrics> {
  return {
    deepseek: emptyFamily(),
    claude: emptyFamily(),
    gpt: emptyFamily(),
    gemini: emptyFamily(),
    generic: emptyFamily(),
  }
}

const MAX_TRACKED_PREFIX_SESSIONS = 128

function extractLeadingSystemText(request: { system?: unknown; messages?: unknown }): string | undefined {
  if (typeof request.system === 'string' && request.system.trim() !== '') {
    return request.system
  }
  if (!Array.isArray(request.messages) || request.messages.length === 0) return undefined
  const first = request.messages[0] as { role?: unknown; content?: unknown } | undefined
  if (!first || first.role !== 'system') return undefined
  if (typeof first.content === 'string') return first.content
  if (Array.isArray(first.content)) {
    const parts: string[] = []
    for (const part of first.content) {
      if (typeof part === 'string') parts.push(part)
      else if (part && typeof part === 'object' && typeof (part as { text?: unknown }).text === 'string') {
        parts.push((part as { text: string }).text)
      }
    }
    return parts.length > 0 ? parts.join('\n') : undefined
  }
  return undefined
}

export function installCacheOptimizer(ctx: Context): () => void {
  let byFamily = createByFamily()
  let prefixBustCount = 0
  const sessionPrefix = new Map<string, { provider?: string; model: string; hash: string }>()
  const immutableHashes = new WeakMap<object, string>()

  const observePrefixStability = (request: { sessionId?: unknown; provider?: string; model?: string; system?: unknown; messages?: unknown }): void => {
    const sessionId = request.sessionId ? String(request.sessionId) : undefined
    if (!sessionId) return
    // The SDK reuses frozen message objects across adjacent steps. One-shot requests can be mutable.
    const first = !request.system && Array.isArray(request.messages) ? request.messages[0] : undefined
    const frozen = first?.role === 'system' && Object.isFrozen(first) && Object.isFrozen(first.content) &&
      (!Array.isArray(first.content) || first.content.every(Object.isFrozen))
    let hash = frozen ? immutableHashes.get(first) : undefined
    if (!hash) {
      const systemText = extractLeadingSystemText(request)
      if (!systemText) return
      hash = createHash('sha256').update(systemText).digest('hex').slice(0, 16)
      if (frozen) immutableHashes.set(first, hash)
    }
    const model = request.model ?? ''
    const prev = sessionPrefix.get(sessionId)
    if (prev && prev.provider === request.provider && prev.model === model && prev.hash !== hash) {
      prefixBustCount += 1
    }
    sessionPrefix.delete(sessionId)
    sessionPrefix.set(sessionId, { provider: request.provider, model, hash })
    while (sessionPrefix.size > MAX_TRACKED_PREFIX_SESSIONS) {
      const oldest = sessionPrefix.keys().next().value
      if (oldest === undefined) break
      sessionPrefix.delete(oldest)
    }
  }

  const recordUsage = (model: string | undefined, usage: TokenUsage | undefined): void => {
    if (!usage) return
    const family = classifyModelFamily(model)
    const bucket = byFamily[family]
    const { inputTokens: input, cacheReadTokens: cacheRead = 0, cacheWriteTokens: cacheWrite = 0 } = usage
    if (![input, cacheRead, cacheWrite].every(value => Number.isSafeInteger(value) && value >= 0)) return
    bucket.requests += 1
    if (cacheRead > 0) bucket.cacheHitRequests += 1
    bucket.inputTokens += input
    bucket.cacheReadTokens += cacheRead
    bucket.cacheWriteTokens += cacheWrite
  }

  const service: CacheOptimizerService = {
    snapshot() {
      let totalRequests = 0
      let totalInputTokens = 0
      let totalCacheReadTokens = 0
      let totalCacheWriteTokens = 0
      for (const bucket of Object.values(byFamily)) {
        totalRequests += bucket.requests
        totalInputTokens += bucket.inputTokens
        totalCacheReadTokens += bucket.cacheReadTokens
        totalCacheWriteTokens += bucket.cacheWriteTokens
      }
      // SDK input, cacheRead, and cacheWrite buckets are disjoint (e.g. Anthropic cache_creation_input_tokens).
      const denom = totalInputTokens + totalCacheReadTokens + totalCacheWriteTokens
      return {
        totalRequests,
        totalInputTokens,
        totalCacheReadTokens,
        totalCacheWriteTokens,
        hitRatio: denom > 0 ? Math.round((totalCacheReadTokens / denom) * 1000) / 1000 : 0,
        prefixBustCount,
        byFamily: structuredClone(byFamily),
      }
    },
    reset() {
      byFamily = createByFamily()
      prefixBustCount = 0
      sessionPrefix.clear()
    },
  }

  const disposeSessionEnd = ctx.on('session/disposed', session => {
    sessionPrefix.delete(String(session.id))
  })

  const disposeStream = ctx.on('llm/stream', async function* (request, next) {
    observePrefixStability(request)
    let lastUsage: TokenUsage | undefined
    try {
      for await (const chunk of next()) {
        if (chunk.type === 'usage') lastUsage = chunk.usage
        yield chunk
      }
    } finally {
      recordUsage(request.model, lastUsage)
    }
  }, { global: true })

  const disposeService = ctx.provide('cacheOptimizer' as never, service)
  return () => {
    disposeStream()
    disposeSessionEnd()
    void disposeService()
  }
}
