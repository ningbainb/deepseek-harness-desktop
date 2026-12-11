import { asObject, McpAppError, type JsonRecord } from './mcp-apps.ts'
import { tableCells, tableFields, tableRowKey, type TableDraft, type TableField } from './private-table.ts'

export const APP_STORAGE_QUOTA = 5 * 1024 * 1024
export const APP_VALUE_LIMIT = 96 * 1024
export const APP_KEY_LIMIT = 128
export const APP_ENTRY_LIMIT = 512
export const PRIVATE_APP_TOOL = 'dsh_private_app'
export const PRIVATE_APP_KIND = 'dsh-private-app'
export const PRIVATE_APP_API = '/api/dsh-private-apps'
export const PRIVATE_APP_STATE_KEY = 'private-app-state'
export const privateAppKinds = ['ledger', 'timer', 'checklist', 'kanban', 'flashcards', 'table'] as const
export type PrivateAppKind = typeof privateAppKinds[number]
export const flashcardGrades = ['again', 'hard', 'good', 'easy'] as const
export type FlashcardGrade = typeof flashcardGrades[number]

export function nextDueFlashcard<T extends { due?: number }>(entries: readonly T[], now: number): T | undefined {
  // A timer waking for a later deadline must not replace the question being answered.
  let next: T | undefined
  for (const item of entries) {
    const due = item.due ?? 0
    if (due <= now && (!next || due < (next.due ?? 0))) next = item
  }
  return next
}

export interface FlashcardReview {
  cardId: string
  grade: FlashcardGrade
  expected: string
}

export function parseFlashcardReview(data: unknown): FlashcardReview {
  const input = asObject(data)
  const grade = flashcardGrades.find(item => item === input?.grade)
  if (!grade || typeof input?.cardId !== 'string' || !input.cardId || input.cardId.length > 64
    || typeof input.expected !== 'string' || !/^[a-f0-9]{64}$/u.test(input.expected)) {
    throw new McpAppError(-32602, 'Invalid flashcard review')
  }
  return { cardId: input.cardId, grade, expected: input.expected }
}

export interface PrivateAppDefinition {
  kind: PrivateAppKind
  title: string
  description?: string
  fields?: TableField[]
}

export interface PrivateAppCardData extends PrivateAppDefinition {
  kindMarker: typeof PRIVATE_APP_KIND
  appId: string
  revision: number
  draft?: TableDraft
}

export interface PrivateAppStorageEntry { key: string; value: unknown }
export interface PrivateAppBundle {
  format: 'dshapp'
  version: 1
  definition: PrivateAppDefinition
  entries: PrivateAppStorageEntry[]
}

export interface PrivateAppSyncRecord {
  id: string
  revision: number
  pinned: boolean
  bundle: PrivateAppBundle
}

export function parsePrivateAppSyncRecords(value: unknown): PrivateAppSyncRecord[] {
  if (!Array.isArray(value) || value.length > 128) throw new McpAppError(-32602, 'Invalid private app backup')
  const ids = new Set<string>()
  const encoder = new TextEncoder()
  return value.map(item => {
    const record = asObject(item)
    if (!record || Object.keys(record).length !== 4 || !appIdValid(record.id) || ids.has(record.id)
      || typeof record.revision !== 'number' || !Number.isSafeInteger(record.revision) || record.revision < 1
      || typeof record.pinned !== 'boolean') throw new McpAppError(-32602, 'Invalid private app backup')
    ids.add(record.id)
    const bundle = parsePrivateAppBundle(record.bundle)
    let bytes = 0
    for (const entry of bundle.entries) {
      const json = JSON.stringify(entry.value)
      const size = typeof json === 'string' ? encoder.encode(json).byteLength : -1
      if (size < 0 || size > APP_VALUE_LIMIT) {
        throw new McpAppError(-32602, 'Invalid private app backup')
      }
      bytes += size + encoder.encode(entry.key).byteLength
    }
    if (bytes > APP_STORAGE_QUOTA) throw new McpAppError(-32602, 'Invalid private app backup')
    return { id: record.id, pinned: record.pinned, revision: record.revision, bundle }
  })
}

export const appIdValid = (value: unknown): value is string =>
  typeof value === 'string' && /^app_[a-f0-9]{32}$/u.test(value)

export function appStorageKey(value: unknown): string {
  if (typeof value !== 'string' || !value || value.length > APP_KEY_LIMIT || /[\u0000-\u001f\u007f]/u.test(value)) {
    throw new McpAppError(-32602, 'Invalid storage key')
  }
  return value
}

export function privateAppDefinition(value: unknown): PrivateAppDefinition {
  const data = asObject(value)
  const title = typeof data?.title === 'string' ? data.title.trim() : ''
  const description = typeof data?.description === 'string' ? data.description.trim() : undefined
  if (!data || !privateAppKinds.some(kind => kind === data.kind) || title.length < 1 || title.length > 100
    || data.description !== undefined && (description === undefined || description.length > 500)) {
    throw new McpAppError(-32602, 'Invalid app definition')
  }
  if (data.kind !== 'table' && data.fields !== undefined) throw new McpAppError(-32602, 'Only tables have fields')
  return {
    kind: data.kind as PrivateAppKind, title, ...(description ? { description } : {}),
    ...(data.kind === 'table' ? { fields: tableFields(data.fields) } : {}),
  }
}

