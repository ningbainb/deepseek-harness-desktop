import { randomUUID } from 'node:crypto'
import { relative } from 'node:path'
import { isDeepStrictEqual } from 'node:util'

const MAX_TOTAL_BYTES = 16 * 1024 * 1024
const MAX_TEXT_ROW_BYTES = 480
const FILTER_STRIDE = 64
const ASCII_JSON_BYTES = Uint8Array.from(Array.from({ length: 128 }, (_, point) => jsonCodePointBytes(point)))

export interface StorageReference {
  readonly refId: string
  readonly createdAt: number
  readonly ttlMs: number
  readonly producerTool: string
  readonly totalItems: number
  readonly totalBytes: number
  readonly preview: string
}

interface CacheOwner {
  sessionId: string
  principalId?: string
  producerTool: string
  ttlMs: number
  preview?: string
}

interface CacheInput extends CacheOwner {
  items: readonly Record<string, unknown>[]
}

export type FindFileRow = { path: string; revision: string; matchingLines: number; firstLine: number }

interface FindQuery {
  rootDir: string
  pattern: string
  literal: boolean
  caseSensitive: boolean
}

interface Payload {
  snapshot: string | CacheInput['items']
  totalBytes: number
  totalItems: number
}

function encodeRows(items: CacheInput['items']): Payload {
  const snapshot = JSON.stringify(items)
  return { snapshot, totalItems: items.length, totalBytes: Buffer.byteLength(snapshot) }
}

interface CacheEntry {
  readonly ref: StorageReference
  readonly sessionId: string
  readonly principalId?: string
  // Structured producers hand off serialized snapshots. Decode only on the first read.
  snapshot: Payload['snapshot']
  lastFilter?: FilterIndex
  // The canonical workspace and query belong to the search, not to a pageable row.
  find?: FindQuery
  // Only multi-page JSON values are memoized. References own and release their encodings.
  jsonFields?: WeakMap<object, string>
}

interface FilterIndex {
  filters: [string, unknown][]
  starts: number[]
  total: number
}

function snapshotRows(entry: CacheEntry): CacheInput['items'] {
  if (typeof entry.snapshot === 'string') entry.snapshot = JSON.parse(entry.snapshot) as CacheInput['items']
  return entry.snapshot
}

function matches(row: Record<string, unknown>, filters: [string, unknown][]): boolean {
  return filters.every(([key, value]) => Object.hasOwn(row, key) && (
    row[key] === value || (value !== null && typeof value === 'object' && isDeepStrictEqual(row[key], value))
  ))
}

// JSON Schema maxLength counts Unicode code points. Most keys fit without scanning.
function isProjectionKey(key: unknown): key is string {
  return typeof key === 'string' && (key.length <= 128 ||
    (key.length <= 256 && Array.from(key).length <= 128))
}

function filteredIndex(entry: CacheEntry, rows: CacheInput['items'], filters: [string, unknown][]): FilterIndex {
  const previous = entry.lastFilter
  if (previous?.filters.length === filters.length && filters.every(([key, value], i) =>
    previous.filters[i][0] === key && previous.filters[i][1] === value)) return previous

  // A single sparse index per reference bounds memory even when every row matches.
  const index: FilterIndex = { filters, starts: [], total: 0 }
  for (let i = 0; i < rows.length; i++) {
    if (!matches(rows[i], filters)) continue
    if (index.total % FILTER_STRIDE === 0) index.starts.push(i)
    index.total++
  }
  // Never retain large caller-owned filter objects or arbitrary-length strings.
  if (filters.every(([key, value]) => key.length <= 128 && (value === null ||
    typeof value === 'number' || typeof value === 'boolean' || (typeof value === 'string' && value.length <= 256)))) {
    entry.lastFilter = index
  }
  return index
}

interface ReferenceScope {
  sessionId: string
  principalId?: string
  refId: string
}

type FieldResult =
  | { ok: true; refId: string; encoding: 'text' | 'json'; text: string; nextStart: number | null; complete: boolean; error?: never }
  | { ok: false; refId: string; error: string }

