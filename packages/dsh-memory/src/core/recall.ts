import type { MemoryMatchReason } from './activity.ts'
import { memoryQueryTerms, memoryScopeMatches, rankMemories, visitMemoryTerms, type MemoryQuery, type RankedMemory } from './rank.ts'
import { MAX_MEMORY_INJECTION_ITEMS, type MemoryItem, type MemoryScope } from './schema.ts'

export const MAX_MEMORY_L0_SUMMARY_LENGTH = 96
export const MAX_MEMORY_L1_SUMMARY_LENGTH = 320
export const MAX_MEMORY_L0_INJECTION_LENGTH = 1_600

export interface MemoryRecallSummary<Tier extends 'L0' | 'L1' = 'L0' | 'L1'> {
  tier: Tier
  id: string
  updatedAt: number
  scope: MemoryScope
  summary: string
  truncated: boolean
}

export interface MemoryRecallMatch {
  l0: MemoryRecallSummary<'L0'>
  l1: MemoryRecallSummary<'L1'>
  expiresAt?: number
  reason: NonNullable<RankedMemory['reason']>
  reasons?: readonly MemoryMatchReason[]
  score?: number
}

export interface MemorySearchMatch {
  id: string
  updatedAt: number
  reasons: readonly MemoryMatchReason[]
  score: number
}

export interface MemoryRecallQuery extends MemoryQuery {
  excluded: readonly string[]
  indexed?: { revision: string; matches: readonly MemorySearchMatch[] }
}

export function matchesRecallScope(item: MemoryItem, query: MemoryQuery): boolean {
  return memoryScopeMatches(item, query) && (item.expiresAt === undefined || item.expiresAt > query.now)
}

export function findRecallRecord(items: readonly MemoryItem[], query: MemoryQuery, id: string, updatedAt: number): MemoryItem | undefined {
  return items.find(item => item.id === id && item.updatedAt === updatedAt && matchesRecallScope(item, query))
}

export function rankIndexedMemories(items: readonly MemoryItem[], hits: readonly MemorySearchMatch[]): RankedMemory[] {
  const byId = new Map(items.map(item => [item.id, item]))
  return hits.slice(0, MAX_MEMORY_INJECTION_ITEMS).flatMap(hit => {
    const item = byId.get(hit.id)
    if (!item || item.updatedAt !== hit.updatedAt) return []
    const tag = hit.reasons.includes('tags')
    return [{
      item,
      scopeRank: item.scope === 'session' ? 3 : item.scope === 'workspace' ? 2 : 1,
      overlap: 0,
      reason: tag && hit.reasons.includes('keyword') ? 'content-and-tag' : tag ? 'tag' : 'content',
      score: hit.score,
      reasons: hit.reasons,
    }]
  })
}

// Prefer the passage covering the most distinct query terms, so a repeated
// header cannot outweigh a specific decision later in the record. Reserve a
// third of the L0 window for context, including negation and qualifiers.
function passageCenter(text: string, query: ReturnType<typeof memoryQueryTerms>): number {
  const width = Math.floor(MAX_MEMORY_L0_SUMMARY_LENGTH * 2 / 3)
  const hits: { term: string; start: number }[] = []
  const frequency = new Map<string, number>()
  let left = 0
  let best = 0
  let center = 0
  visitMemoryTerms(text, query.singleHan, (term, start, end) => {
    if (!query.terms.has(term)) return
    hits.push({ term, start })
    frequency.set(term, (frequency.get(term) ?? 0) + 1)
    while (left < hits.length - 1 && end - hits[left].start > width) {
      const old = hits[left++].term
      const remaining = frequency.get(old)! - 1
      if (remaining) frequency.set(old, remaining)
      else frequency.delete(old)
    }
    if (frequency.size > best) {
      best = frequency.size
      center = Math.floor((hits[left].start + end) / 2)
    }
  })
  return center
}

function summarize<Tier extends MemoryRecallSummary['tier']>(item: MemoryItem, tier: Tier, text: string, limit: number, center: number): MemoryRecallSummary<Tier> {
  const truncated = text.length > limit
  let summary = text
  if (truncated) {
    const start = Math.max(0, Math.min(text.length - limit + 1, center - Math.floor((limit - 2) / 2)))
    const end = start === text.length - limit + 1 ? text.length : start + limit - (start ? 2 : 1)
    const excerpt = text.slice(start, end).replace(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/gu, '').trim()
    summary = (start ? '…' : '') + excerpt + (end < text.length ? '…' : '')
  }
  return { tier, id: item.id, updatedAt: item.updatedAt, scope: item.scope, summary, truncated }
}

export function summarizeRecall(items: readonly MemoryItem[], query: MemoryRecallQuery, indexed: boolean): MemoryRecallMatch[] {
  const excluded = new Set(query.excluded)
  const visible = items.filter(item => !excluded.has(item.id) && matchesRecallScope(item, query))
  const ranked = indexed && query.indexed ? rankIndexedMemories(visible, query.indexed.matches) : rankMemories(visible, query)
  let terms: ReturnType<typeof memoryQueryTerms> | undefined
  return ranked.map(({ item, reason, reasons, score }) => {
    const text = item.content.trim().replace(/\s+/gu, ' ')
    const center = text.length > MAX_MEMORY_L0_SUMMARY_LENGTH && query.query
      ? passageCenter(text, terms ??= memoryQueryTerms(query.query)) : 0
    return {
      l0: summarize(item, 'L0', text, MAX_MEMORY_L0_SUMMARY_LENGTH, center),
      l1: summarize(item, 'L1', text, MAX_MEMORY_L1_SUMMARY_LENGTH, center),
      expiresAt: item.expiresAt,
      reason: reason ?? 'content', reasons, score,
    }
  })
}

export function renderMemoryRecall(matches: readonly MemoryRecallMatch[]): { text: string; included: MemoryRecallMatch[] } {
  const lines: string[] = []
  const included: MemoryRecallMatch[] = []
  let length = 0
  for (const match of matches) {
    const line = JSON.stringify(match.l0).replaceAll('<', '\\u003c').replaceAll('>', '\\u003e')
    if (length + line.length > MAX_MEMORY_L0_INJECTION_LENGTH) break
    lines.push(line)
    included.push(match)
    length += line.length + 1
  }
  return { text: lines.join('\n'), included }
}
