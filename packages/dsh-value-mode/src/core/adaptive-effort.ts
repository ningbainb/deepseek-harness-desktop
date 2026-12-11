/**
 * Task-adaptive reasoning effort selector for Value Mode.
 * Always honors explicit user/route reasoning effort (including `max` compatibility),
 * and when none is pinned, chooses a balanced effort supported by the target model
 * based on strategy (saver/balanced/powerful), agent role (controller/subagent),
 * and task complexity.
 */
import type { ValueModeStrategy } from './config.ts'

export type AdaptiveComplexity = 'simple' | 'standard' | 'complex'

export interface AdaptiveReasoningInput<Effort extends string = string> {
  role: 'controller' | 'subagent'
  strategy: ValueModeStrategy
  complexity?: AdaptiveComplexity
  reasoning?: { efforts: readonly { id: Effort }[] }
}

const EFFORT_RANK = ['minimal', 'none', 'low', 'medium', 'high', 'xhigh', 'max'] as const

function rankEffort(id: string): number {
  const lower = id.toLowerCase()
  const idx = EFFORT_RANK.indexOf(lower as (typeof EFFORT_RANK)[number])
  return idx === -1 ? 3 : idx
}

function pickNearest<Effort extends string>(efforts: readonly { id: Effort }[], preferred: readonly string[]): Effort | undefined {
  if (!efforts.length) return undefined
  for (const candidate of preferred) {
    const exact = efforts.find(item => item.id.toLowerCase() === candidate)
    if (exact) return exact.id
  }
  // The SDK orders opaque effort IDs from least to most intensive. Avoid
  // silently choosing the first level for every task on custom providers.
  if (efforts.every(item => !EFFORT_RANK.some(name => name === item.id.toLowerCase()))) {
    const target = preferred[0]
    const quantile = target === 'high' || target === 'max' ? 1 : target === 'medium' ? 0.5 : 0
    return efforts[Math.round(quantile * (efforts.length - 1))].id
  }
  const sorted = [...efforts].sort((a, b) => rankEffort(a.id) - rankEffort(b.id))
  const targetRank = rankEffort(preferred[0] ?? 'medium')
  let best = sorted[0]
  let bestDiff = Math.abs(rankEffort(best.id) - targetRank)
  for (const item of sorted.slice(1)) {
    const diff = Math.abs(rankEffort(item.id) - targetRank)
    if (diff < bestDiff) {
      best = item
      bestDiff = diff
    }
  }
  return best.id
}

const COMPLEX_KEYWORDS_RE = /(?:架构|重构|排查|根因|死锁|内存泄漏|并发|竞态|迁移|全量|设计方案|性能优化|安全审计|回归|深入分析|全面|逐个|architecture|refactor|root\s*cause|deadlock|memory\s*leak|race\s*condition|benchmark|migration|end[- ]to[- ]end|multi[- ]file|security\s*audit|debug|investigate|optimize)/iu
const SIMPLE_LEADING_RE = /^(?:hi|hello|hey|thanks|thank\s+you|ok|yes|no|你好|您好|谢谢|好的|帮我翻译|翻译一下|总结一下|解释一下|什么是|查看|列出|看看)\b/iu

/**
 * Lightweight deterministic prompt/turn complexity classifier so Value Mode
 * adapts reasoning effort dynamically without adding model latency.
 */
export function classifyTaskComplexity(
  prompt?: string,
  options?: { step?: number },
): AdaptiveComplexity {
  if (typeof options?.step === 'number' && options.step >= 6) return 'complex'
  const text = typeof prompt === 'string' ? prompt.trim() : ''
  if (!text) return 'standard'
  if (text.length >= 600) return 'complex'
  const codeBlockCount = (text.match(/```/gu)?.length ?? 0) / 2
  const lineCount = text.split(/\r?\n/u).length
  if (
    codeBlockCount >= 2
    || lineCount >= 18
    || COMPLEX_KEYWORDS_RE.test(text)
  ) {
    return 'complex'
  }
  if (
    text.length <= 140
    && codeBlockCount === 0
    && lineCount <= 2
    && (SIMPLE_LEADING_RE.test(text) || text.length <= 48)
  ) {
    return 'simple'
  }
  return 'standard'
}

export function selectAdaptiveReasoningEffort<Effort extends string>(input: AdaptiveReasoningInput<Effort>): Effort | undefined {
  const efforts = input.reasoning?.efforts
  if (!efforts || efforts.length === 0) return undefined
  const complexity = input.complexity ?? 'standard'

  if (input.role === 'subagent') {
    if (input.strategy === 'saver') return pickNearest(efforts, ['low', 'minimal', 'medium'])
    if (input.strategy === 'powerful') return pickNearest(efforts, complexity === 'complex' ? ['high', 'medium'] : ['medium', 'high'])
    return pickNearest(efforts, complexity === 'complex' ? ['medium', 'low'] : ['low', 'medium'])
  }

  // Controller
  if (input.strategy === 'saver') {
    return pickNearest(efforts, complexity === 'complex' ? ['medium', 'low'] : ['low', 'medium'])
  }
  if (input.strategy === 'powerful') {
    return pickNearest(efforts, complexity === 'simple' ? ['high', 'medium'] : ['max', 'xhigh', 'high'])
  }
  return pickNearest(efforts, complexity === 'complex' ? ['high', 'medium'] : complexity === 'simple' ? ['low', 'medium'] : ['medium', 'high'])
}