export interface PageResult {
  readonly ok: boolean
  readonly refId: string
  readonly items?: readonly Record<string, unknown>[]
  readonly totalFiltered?: number
  readonly offset?: number
  readonly nextOffset?: number | null
  readonly complete?: boolean
  readonly error?: string
  readonly rowIndex?: number
  readonly fieldNames?: readonly string[]
}

export class ResultCache {
  private readonly entries = new Map<string, CacheEntry>()
  private totalBytes = 0
  private earliestExpiry = Infinity
  private hits = 0
  private misses = 0
  private ttlEvictions = 0
  private capacityEvictions = 0
  private readonly getMaxRefs: () => number
  private readonly now: () => number

  constructor(options: { getMaxRefs?: () => number; now?: () => number } = {}) {
    this.getMaxRefs = options.getMaxRefs ?? (() => 128)
    this.now = options.now ?? (() => Date.now())
  }

  private isExpired(entry: CacheEntry, now: number): boolean {
    return entry.ref.ttlMs > 0 && now - entry.ref.createdAt > entry.ref.ttlMs
  }

  private deleteEntry(id: string): boolean {
    const entry = this.entries.get(id)
    if (!entry) return false
    this.entries.delete(id)
    this.totalBytes = Math.max(0, this.totalBytes - entry.ref.totalBytes)
    return true
  }

  private prune(now: number, maxRefs = Math.max(1, this.getMaxRefs())): void {
    if (now > this.earliestExpiry) {
      this.earliestExpiry = Infinity
      for (const [id, entry] of this.entries) {
        if (this.isExpired(entry, now)) {
          this.deleteEntry(id)
          this.ttlEvictions++
        }
        else if (entry.ref.ttlMs > 0) this.earliestExpiry = Math.min(this.earliestExpiry, entry.ref.createdAt + entry.ref.ttlMs)
      }
    }
    if (this.entries.size <= maxRefs && this.totalBytes <= MAX_TOTAL_BYTES) return
    // Successful lookups move their entry to the end, even within one clock tick.
    for (const id of this.entries.keys()) {
      if (this.entries.size <= maxRefs && this.totalBytes <= MAX_TOTAL_BYTES) break
      this.deleteEntry(id)
      this.capacityEvictions++
    }
  }

  put(params: CacheInput): StorageReference {
    return this.store(params, encodeRows(params.items))
  }

  /** Spill producers must only advertise references that fit the cache. */
  tryPut(params: CacheInput): StorageReference | undefined {
    const ref = this.put(params)
    return this.entries.has(ref.refId) ? ref : undefined
  }

  /** Consume lazy producers only while their complete JSON array can fit in the cache. */
  tryPutRows(params: CacheOwner & { items: Iterable<Record<string, unknown>> }): StorageReference | undefined {
    const blocks: string[] = []
    const pending: string[] = []
    let totalItems = 0
    let totalBytes = 2 // array brackets
    for (const row of params.items) {
      const encoded = JSON.stringify(row)
      totalBytes += Buffer.byteLength(encoded) + (totalItems ? 1 : 0)
      if (totalBytes > MAX_TOTAL_BYTES) {
        this.capacityEvictions++
        return undefined
      }
      totalItems++
      pending.push(encoded)
      // Bound temporary string handles even when millions of tiny rows fit.
      if (pending.length === 512) {
        blocks.push(pending.join(','))
        pending.length = 0
      }
    }
    if (pending.length) blocks.push(pending.join(','))
    return this.store(params, { snapshot: '[' + blocks.join(',') + ']', totalItems, totalBytes })
  }

  tryPutFind(params: FindQuery & { sessionId: string; principalId?: string; ttlMs?: number; items: Iterable<FindFileRow> }) {
    const { sessionId, principalId, ttlMs = 3600000, items, rootDir, pattern, literal, caseSensitive } = params
    const ref = this.tryPutRows({ sessionId, principalId, ttlMs, items, producerTool: 'fast_find' })
    const entry = ref && this.entries.get(ref.refId)
    if (!entry) return undefined
    entry.find = { rootDir, pattern, literal, caseSensitive }
    return ref
  }

