/**
 * Unified Context Budget Manager & CJK-aware per-model token estimator.
 * Provides dynamic allocation across system prompt, memory, tools, history,
 * and output reserve relative to the active model's context window.
 */
import type { Context } from '@deepseek-ai/cordis'
import type { TokenUsage } from '@deepseek-ai/dsh-llm'

export type ModelTokenizerFamily = 'deepseek' | 'claude' | 'gpt' | 'gemini' | 'generic'
export type ContextPressureLevel = 'normal' | 'elevated' | 'critical'

export interface ContextBudgetStats {
  monitoredRequests: number
  elevatedCount: number
  criticalCount: number
  maxUtilization: number
  latestLevel: ContextPressureLevel
}

export interface ContextBudgetAllocation {
  family: ModelTokenizerFamily
  contextWindow: number
  outputReserve: number
  systemBudget: number
  memoryBudget: number
  toolsBudget: number
  historyBudget: number
  compressionThreshold: number
}

export interface ContextPressureReport {
  level: ContextPressureLevel
  usedTokens: number
  usableTokens: number
  utilization: number
  shouldCompact: boolean
  trimMemoryHint: boolean
}

export interface ContextBudgetService {
  classifyFamily(modelId?: string): ModelTokenizerFamily
  estimateTextTokens(text: string, modelId?: string): number
  allocate(contextWindow: number, modelId?: string, maxOutputTokens?: number): ContextBudgetAllocation
  assessPressure(usedTokens: number, allocation: ContextBudgetAllocation): ContextPressureReport
  pressureForSession(sessionId: string): ContextPressureReport | undefined
  stats(): ContextBudgetStats
}

