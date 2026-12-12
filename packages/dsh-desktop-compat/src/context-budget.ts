/**
 * Unified Context Budget Manager & CJK-aware per-model token estimator.
 * Provides dynamic allocation across system prompt, memory, tools, history,
 * and output reserve relative to the active model's context window.
 */
import type { Context } from '@deepseek-ai/cordis'
import type { TokenUsage } from '@deepseek-ai/dsh-llm'
import { createModelCapabilities } from './model-capabilities.ts'

export type ModelTokenizerFamily = 'deepseek' | 'claude' | 'gpt' | 'gemini' | 'generic'
export type ContextPressureLevel = 'normal' | 'elevated' | 'critical'

export interface ContextBudgetStats {
  capabilities?: ReturnType<ReturnType<typeof createModelCapabilities>['stats']>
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
  resolveModel?: ReturnType<typeof createModelCapabilities>['resolve']
  readModel?: ReturnType<typeof createModelCapabilities>['read']
  classifyFamily(modelId?: string): ModelTokenizerFamily
  estimateTextTokens(text: string, modelId?: string): number
  allocate(contextWindow: number, modelId?: string, maxOutputTokens?: number): ContextBudgetAllocation
  assessPressure(usedTokens: number, allocation: ContextBudgetAllocation): ContextPressureReport
  pressureForSession(sessionId: string): ContextPressureReport | undefined
  stats(): ContextBudgetStats
}

const CJK_RE = /[\u3000-\u303f\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uff00-\uffef]/gu
const CODE_PUNCT_RE = /[{}[\]()<>:=;,.+\-*/!&|^~?%#@\\]/gu

/** A zero-filled trailer is not a replacement for a measured prompt in the same stream. */
export function reportedPromptUsage(usage: TokenUsage) {
  const { inputTokens, cacheReadTokens = 0, cacheWriteTokens = 0 } = usage
  if (![inputTokens, cacheReadTokens, cacheWriteTokens].every(
    count => Number.isSafeInteger(count) && count >= 0,
  )) return
  const total = inputTokens + cacheReadTokens + cacheWriteTokens
  if (!Number.isSafeInteger(total) || total === 0) return
  return { inputTokens, cacheReadTokens, cacheWriteTokens, total }
}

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
  // Count without allocating two match arrays proportional to large tool outputs.
  let cjkCount = 0, codeCount = 0
  while (CJK_RE.test(text)) cjkCount++
  while (CODE_PUNCT_RE.test(text)) codeCount++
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
  const safeWindow = Number.isFinite(contextWindow) && contextWindow >= 1 ? Math.floor(contextWindow) : 128_000
  const family = classifyModelFamily(modelId)
  const outputReserve = Math.min(
    Math.floor(safeWindow * 0.25),
    Math.max(2_048, Number.isFinite(maxOutputTokens) && (maxOutputTokens ?? 0) > 0 ? Math.floor(maxOutputTokens!) : 8_192),
  )
  const usable = safeWindow - outputReserve
  const systemBudget = Math.floor(usable * 0.12)
  const memoryBudget = Math.min(12_000, Math.floor(usable * 0.08))
  const toolsBudget = Math.floor(usable * 0.15)
  const historyBudget = usable - systemBudget - memoryBudget - toolsBudget
  return {
    family,
    contextWindow: safeWindow,
    outputReserve,
    systemBudget,
    memoryBudget,
    toolsBudget,
    historyBudget,
    compressionThreshold: Math.max(1, Math.floor(usable * 0.82)),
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

export function installContextBudgetService(ctx: Context): () => void {
  const counters: ContextBudgetStats = {
    monitoredRequests: 0,
    elevatedCount: 0,
    criticalCount: 0,
    maxUtilization: 0,
    latestLevel: 'normal',
  }
  const sessionPressures = new Map<string, { pressure?: ContextPressureReport }>()
  const capabilities = createModelCapabilities(ctx)

  const disposeSessionEnd = ctx.on('session/disposed', session => {
    sessionPressures.delete(String(session.id))
  })

  const disposeStream = ctx.on('llm/stream', async function* (request, next) {
    // Give each stream its own slot. Late completions cannot overwrite a newer
    // request or resurrect a session after disposal.
    const sessionId = request.sessionId ? String(request.sessionId) : undefined
    const slot: { pressure?: ContextPressureReport } = {}
    if (sessionId) {
      sessionPressures.delete(sessionId)
      sessionPressures.set(sessionId, slot)
      if (sessionPressures.size > MAX_TRACKED_CONTEXT_SESSIONS) {
        const oldest = sessionPressures.keys().next().value
        if (oldest !== undefined) sessionPressures.delete(oldest)
      }
    }
    void capabilities.resolve(request.provider, request.model)
    const cooldown = capabilities.waitForRoute(request, request.signal)
    if (cooldown) await cooldown
    let used = 0
    try {
      for await (const chunk of next()) {
        if (chunk.type === 'usage') used = reportedPromptUsage(chunk.usage)?.total ?? used
        if (chunk.type === 'finish' && chunk.reason.kind === 'error') capabilities.observeFailure(request, chunk.reason.failure)
        yield chunk
      }
    } finally {
      if (used > 0) {
        const family = classifyModelFamily(request.model)
        const modelInfo = capabilities.read(request)
        const contextWindow = modelInfo?.context?.contextWindow ?? defaultContextWindowForFamily(family)
        const allocation = allocateContextBudget(contextWindow, request.model, request.maxTokens ?? modelInfo?.defaultMaxTokens)
        const pressure = assessContextPressure(used, allocation)
        counters.monitoredRequests += 1
        counters.latestLevel = pressure.level
        counters.maxUtilization = Math.max(counters.maxUtilization, Math.round(pressure.utilization * 1000) / 1000)
        if (pressure.level === 'elevated') counters.elevatedCount += 1
        if (pressure.level === 'critical') counters.criticalCount += 1
        slot.pressure = pressure
      }
    }
  }, { global: true })

  const dispose = ctx.provide(
    'contextBudget' as never,
    {
      ...createContextBudgetService(
        () => ({ ...counters, capabilities: capabilities.stats() }),
        sessionId => sessionPressures.get(sessionId)?.pressure,
      ),
      resolveModel: capabilities.resolve,
      readModel: capabilities.read,
    },
  )
  return () => {
    disposeStream()
    disposeSessionEnd()
    capabilities.dispose()
    void dispose()
  }
}