  /** Publish related references together so one cannot evict the other before either is returned. */
  tryPutPair(first: CacheInput, second: CacheInput): [StorageReference, StorageReference] | undefined {
    const firstPayload = encodeRows(first.items)
    const secondPayload = encodeRows(second.items)
    const maxRefs = Math.max(1, this.getMaxRefs())
    if (maxRefs < 2 || firstPayload.totalBytes + secondPayload.totalBytes > MAX_TOTAL_BYTES) {
      this.capacityEvictions += 2
      return undefined
    }
    const now = this.now()
    const a = this.createEntry(first, firstPayload, now)
    const b = this.createEntry(second, secondPayload, now)
    this.retain(a)
    this.retain(b)
    this.prune(now, maxRefs)
    return [{ ...a.ref }, { ...b.ref }]
  }

  private createEntry(params: CacheOwner, { totalItems, totalBytes, snapshot }: Payload, now: number): CacheEntry {
    const id = randomUUID()
    const refId = `ref://${encodeURIComponent(params.sessionId)}/${encodeURIComponent(params.producerTool)}/${id}`
    const ref: StorageReference = {
      refId,
      createdAt: now,
      ttlMs: Math.max(0, params.ttlMs),
      producerTool: params.producerTool,
      totalItems,
      totalBytes,
      preview: params.preview ?? `${params.producerTool}: ${totalItems} items (${totalBytes} bytes)`,
    }
    return { ref, sessionId: params.sessionId, principalId: params.principalId, snapshot }
  }

  private retain(entry: CacheEntry): void {
    const { ref } = entry
    this.entries.set(ref.refId, entry)
    if (ref.ttlMs > 0) this.earliestExpiry = Math.min(this.earliestExpiry, ref.createdAt + ref.ttlMs)
    this.totalBytes += ref.totalBytes
  }

  private store(params: CacheOwner, payload: Payload): StorageReference {
    const now = this.now()
    const entry = this.createEntry(params, payload, now)
    if (payload.totalBytes > MAX_TOTAL_BYTES) this.capacityEvictions++
    else this.retain(entry)
    this.prune(now)
    return { ...entry.ref }
  }

  /** Preserve exact content while keeping every row within the smallest supported page. */
  putText(params: CacheOwner & { text: string }): StorageReference | undefined {
    const { text } = params
    const sourceBytes = Buffer.byteLength(text, 'utf8')
    if (sourceBytes > MAX_TOTAL_BYTES) return undefined
    const items: { text: string }[] = []
    const rowOverhead = Buffer.byteLength('{"text":""}', 'utf8')
    let accounted = 2
    let rowStart = 0
    let rowBytes = rowOverhead
    const append = (end: number) => {
      accounted += rowBytes + (items.length ? 1 : 0)
      if (accounted > MAX_TOTAL_BYTES) return false
      items.push({ text: text.slice(rowStart, end) })
      rowStart = end
      rowBytes = rowOverhead
      return true
    }
    // ASCII is the only text whose UTF-8 byte count equals its UTF-16 length.
    if (sourceBytes === text.length) {
      for (let i = 0; i < text.length; i++) {
        const bytes = ASCII_JSON_BYTES[text.charCodeAt(i)]
        if (rowBytes + bytes > MAX_TEXT_ROW_BYTES && !append(i)) return undefined
        rowBytes += bytes
      }
    } else {
      for (let i = 0; i < text.length;) {
        const codePoint = text.codePointAt(i)!
        const width = codePoint > 0xffff ? 2 : 1
        const bytes = jsonCodePointBytes(codePoint)
        if (rowBytes + bytes > MAX_TEXT_ROW_BYTES && !append(i)) return undefined
        rowBytes += bytes
        i += width
      }
    }
    if (!append(text.length)) return undefined
    return this.store(params, { snapshot: items, totalItems: items.length, totalBytes: accounted })
  }

  private lookup(params: ReferenceScope): CacheEntry | undefined {
    const now = this.now()
    this.prune(now)
    const entry = this.entries.get(params.refId)
    if (!entry || entry.sessionId !== params.sessionId || entry.principalId !== params.principalId) {
      this.misses++
      return undefined
    }
    this.hits++
    this.entries.delete(params.refId)
    this.entries.set(params.refId, entry)
    return entry
  }

