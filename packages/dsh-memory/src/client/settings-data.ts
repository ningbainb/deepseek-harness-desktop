import { isSafeMemoryId, type MemoryPublicItem, type MemoryScope } from '../core/schema.ts'
import type { MemoryTurnSource } from '../core/turn-queue.ts'
import { isMemoryReviewMode, type MemoryReviewStats } from '../core/review-stats.ts'

export interface PendingMemoryItem {
  id: string
  item: MemoryPublicItem
  createdAt: number
}

export interface MemoryCatalog {
  items: MemoryPublicItem[]
  pending: PendingMemoryItem[]
  retainTurnSuggestions?: boolean
  reviewStats?: MemoryReviewStats
}

export interface MemorySourceEvidence {
  source?: MemoryTurnSource
  replacesUpdatedAt?: number
}

export interface MemoryExpiryDraft {
  value: string
  saved?: { value: string; timestamp: number }
}

function localMinute(date: Date): string {
  const twoDigits = (field: number) => String(field).padStart(2, '0')
  const day = [String(date.getFullYear()).padStart(4, '0'), twoDigits(date.getMonth() + 1), twoDigits(date.getDate())].join('-')
  return `${day}T${twoDigits(date.getHours())}:${twoDigits(date.getMinutes())}`
}

export function memoryExpiryDraft(timestamp?: number): MemoryExpiryDraft {
  if (timestamp === undefined) return { value: '' }
  const date = new Date(timestamp)
  const value = Number.isNaN(date.getTime()) ? '' : localMinute(date)
  return { value, saved: { value, timestamp } }
}

/** A null result denotes an invalid local time. An empty field has no expiry. */
export function memoryExpiryTimestamp({ value, saved }: MemoryExpiryDraft): number | undefined | null {
  if (saved && value === saved.value) return saved.timestamp
  if (value === '') return undefined
  const year = /^(\d{4,6})-\d{2}-\d{2}T\d{2}:\d{2}$/u.exec(value)?.[1]
  if (!year) return null
  const date = new Date(year.length === 4 ? value : `+${year.padStart(6, '0')}${value.slice(year.length)}`)
  const timestamp = date.getTime()
  // Check the local fields since Date can roll invalid dates and skipped DST minutes forward.
  return timestamp >= 0 && localMinute(date) === value ? timestamp : null
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function isMemoryItem(value: unknown): value is MemoryPublicItem {
  return isRecord(value) && typeof value.id === 'string'
    && (value.scope === 'global' || value.scope === 'workspace' || value.scope === 'session')
    && typeof value.content === 'string' && Array.isArray(value.tags) && value.tags.every(tag => typeof tag === 'string')
    && typeof value.pinned === 'boolean' && (value.source === 'explicit' || value.source === 'confirmed-suggestion')
    && (value.workspaceId === undefined || typeof value.workspaceId === 'string')
    && (value.sessionId === undefined || typeof value.sessionId === 'string')
    && Number.isSafeInteger(value.createdAt) && Number.isSafeInteger(value.updatedAt)
    && (value.expiresAt === undefined || Number.isSafeInteger(value.expiresAt))
}

export function memoryRequestErrorCode(reason: unknown): unknown {
  return reason instanceof Error && 'code' in reason ? reason.code : undefined
}

async function requestJson(path: string, init: RequestInit): Promise<Record<string, unknown>> {
  const response = await fetch(path, { cache: 'no-store', ...init })
  const value: unknown = await response.json()
  if (!isRecord(value)) throw new Error('invalid memory response')
  if (!response.ok || value.ok !== true) {
    throw Object.assign(new Error('memory request failed'), { code: value.code })
  }
  return value
}

export async function readMemoryCatalog(signal: AbortSignal): Promise<MemoryCatalog> {
  const [items, review] = await Promise.all([readSavedItems(signal), readSuggestions(signal)])
  return { items, ...review }
}

export async function readSavedItems(signal: AbortSignal): Promise<MemoryPublicItem[]> {
  const saved = await requestJson('/api/dsh-memory/items?view=manage&refresh=1', { signal })
  signal.throwIfAborted()
  if (!Array.isArray(saved.items) || !saved.items.every(isMemoryItem)) throw new Error('invalid memory response')
  return saved.items
}

export async function readSuggestions(signal: AbortSignal): Promise<Omit<MemoryCatalog, 'items'>> {
  const suggestions = await requestJson('/api/dsh-memory/pending', { signal })
  signal.throwIfAborted()
  if (!Array.isArray(suggestions.items) || !suggestions.items.every((value): value is PendingMemoryItem => (
    isRecord(value) && typeof value.id === 'string' && typeof value.createdAt === 'number' && isMemoryItem(value.item)
  ))) throw new Error('invalid memory response')
  const reviewStats = parseReviewStats(suggestions.review)
  return {
    pending: suggestions.items,
    ...(typeof suggestions.retainTurnSuggestions === 'boolean' ? { retainTurnSuggestions: suggestions.retainTurnSuggestions } : {}),
    ...(reviewStats === undefined ? {} : { reviewStats }),
  }
}

function parseReviewStats(value: unknown): MemoryReviewStats | undefined {
  if (!isRecord(value) || !isMemoryReviewMode(value.mode)) return undefined
  const { mode, revision, confirmed, dismissed } = value
  if (typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 0
    || typeof confirmed !== 'number' || !Number.isSafeInteger(confirmed) || confirmed < 0
    || typeof dismissed !== 'number' || !Number.isSafeInteger(dismissed) || dismissed < 0) return undefined
  return { mode, revision, confirmed, dismissed }
}

export async function readMemorySource(id: string, updatedAt: number, signal: AbortSignal): Promise<MemorySourceEvidence> {
  const params = new URLSearchParams({ id, updatedAt: String(updatedAt) })
  const { source, replacesUpdatedAt } = await requestJson('/api/dsh-memory/source?' + params, { signal })
  signal.throwIfAborted()
  const evidence: MemorySourceEvidence = {}
  if (source !== null) {
    if (!isRecord(source)) throw new Error('invalid memory source response')
    const { sessionId, seq, time } = source
    if (!isSafeMemoryId(sessionId) || typeof seq !== 'number' || !Number.isSafeInteger(seq) || seq < 0
      || typeof time !== 'number' || !Number.isSafeInteger(time) || time < 0) {
      throw new Error('invalid memory source response')
    }
    evidence.source = { sessionId, seq, time }
  }
  if (typeof replacesUpdatedAt === 'number' && Number.isSafeInteger(replacesUpdatedAt)
    && replacesUpdatedAt >= 0 && replacesUpdatedAt < updatedAt) {
    evidence.replacesUpdatedAt = replacesUpdatedAt
  }
  return evidence
}

export function postMemoryJson(path: string, body: unknown): Promise<Record<string, unknown>> {
  return requestJson(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}

export function filterMemoryItems(items: readonly MemoryPublicItem[], scope: MemoryScope | 'all', query: string): MemoryPublicItem[] {
  const normalize = (value: string) => value.normalize('NFKC').toLocaleLowerCase()
  const terms = normalize(query).trim().split(/\s+/u).filter(Boolean)
  return items.filter(item => {
    if (scope !== 'all' && item.scope !== scope) return false
    if (terms.length === 0) return true
    const fields = [item.content, ...item.tags, item.workspaceId ?? '', item.sessionId ?? ''].map(normalize)
    return terms.every(term => fields.some(field => field.includes(term)))
  }).sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt - a.updatedAt)
}
