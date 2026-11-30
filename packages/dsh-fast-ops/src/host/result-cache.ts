import { randomUUID } from 'node:crypto'

const MAX_TOTAL_BYTES = 16 * 1024 * 1024
const MAX_TEXT_ROW_BYTES = 480

export interface StorageReference {
  readonly refId: string
  readonly createdAt: number
  readonly ttlMs: number
  readonly producerTool: string
  readonly totalItems: number
  readonly totalBytes: number
  readonly preview: string
}

interface CacheInput {
  sessionId: string
  principalId?: string
  producerTool: string
  items: readonly Record<string, unknown>[]
  ttlMs: number
  preview?: string
}

interface CacheEntry {
  readonly ref: StorageReference
  readonly sessionId: string
  readonly principalId?: string
  readonly items: readonly Record<string, unknown>[]
  // Only multi-page JSON values are memoized. References own and release their encodings.
  jsonFields?: WeakMap<object, string>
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
    return this.store(params, Buffer.byteLength(JSON.stringify(params.items), 'utf8'))
  }

  /** Spill producers must only advertise references that fit the cache. */
  tryPut(params: CacheInput): StorageReference | undefined {
    const ref = this.put(params)
    return this.entries.has(ref.refId) ? ref : undefined
  }

  /** Publish related references together so one cannot evict the other before either is returned. */
  tryPutPair(first: CacheInput, second: CacheInput): [StorageReference, StorageReference] | undefined {
    const firstBytes = Buffer.byteLength(JSON.stringify(first.items), 'utf8')
    const secondBytes = Buffer.byteLength(JSON.stringify(second.items), 'utf8')
    const maxRefs = Math.max(1, this.getMaxRefs())
    if (maxRefs < 2 || firstBytes + secondBytes > MAX_TOTAL_BYTES) {
      this.capacityEvictions += 2
      return undefined
    }
    const now = this.now()
    const a = this.createEntry(first, firstBytes, now)
    const b = this.createEntry(second, secondBytes, now)
    this.retain(a)
    this.retain(b)
    this.prune(now, maxRefs)
    return [a.ref, b.ref]
  }

  private createEntry(params: CacheInput, totalBytes: number, now: number): CacheEntry {
    const id = randomUUID()
    const refId = `ref://${encodeURIComponent(params.sessionId)}/${encodeURIComponent(params.producerTool)}/${id}`
    const ref: StorageReference = {
      refId,
      createdAt: now,
      ttlMs: Math.max(0, params.ttlMs),
      producerTool: params.producerTool,
      totalItems: params.items.length,
      totalBytes,
      preview: params.preview ?? `${params.producerTool}: ${params.items.length} items (${totalBytes} bytes)`,
    }
    return { ref, sessionId: params.sessionId, principalId: params.principalId, items: params.items }
  }

  private retain(entry: CacheEntry): void {
    const { ref } = entry
    this.entries.set(ref.refId, entry)
    if (ref.ttlMs > 0) this.earliestExpiry = Math.min(this.earliestExpiry, ref.createdAt + ref.ttlMs)
    this.totalBytes += ref.totalBytes
  }

  private store(params: CacheInput, totalBytes: number): StorageReference {
    const now = this.now()
    const entry = this.createEntry(params, totalBytes, now)
    if (totalBytes > MAX_TOTAL_BYTES) this.capacityEvictions++
    else this.retain(entry)
    this.prune(now)
    return entry.ref
  }

  /** Preserve exact content while keeping every row within the smallest supported page. */
  putText(params: {
    sessionId: string
    principalId?: string
    producerTool: string
    text: string
    ttlMs: number
    preview?: string
  }): StorageReference | undefined {
    if (Buffer.byteLength(params.text, 'utf8') > MAX_TOTAL_BYTES) return undefined
    const items: { text: string }[] = []
    const rowOverhead = Buffer.byteLength('{"text":""}', 'utf8')
    let accounted = 2
    let rowStart = 0
    let rowBytes = rowOverhead
    const append = (end: number) => {
      accounted += rowBytes + (items.length ? 1 : 0)
      if (accounted > MAX_TOTAL_BYTES) return false
      items.push({ text: params.text.slice(rowStart, end) })
      rowStart = end
      rowBytes = rowOverhead
      return true
    }
    for (let i = 0; i < params.text.length;) {
      const codePoint = params.text.codePointAt(i)!
      const width = codePoint > 0xffff ? 2 : 1
      const bytes = jsonCodePointBytes(codePoint)
      if (rowBytes + bytes > MAX_TEXT_ROW_BYTES && !append(i)) return undefined
      rowBytes += bytes
      i += width
    }
    if (!append(params.text.length)) return undefined
    return this.store({ ...params, items }, accounted)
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

  readField(params: ReferenceScope & { rowIndex?: unknown; field?: unknown; start?: unknown; maxBytes?: unknown }): FieldResult {
    const entry = this.lookup(params)
    const { refId, rowIndex, field, maxBytes } = params
    if (!entry) return { ok: false, refId, error: 'reference-not-found' }
    if (typeof rowIndex !== 'number' || !Number.isSafeInteger(rowIndex) || rowIndex < 0 || rowIndex >= entry.items.length) {
      return { ok: false, refId, error: 'invalid-row-index' }
    }
    const row = entry.items[rowIndex]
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
    fields?: readonly string[]
    equals?: Record<string, unknown>
  }): PageResult {
    const entry = this.lookup(params)
    if (!entry) return { ok: false, refId: params.refId, error: 'reference-not-found' }
    let matchingRows: number[] | undefined
    if (params.equals && typeof params.equals === 'object') {
      const filters = Object.entries(params.equals).slice(0, 16)
      if (filters.length > 0) {
        matchingRows = []
        for (let i = 0; i < entry.items.length; i++) {
          if (filters.every(([k, v]) => entry.items[i][k] === v)) matchingRows.push(i)
        }
      }
    }
    const totalFiltered = matchingRows?.length ?? entry.items.length

    const offset = Math.max(0, Math.floor(params.offset ?? 0))
    const limit = Math.max(1, Math.min(512, Math.floor(params.limit ?? 64)))
    const maxBytes = pageByteBudget(params.maxBytes)
    const fields = Array.isArray(params.fields) && params.fields.length > 0
      ? params.fields.slice(0, 32).filter((f): f is string => typeof f === 'string' && f.length <= 128)
      : null

    const pageItems: Record<string, unknown>[] = []
    let bytesUsed = 2
    let index = offset

    while (index < totalFiltered && pageItems.length < limit) {
      const rowIndex = matchingRows?.[index] ?? index
      const sourceRow = entry.items[rowIndex]
      const projected = fields
        ? Object.fromEntries(fields.filter(k => Object.hasOwn(sourceRow, k)).map(k => [k, sourceRow[k]]))
        : sourceRow
      const itemBytes = Buffer.byteLength(JSON.stringify(projected), 'utf8') + (pageItems.length > 0 ? 1 : 0)
      if (bytesUsed + itemBytes > maxBytes) {
        if (pageItems.length === 0) {
          const fieldNames = Object.keys(projected).filter(key => key.length <= 128).slice(0, 32)
          return { ok: false, refId: params.refId, error: 'row-exceeds-max-bytes', rowIndex, fieldNames }
        }
        break
      }
      pageItems.push(projected)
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
    const entry = this.entries.get(refId)
    if (!entry || entry.sessionId !== sessionId || entry.principalId !== principalId) return false
    return this.deleteEntry(refId)
  }

  clearSession(sessionId: string): number {
    let removed = 0
    for (const [id, entry] of this.entries) {
      if (entry.sessionId === sessionId && this.deleteEntry(id)) removed++
    }
    return removed
  }

  reclaimAll(): number {
    const count = this.entries.size
    this.entries.clear()
    this.totalBytes = 0
    return count
  }

  stats() {
    this.prune(this.now())
    let totalItems = 0
    for (const entry of this.entries.values()) totalItems += entry.items.length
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