  readFindFile(params: ReferenceScope & { rootDir: string; index: number }) {
    const entry = this.lookup(params)
    if (!entry) return { ok: false, error: 'reference-not-found' } as const
    if (!entry.find || entry.ref.producerTool !== 'fast_find') return { ok: false, error: 'find-reference-required' } as const
    if (relative(entry.find.rootDir, params.rootDir) !== '') return { ok: false, error: 'workspace-mismatch' } as const
    if (!Number.isSafeInteger(params.index) || params.index < 0 || params.index >= entry.ref.totalItems) {
      return { ok: false, error: 'invalid-row-index' } as const
    }
    // Only tryPutFind attaches this metadata; page callers never get the underlying row object.
    const file = snapshotRows(entry)[params.index] as FindFileRow
    return { ok: true, file: { ...file }, query: { ...entry.find } } as const
  }

  readField(params: ReferenceScope & { rowIndex?: unknown; field?: unknown; start?: unknown; maxBytes?: unknown }): FieldResult {
    const entry = this.lookup(params)
    const { refId, rowIndex, field, maxBytes } = params
    if (!entry) return { ok: false, refId, error: 'reference-not-found' }
    if (typeof rowIndex !== 'number' || !Number.isSafeInteger(rowIndex) || rowIndex < 0 || rowIndex >= entry.ref.totalItems) {
      return { ok: false, refId, error: 'invalid-row-index' }
    }
    const row = snapshotRows(entry)[rowIndex]
    if (typeof field !== 'string' || !Object.prototype.propertyIsEnumerable.call(row, field)) {
      return { ok: false, refId, error: 'field-not-found' }
    }
    const start = params.start === undefined ? 0 : params.start
    if (typeof start !== 'number' || !Number.isSafeInteger(start) || start < 0) {
      return { ok: false, refId, error: 'invalid-field-start' }
    }
    if (maxBytes !== undefined && (typeof maxBytes !== 'number' || !Number.isSafeInteger(maxBytes))) {
      return { ok: false, refId, error: 'invalid-max-bytes' }
    }
    const value = row[field]
    const object = value !== null && typeof value === 'object' ? value : undefined
    const encoded = typeof value === 'string' ? value
      : (object && entry.jsonFields?.get(object)) ?? JSON.stringify(value)
    if (encoded === undefined) return { ok: false, refId, error: 'field-not-found' }
    // Accept EOF for a zero-length read, but never start in the middle of a surrogate pair.
    if (start > encoded.length || (start > 0 && encoded.codePointAt(start - 1)! > 0xffff)) {
      return { ok: false, refId, error: 'invalid-field-start' }
    }
    const budget = pageByteBudget(maxBytes)
    let end = start
    let bytes = 2 // quotes surrounding text on the JSON wire
    while (end < encoded.length) {
      const point = encoded.codePointAt(end)!
      bytes += jsonCodePointBytes(point)
      if (bytes > budget) break
      end += point > 0xffff ? 2 : 1
    }
    const complete = end === encoded.length
    if (object && !complete) (entry.jsonFields ??= new WeakMap()).set(object, encoded)
    return {
      ok: true, refId, encoding: typeof value === 'string' ? 'text' : 'json',
      text: encoded.slice(start, end), nextStart: complete ? null : end, complete,
    }
  }

