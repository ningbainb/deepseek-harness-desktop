import { asObject, type JsonRecord } from './mcp-apps.ts'
import type { PrivateAppKind } from './private-app.ts'

export interface Entry {
  id: string
  text: string
  detail?: string
  cents?: number
  currency?: string
  stage?: number
  done?: boolean
  due?: number
  repetitions?: number
  fsrs?: JsonRecord
}

export interface AppState { entries: Entry[]; deadline?: number }

// Legacy v1 cards replace one whole state value on each write. Do not allow
// a partial projection to become the next saved value. Unknown properties
// survive edits, and unsupported data remains available for lossless export.
export function readAppState(kind: PrivateAppKind, raw: unknown): AppState | undefined {
  const value = asObject(raw)
  if (!value || !Array.isArray(value.entries) || value.entries.length > 128
    || kind === 'timer' && value.entries.length > 0
    || value.deadline !== undefined && !Number.isSafeInteger(value.deadline)) return undefined
  const ids = new Set<string>()
  const entries: Entry[] = []
  for (const input of value.entries) {
    const row = asObject(input)
    if (!row || typeof row.id !== 'string' || !row.id || row.id.length > 64 || ids.has(row.id)
      || typeof row.text !== 'string' || !row.text.trim() || row.text.length > 250
      || row.detail !== undefined && (typeof row.detail !== 'string' || row.detail.length > 350)
      || row.currency !== undefined && (typeof row.currency !== 'string' || !/^[A-Z]{3}$/u.test(row.currency))
      || row.stage !== undefined && row.stage !== 0 && row.stage !== 1 && row.stage !== 2
      || row.done !== undefined && typeof row.done !== 'boolean'
      || row.fsrs !== undefined && !asObject(row.fsrs)
      || [row.cents, row.due, row.repetitions].some(field => field !== undefined && !Number.isSafeInteger(field))) return undefined
    ids.add(row.id)
    const entry: Entry = { ...row, id: row.id, text: row.text }
    if (kind === 'checklist' && entry.stage === undefined && entry.done !== undefined) entry.stage = Number(entry.done)
    entries.push(entry)
  }
  return { ...value, entries }
}

export function updateEntry(state: AppState, id: string, stage: number, kind: PrivateAppKind): AppState {
  return { ...state, entries: state.entries.map(entry => entry.id !== id ? entry : {
    ...entry, stage, ...(kind === 'checklist' && entry.done !== undefined ? { done: stage === 1 } : {}),
  }) }
}