export function privateAppCardData(value: unknown): PrivateAppCardData | undefined {
  const data = asObject(value)
  if (data?.kindMarker !== PRIVATE_APP_KIND || !appIdValid(data.appId) || typeof data.revision !== 'number'
    || !Number.isSafeInteger(data.revision) || data.revision < 1) return undefined
  try {
    const definition = privateAppDefinition(data)
    const draft = asObject(data.draft)
    return {
      ...definition, kindMarker: PRIVATE_APP_KIND, appId: data.appId, revision: data.revision,
      ...(draft && definition.fields
        ? { draft: { key: tableRowKey(draft.key), value: tableCells(definition.fields, draft.value) } } : {}),
    }
  } catch {
    return undefined
  }
}

// Desktop 7 work packs shipped mini-app.dshapp.json with app.items instead
// of the storage envelope. Convert only those four declarative shapes.
function workPackBundle(app: JsonRecord): PrivateAppBundle {
  function invalid(): never { throw new McpAppError(-32602, 'Invalid work pack template') }
  function text(input: unknown, limit = 250) {
    if (typeof input !== 'string' || !input.trim() || input.length > limit) invalid()
    return input.trim()
  }
  if (!Array.isArray(app.items) || !app.items.length || app.items.length > 128
    || typeof app.packId !== 'string' || !/^[a-z0-9-]{1,64}$/u.test(app.packId)) invalid()
  const definition = privateAppDefinition(app)
  const ids = new Set<string>()
  const entries = app.items.map(item => {
    const row = asObject(item)
    if (!row) invalid()
    const id = text(row.id, 64)
    if (ids.has(id)) invalid()
    ids.add(id)
    switch (definition.kind) {
      case 'checklist':
        if (typeof row.done !== 'boolean') invalid()
        return { id, text: text(row.text), stage: Number(row.done) }
      case 'kanban': {
        const stage = ['verify', 'draft', 'ready'].findIndex(column => column === row.column)
        if (stage < 0) invalid()
        return { id, text: text(row.title), stage }
      }
      case 'flashcards': return { id, text: text(row.front), detail: text(row.back, 350), due: 0, repetitions: 0 }
      case 'ledger':
        if (typeof row.currency !== 'string' || !/^[A-Z]{3}$/u.test(row.currency)
          || typeof row.amount !== 'number' || !/^-?\d{1,7}(?:\.\d{1,2})?$/u.test(String(row.amount))) invalid()
        return { id, text: text(row.label), currency: row.currency, cents: Math.round(row.amount * 100) }
      default: return invalid()
    }
  })
  return { format: 'dshapp', version: 1, definition, entries: [{ key: PRIVATE_APP_STATE_KEY, value: { entries } }] }
}

export function parsePrivateAppBundle(value: unknown): PrivateAppBundle {
  const data = asObject(value)
  const app = asObject(data?.app)
  if (data?.format === 'dshapp' && data.version === 1 && app && data.definition === undefined && data.entries === undefined) {
    return workPackBundle(app)
  }
  if (data?.format !== 'dshapp' || data.version !== 1 || !Array.isArray(data.entries) || data.entries.length > APP_ENTRY_LIMIT) {
    throw new McpAppError(-32602, 'Invalid .dshapp file')
  }
  const keys = new Set<string>()
  const definition = privateAppDefinition(data.definition)
  const entries = data.entries.map(raw => {
    const entry = asObject(raw)
    const key = appStorageKey(entry?.key)
    if (!entry || !Object.hasOwn(entry, 'value') || keys.has(key)) throw new McpAppError(-32602, 'Invalid .dshapp data')
    keys.add(key)
    if (definition.fields) return { key: tableRowKey(key), value: tableCells(definition.fields, entry.value) }
    return { key, value: entry.value }
  })
  return { format: 'dshapp', version: 1, definition, entries }
}

export type AppStorageOperation = 'get' | 'set' | 'delete' | 'keys'

export function appStorageInput(operation: string, data: JsonRecord): JsonRecord {
  if (operation === 'keys') return {}
  if (operation === 'get') return { key: appStorageKey(data.key) }
  if (operation === 'delete' || operation === 'set' && Object.hasOwn(data, 'value')) {
    const expected = data.expected
    if (expected !== undefined && expected !== null && (typeof expected !== 'string' || !/^[a-f0-9]{64}$/u.test(expected))) {
      throw new McpAppError(-32602, 'Invalid storage revision')
    }
    return {
      key: appStorageKey(data.key), ...(operation === 'set' ? { value: data.value } : {}),
      ...(expected !== undefined ? { expected } : {}),
      ...(data.appRevision !== undefined ? { appRevision: data.appRevision } : {}),
    }
  }
  throw new McpAppError(-32602, 'Invalid storage operation')
}