const CJK_RE = /[\u3000-\u303f\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uff00-\uffef]/gu
const CODE_PUNCT_RE = /[{}[\]()<>:=;,.+\-*/!&|^~?%#@\\]/gu

const FAMILY_RATES: Record<ModelTokenizerFamily, { cjkCharsPerToken: number; latinCharsPerToken: number; codeCharsPerToken: number }> = {
  deepseek: { cjkCharsPerToken: 1.55, latinCharsPerToken: 3.9, codeCharsPerToken: 3.1 },
  claude: { cjkCharsPerToken: 1.45, latinCharsPerToken: 3.8, codeCharsPerToken: 3.0 },
  gpt: { cjkCharsPerToken: 1.6, latinCharsPerToken: 4.0, codeCharsPerToken: 3.2 },
  gemini: { cjkCharsPerToken: 1.65, latinCharsPerToken: 4.0, codeCharsPerToken: 3.2 },
  generic: { cjkCharsPerToken: 1.5, latinCharsPerToken: 3.8, codeCharsPerToken: 3.1 },
}

export function classifyModelFamily(modelId?: string): ModelTokenizerFamily {
  const lower = (modelId ?? '').toLowerCase()
  if (lower.includes('deepseek')) return 'deepseek'
  if (lower.includes('claude') || lower.includes('sonnet') || lower.includes('opus') || lower.includes('haiku')) return 'claude'
  if (lower.includes('gpt') || lower.includes('o1') || lower.includes('o3') || lower.includes('o4') || lower.includes('codex')) return 'gpt'
  if (lower.includes('gemini')) return 'gemini'
  return 'generic'
}

/** Estimate tokens distinguishing CJK, code syntax, and Latin prose per model family. */
export function estimateTextTokensForModel(text: string, modelId?: string): number {
  if (!text) return 0
  const family = classifyModelFamily(modelId)
  const rates = FAMILY_RATES[family]
  const cjkCount = text.match(CJK_RE)?.length ?? 0
  const codeCount = text.match(CODE_PUNCT_RE)?.length ?? 0
  const remaining = Math.max(0, text.length - cjkCount - codeCount)
  const total = (cjkCount / rates.cjkCharsPerToken)
    + (codeCount / rates.codeCharsPerToken)
    + (remaining / rates.latinCharsPerToken)
  return Math.max(1, Math.ceil(total))
}

export function allocateContextBudget(
  contextWindow: number,
  modelId?: string,
  maxOutputTokens?: number,
): ContextBudgetAllocation {
  const safeWindow = Number.isFinite(contextWindow) && contextWindow >= 8_192 ? Math.floor(contextWindow) : 128_000
  const family = classifyModelFamily(modelId)
  const outputReserve = Math.min(
    Math.floor(safeWindow * 0.25),
    Math.max(2_048, Number.isFinite(maxOutputTokens) && (maxOutputTokens ?? 0) > 0 ? Math.floor(maxOutputTokens!) : 8_192),
  )
  const usable = Math.max(4_096, safeWindow - outputReserve)
  const systemBudget = Math.floor(usable * 0.12)
  const memoryBudget = Math.min(12_000, Math.floor(usable * 0.08))
  const toolsBudget = Math.floor(usable * 0.15)
  const historyBudget = Math.max(2_048, usable - systemBudget - memoryBudget - toolsBudget)
  return {
    family,
    contextWindow: safeWindow,
    outputReserve,
    systemBudget,
    memoryBudget,
    toolsBudget,
    historyBudget,
    compressionThreshold: Math.floor(usable * 0.82),
  }
}

export function assessContextPressure(
  usedTokens: number,
  allocation: ContextBudgetAllocation,
): ContextPressureReport {
  const usableTokens = Math.max(1, allocation.contextWindow - allocation.outputReserve)
  const safeUsed = Math.max(0, Number.isFinite(usedTokens) ? Math.floor(usedTokens) : 0)
  const utilization = Math.min(1, safeUsed / usableTokens)
  const level: ContextPressureLevel = utilization >= 0.85 ? 'critical' : utilization >= 0.7 ? 'elevated' : 'normal'
  return {
    level,
    usedTokens: safeUsed,
    usableTokens,
    utilization,
    shouldCompact: safeUsed >= allocation.compressionThreshold || level === 'critical',
    trimMemoryHint: level !== 'normal',
  }
}

export function createContextBudgetService(
  readStats: () => ContextBudgetStats = () => ({
    monitoredRequests: 0,
    elevatedCount: 0,
    criticalCount: 0,
    maxUtilization: 0,
    latestLevel: 'normal',
  }),
  readSessionPressure: (sessionId: string) => ContextPressureReport | undefined = () => undefined,
): ContextBudgetService {
  return {
    classifyFamily: classifyModelFamily,
    estimateTextTokens: estimateTextTokensForModel,
    allocate: allocateContextBudget,
    assessPressure: assessContextPressure,
    pressureForSession: readSessionPressure,
    stats: readStats,
  }
}

function defaultContextWindowForFamily(family: ModelTokenizerFamily): number {
  switch (family) {
    case 'claude': return 200_000
    case 'gemini': return 1_000_000
    case 'gpt': return 128_000
    case 'deepseek': return 128_000
    default: return 128_000
  }
}

const MAX_TRACKED_CONTEXT_SESSIONS = 64
const MAX_CACHED_MODEL_WINDOWS = 128

export function installContextBudgetService(ctx: Context): () => void {
  const counters: ContextBudgetStats = {
    monitoredRequests: 0,
    elevatedCount: 0,
    criticalCount: 0,
    maxUtilization: 0,
    latestLevel: 'normal',
  }
  const sessionPressures = new Map<string, ContextPressureReport>()
  const modelWindows = new Map<string, number>()
  const pendingLookups = new Set<string>()

  const warmModelWindow = (provider: string | undefined, model: string | undefined): void => {
    if (!provider || !model) return
    const key = `${provider}:${model}`
    if (modelWindows.has(key) || pendingLookups.has(key)) return
    const llm = ctx.get('llm', false) as { resolveModelInfo?: (p: string, m: string, signal?: AbortSignal) => Promise<{ context?: { contextWindow?: number } }> } | undefined
    if (typeof llm?.resolveModelInfo !== 'function') return
    pendingLookups.add(key)
    void Promise.resolve()
      .then(() => llm.resolveModelInfo!(provider, model, AbortSignal.timeout(2_500)))
      .then(info => {
        const win = info?.context?.contextWindow
        if (typeof win === 'number' && Number.isFinite(win) && win >= 8_192) {
          modelWindows.set(key, Math.floor(win))
          while (modelWindows.size > MAX_CACHED_MODEL_WINDOWS) {
            const oldest = modelWindows.keys().next().value
            if (oldest === undefined) break
            modelWindows.delete(oldest)
          }
        }
      })
      .catch(() => {})
      .finally(() => {
        pendingLookups.delete(key)
      })
  }

  const disposeAdapters = ctx.on('llm/adapters-updated', () => {
    modelWindows.clear()
  })

  const disposeSessionEnd = ctx.on('session/disposed', session => {
    sessionPressures.delete(String(session.id))
  })

  const disposeStream = ctx.on('llm/stream', async function* (request, next) {
    warmModelWindow(request.provider, request.model)
    let lastUsage: TokenUsage | undefined
    try {
      for await (const chunk of next()) {
        if (chunk.type === 'usage') lastUsage = chunk.usage
        yield chunk
      }
    } finally {
      if (lastUsage) {
        // SDK input, cacheRead, and cacheWrite buckets are disjoint.
        const used = Math.max(0, Number(lastUsage.inputTokens ?? 0) || 0)
          + Math.max(0, Number(lastUsage.cacheReadTokens ?? 0) || 0)
          + Math.max(0, Number(lastUsage.cacheWriteTokens ?? 0) || 0)
        if (used > 0) {
          const family = classifyModelFamily(request.model)
          const routeKey = request.provider && request.model ? `${request.provider}:${request.model}` : ''
          const contextWindow = (routeKey ? modelWindows.get(routeKey) : undefined) ?? defaultContextWindowForFamily(family)
          const allocation = allocateContextBudget(contextWindow, request.model, request.maxTokens)
          const pressure = assessContextPressure(used, allocation)
          counters.monitoredRequests += 1
          counters.latestLevel = pressure.level
          counters.maxUtilization = Math.max(counters.maxUtilization, Math.round(pressure.utilization * 1000) / 1000)
          if (pressure.level === 'elevated') counters.elevatedCount += 1
          if (pressure.level === 'critical') counters.criticalCount += 1
          const sessionId = request.sessionId ? String(request.sessionId) : undefined
          if (sessionId) {
            sessionPressures.delete(sessionId)
            sessionPressures.set(sessionId, pressure)
            while (sessionPressures.size > MAX_TRACKED_CONTEXT_SESSIONS) {
              const oldest = sessionPressures.keys().next().value
              if (oldest === undefined) break
              sessionPressures.delete(oldest)
            }
          }
        }
      }
    }
  }, { global: true })

  const dispose = ctx.provide(
    'contextBudget' as never,
    createContextBudgetService(
      () => ({ ...counters }),
      sessionId => sessionPressures.get(sessionId),
    ),
  )
  return () => {
    disposeStream()
    disposeSessionEnd()
    disposeAdapters()
    void dispose()
  }
}
