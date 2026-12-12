import type { MemoryMatchReason } from './activity.ts'
import { memoryQueryTerms, memoryScopeMatches, rankMemories, visitMemoryTerms, type MemoryQuery, type RankedMemory } from './rank.ts'
import { MAX_MEMORY_INJECTION_ITEMS, type MemoryItem, type MemoryScope } from './schema.ts'

export const MAX_MEMORY_L0_SUMMARY_LENGTH = 96
export const MAX_MEMORY_L1_SUMMARY_LENGTH = 320
export const MAX_MEMORY_L0_INJECTION_LENGTH = 1_600

const graphemes = new Intl.Segmenter('und', { granularity: 'grapheme' })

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
function passageCenter(text: string, query: ReturnType<typeof memoryQueryTerms>, segments: Intl.Segments): number {
  const width = Math.floor(MAX_MEMORY_L0_SUMMARY_LENGTH * 2 / 3)
  const normalized = text.normalize('NFKC')
  const hits: { term: string; start: number }[] = []
  const frequency = new Map<string, number>()
  let left = 0
  let best = 0
  let bestSpan = Infinity
  let center = 0
  visitMemoryTerms(normalized, query.singleHan, (term, start, end) => {
    if (!query.terms.has(term)) return
    hits.push({ term, start })
    frequency.set(term, (frequency.get(term) ?? 0) + 1)
    while (left < hits.length - 1 && (end - hits[left].start > width || frequency.get(hits[left].term)! > 1)) {
      const old = hits[left++].term
      const remaining = frequency.get(old)! - 1
      if (remaining) frequency.set(old, remaining)
      else frequency.delete(old)
    }
    const span = end - hits[left].start
    if (frequency.size > best || (frequency.size === query.terms.size && span < bestSpan)) {
      best = frequency.size
      bestSpan = span
      center = Math.floor((hits[left].start + end) / 2)
    }
  }, true)
  // Ranking uses NFKC. Translate only the winning position back to the
  // original spelling, without building an offset table for the corpus.
  if (center && normalized !== text) {
    let offset = 0
    for (const { index, segment } of segments) {
      offset += segment.normalize('NFKC').length
      if (offset > center) return index
    }
  }
  return center
}

function summarize<Tier extends MemoryRecallSummary['tier']>(item: MemoryItem, tier: Tier, text: string, limit: number, center: number, segments?: Intl.Segments): MemoryRecallSummary<Tier> {
  const truncated = text.length > limit
  let summary = text
  if (truncated) {
    let start = Math.max(0, Math.min(text.length - limit + 1, center - Math.floor((limit - 2) / 2)))
    let end = start === text.length - limit + 1 ? text.length : start + limit - (start ? 2 : 1)
    const first = segments?.containing(start)
    if (first && first.index < start) start = first.index + first.segment.length
    end = segments?.containing(end)?.index ?? end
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
    const segments = text.length > MAX_MEMORY_L0_SUMMARY_LENGTH ? graphemes.segment(text) : undefined
    const center = segments && query.query
      ? passageCenter(text, terms ??= memoryQueryTerms(query.query), segments) : 0
    return {
      l0: summarize(item, 'L0', text, MAX_MEMORY_L0_SUMMARY_LENGTH, center, segments),
      l1: summarize(item, 'L1', text, MAX_MEMORY_L1_SUMMARY_LENGTH, center, segments),
      expiresAt: item.expiresAt,
      reason: reason ?? 'content', reasons, score,
    }
  })
}

export function renderMemoryRecall(matches: readonly MemoryRecallMatch[], budget = MAX_MEMORY_L0_INJECTION_LENGTH): { text: string; included: MemoryRecallMatch[] } {
  const lines: string[] = []
  const included: MemoryRecallMatch[] = []
  const limit = Number.isFinite(budget) ? Math.min(budget, MAX_MEMORY_L0_INJECTION_LENGTH) : MAX_MEMORY_L0_INJECTION_LENGTH
  let length = 0
  for (const match of matches) {
    const line = JSON.stringify(match.l0).replaceAll('<', '\\u003c').replaceAll('>', '\\u003e')
    // Escaping can substantially change the length. Only inject complete JSON
    // records and attribute reuse to records actually present in the prompt.
    if (length + line.length > limit) continue
    lines.push(line)
    included.push(match)
    length += line.length + 1
  }
  return { text: lines.join('\n'), included }
}