  page(params: ReferenceScope & {
    offset?: number
    limit?: number
    maxBytes?: number
    fields?: unknown
    equals?: unknown
  }): PageResult {
    const entry = this.lookup(params)
    if (!entry) return { ok: false, refId: params.refId, error: 'reference-not-found' }
    const { refId, fields: requestedFields, equals } = params
    if (equals !== undefined && (equals === null || typeof equals !== 'object' ||
      Object.prototype.toString.call(equals) !== '[object Object]')) {
      return { ok: false, refId, error: 'invalid-equals' }
    }
    const filters: [string, unknown][] = []
    for (const key in equals) {
      if (!Object.hasOwn(equals, key)) continue
      if (filters.length === 16) return { ok: false, refId, error: 'invalid-equals' }
      filters.push([key, (equals as Record<string, unknown>)[key]])
    }
    if (requestedFields !== undefined && (!Array.isArray(requestedFields) || requestedFields.length > 32 ||
      requestedFields.includes(undefined) || !requestedFields.every(isProjectionKey))) return { ok: false, refId, error: 'invalid-fields' }
    const fields = requestedFields?.length ? requestedFields : null
    const rows = snapshotRows(entry)
    const view = filters.length ? filteredIndex(entry, rows, filters) : undefined
    const totalFiltered = view?.total ?? rows.length

    const offset = Math.max(0, Math.floor(params.offset ?? 0))
    const limit = Math.max(1, Math.min(512, Math.floor(params.limit ?? 64)))
    const maxBytes = pageByteBudget(params.maxBytes)

    const pageItems: Record<string, unknown>[] = []
    let bytesUsed = 2
    let index = offset
    let rawIndex = offset
    if (view && offset < totalFiltered) {
      rawIndex = view.starts[Math.floor(offset / FILTER_STRIDE)]
      let skip = offset % FILTER_STRIDE
      while (skip > 0) {
        if (matches(rows[rawIndex++], filters)) skip--
      }
    }

    while (index < totalFiltered && pageItems.length < limit) {
      const rowIndex = rawIndex++
      const sourceRow = rows[rowIndex]
      if (view && !matches(sourceRow, filters)) continue
      const projected = fields
        ? Object.fromEntries(fields.filter(k => Object.hasOwn(sourceRow, k)).map(k => [k, sourceRow[k]]))
        : sourceRow
      const serialized = JSON.stringify(projected)
      const itemBytes = Buffer.byteLength(serialized, 'utf8') + (pageItems.length > 0 ? 1 : 0)
      if (bytesUsed + itemBytes > maxBytes) {
        if (pageItems.length === 0) {
          const fieldNames = Object.keys(projected).filter(isProjectionKey).slice(0, 32)
          return { ok: false, refId: params.refId, error: 'row-exceeds-max-bytes', rowIndex, fieldNames }
        }
        break
      }
      // Page results go back to tool callers, including Host plugins. Keep the snapshot private.
      pageItems.push(JSON.parse(serialized) as Record<string, unknown>)
      bytesUsed += itemBytes
      index++
    }

    const complete = index >= totalFiltered
    return {
      ok: true,
      refId: params.refId,
      items: pageItems,
      totalFiltered,
      offset,
      nextOffset: complete ? null : index,
      complete,
    }
  }

  release(sessionId: string, refId: string, principalId?: string): boolean {
    this.prune(this.now())
    const entry = this.entries.get(refId)
    if (!entry || entry.sessionId !== sessionId || entry.principalId !== principalId) return false
    return this.deleteEntry(refId)
  }

  clearSession(sessionId: string): number {
    this.prune(this.now())
    let removed = 0
    for (const [id, entry] of this.entries) {
      if (entry.sessionId === sessionId && this.deleteEntry(id)) removed++
    }
    return removed
  }

  reclaimAll(): number {
    this.prune(this.now())
    const count = this.entries.size
    this.entries.clear()
    this.totalBytes = 0
    this.earliestExpiry = Infinity
    return count
  }

  stats() {
    this.prune(this.now())
    let totalItems = 0
    for (const entry of this.entries.values()) totalItems += entry.ref.totalItems
    const lookups = this.hits + this.misses
    return {
      totalRefs: this.entries.size, totalBytes: this.totalBytes, totalItems,
      hits: this.hits, misses: this.misses, hitRate: lookups ? this.hits / lookups : null,
      ttlEvictions: this.ttlEvictions, capacityEvictions: this.capacityEvictions,
    }
  }
}

function pageByteBudget(maxBytes?: number): number {
  return Math.max(512, Math.min(65536, Math.floor(maxBytes ?? 16384)))
}

function jsonCodePointBytes(value: number): number {
  if (value === 34 || value === 92 || value === 8 || value === 9 || value === 10 || value === 12 || value === 13) return 2
  if (value < 32 || (value >= 0xd800 && value <= 0xdfff)) return 6
  if (value < 0x80) return 1
  if (value < 0x800) return 2
  return value <= 0xffff ? 3 : 4
}
