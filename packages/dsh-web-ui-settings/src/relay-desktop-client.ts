/**
 * Host-only bai Evolution v1 desktop service client.
 * Secrets stay exclusively inside the Host and are never returned or logged.
 * Missing or unsupported v1 endpoints (404/405/501) downgrade cleanly to
 * `unavailable` without disrupting standard `/v1/models` operation.
 */
import { createHash } from 'node:crypto'
import { discardRelayBody, fetchRelayResponse, readRelayJson } from './core/relay-response.ts'
import {
  RELAY_BASE_URL,
  RELAY_PROVIDER_ID,
  type RelayCapabilityAvailability,
  type RelayDesktopBalanceEntry,
  type RelayDesktopGrowthReservation,
  type RelayDesktopOverviewResponse,
  type RelayDesktopPriceEntry,
  type RelayDesktopServiceRoute,
  type RelayDesktopUsageEntry,
} from './relay-protocol.ts'

const DESKTOP_API_BASE = RELAY_BASE_URL.replace(/\/+$/u, '') + '/desktop'
const REQUEST_TIMEOUT_MS = 8_000
const MAX_RESPONSE_BYTES = 512 * 1024
export const RELAY_DESKTOP_CACHE_TTL_MS = 60_000

function fresh(at: number, now = Date.now()): boolean {
  return now >= at && now - at < RELAY_DESKTOP_CACHE_TTL_MS
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function safeString(value: unknown, max = 160): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  if (trimmed === '' || trimmed.length > max || /[\u0000-\u001f\u007f]/u.test(trimmed)) return undefined
  return trimmed
}

function safeMinorUnits(value: unknown): string | undefined {
  if (typeof value === 'string' && /^-?\d{1,24}$/u.test(value.trim())) return value.trim()
  if (typeof value === 'number' && Number.isSafeInteger(value)) return String(value)
  return undefined
}

export function formatMinorUnits(minor: string, decimals: number, currency: string): string {
  const safeDecimals = Number.isSafeInteger(decimals) && decimals >= 0 && decimals <= 8 ? decimals : 2
  const negative = minor.startsWith('-')
  const digits = (negative ? minor.slice(1) : minor).padStart(safeDecimals + 1, '0')
  const whole = safeDecimals === 0 ? digits : digits.slice(0, -safeDecimals)
  const frac = safeDecimals === 0 ? '' : `.${digits.slice(-safeDecimals)}`
  const sign = negative ? '-' : ''
  const upper = currency.toUpperCase()
  const prefix = upper === 'USD' ? '$' : upper === 'CNY' ? '¥' : `${upper} `
  return `${sign}${prefix}${whole}${frac}`
}

type ServiceReply =
  | { state: 'available'; data: Record<string, unknown> }
  | { state: 'unavailable' | 'unconfirmed' }
type ServiceRequest = { method?: 'GET' | 'POST'; body?: Record<string, unknown>; idempotencyKey?: string }

// A gateway can return a JSON failure with HTTP 200. Do not cache its fields,
// pass through its error text, or treat a rejected write as acknowledged.
function failedReply(data: Record<string, unknown>): boolean {
  if ((data.ok !== undefined && data.ok !== true) || (data.success !== undefined && data.success !== true)) return true
  if (data.error || (Array.isArray(data.errors) && data.errors.length)) return true
  return [data.status, data.state].some(value => typeof value === 'string'
    && /^(error|failed|failure|denied|declined|rejected|expired|unconfirmed|unavailable)$/i.test(value.trim()))
}

function isCancelled(value: unknown): boolean {
  return typeof value === 'string' && /^cancell?ed$/i.test(value.trim())
}

function confirmsCancellation(data: Record<string, unknown>, ref: string): boolean {
  if (data.reservationRef !== undefined && data.reservationRef !== ref) return false
  let confirmed = false
  for (const flag of [data.cancelled, data.canceled]) {
    if (flag === undefined) continue
    if (flag !== true) return false
    confirmed = true
  }
  for (const value of [data.status, data.state]) {
    if (value === undefined) continue
    if (isCancelled(value)) confirmed = true
    else if (typeof value !== 'string' || !/^(ok|success|available)$/i.test(value.trim())) return false
  }
  return confirmed
}

function parseBalances(payload: unknown): { accountRef?: string; asOf?: string; balances: RelayDesktopBalanceEntry[] } | undefined {
  if (!isRecord(payload)) return undefined
  const rawList = Array.isArray(payload.balances) ? payload.balances : payload.currencies
  if (!Array.isArray(rawList)) return undefined
  const balances: RelayDesktopBalanceEntry[] = []
  for (const item of rawList) {
    if (!isRecord(item)) continue
    const currency = safeString(item.currency, 12)?.toUpperCase()
    const availableMinor = safeMinorUnits(item.available ?? item.availableMinor)
    const reservedMinor = safeMinorUnits(item.reserved ?? item.reservedMinor) ?? '0'
    const decimals = typeof item.decimals === 'number' && Number.isSafeInteger(item.decimals) && item.decimals >= 0 && item.decimals <= 8
      ? item.decimals
      : 2
    if (!currency || availableMinor === undefined) continue
    balances.push({
      currency,
      decimals,
      availableMinor,
      reservedMinor,
      formattedAvailable: formatMinorUnits(availableMinor, decimals, currency),
      ...(reservedMinor !== '0' ? { formattedReserved: formatMinorUnits(reservedMinor, decimals, currency) } : {}),
    })
  }
  return {
    accountRef: safeString(payload.accountRef, 128),
    asOf: safeString(payload.asOf, 64),
    balances,
  }
}

function parseRoutes(payload: unknown): { asOf?: string; routes: RelayDesktopServiceRoute[] } | undefined {
  if (!isRecord(payload) || !Array.isArray(payload.routes)) return undefined
  const routes: RelayDesktopServiceRoute[] = []
  for (const item of payload.routes) {
    if (!isRecord(item)) continue
    const provider = safeString(item.provider, 64)
    const model = safeString(item.model, 160)
    const status = item.status === 'available' || item.status === 'degraded' || item.status === 'unavailable' ? item.status : undefined
    if (!provider || !model || !status) continue
    const retryAfterSeconds = typeof item.retryAfterSeconds === 'number' && Number.isSafeInteger(item.retryAfterSeconds) && item.retryAfterSeconds >= 0
      ? item.retryAfterSeconds
      : undefined
    routes.push({ provider, model, status, asOf: safeString(item.asOf, 64), ...(retryAfterSeconds === undefined ? {} : { retryAfterSeconds }) })
  }
  return { asOf: safeString(payload.asOf, 64), routes }
}

function priceKey(provider: string, model: string): string {
  return JSON.stringify([provider, model])
}

function parsePrices(payload: unknown) {
  const prices: RelayDesktopPriceEntry[] = []
  // A null entry reserves an explicitly listed but invalid or ambiguous route.
  // It must never become an alias match simply because a row failed validation.
  const byRoute = new Map<string, RelayDesktopPriceEntry | null>()
  if (!isRecord(payload) || !Array.isArray(payload.prices)) return { prices, byRoute, asOf: undefined }
  const finite = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined
  for (const item of payload.prices) {
    if (!isRecord(item)) continue
    const provider = safeString(item.provider, 64)
    const model = safeString(item.model, 160)
    if (!provider || !model) continue
    const key = priceKey(provider, model)
    const duplicate = byRoute.has(key)
    byRoute.set(key, null)
    const version = safeString(item.version, 64)
    const currency = safeString(item.currency, 12)?.toUpperCase()
    if (!version || !currency) continue
    const reasoningPerMillion = finite(item.reasoningPerMillion)
    const effectiveAt = safeString(item.effectiveAt, 64)
    if ((item.reasoningPerMillion !== undefined && reasoningPerMillion === undefined)
      || (item.effectiveAt !== undefined && effectiveAt === undefined)) continue
    const entry = {
      provider,
      model,
      version,
      currency,
      effectiveAt,
      inputPerMillion: finite(item.inputPerMillion),
      cacheReadPerMillion: finite(item.cacheReadPerMillion),
      cacheWritePerMillion: finite(item.cacheWritePerMillion),
      outputPerMillion: finite(item.outputPerMillion),
      reasoningPerMillion,
    }
    prices.push(entry)
    if (!duplicate) byRoute.set(key, entry)
  }
  return { asOf: safeString(payload.asOf, 64), prices, byRoute }
}

function parseUsage(payload: unknown): { nextCursor?: string; entries: RelayDesktopUsageEntry[] } {
  if (!isRecord(payload) || !Array.isArray(payload.entries)) return { entries: [] }
  const seen = new Set<string>()
  const entries: RelayDesktopUsageEntry[] = []
  for (const item of payload.entries) {
    if (!isRecord(item)) continue
    const entryRef = safeString(item.entryRef, 128)
    const at = safeString(item.at, 64)
    const status = safeString(item.status, 32)
    const currency = safeString(item.currency, 12)?.toUpperCase()
    const amountMinor = safeMinorUnits(item.amountMinor ?? item.amount)
    const decimals = typeof item.decimals === 'number' && Number.isSafeInteger(item.decimals) ? item.decimals : 2
    if (!entryRef || seen.has(entryRef) || !at || !status || !currency || amountMinor === undefined) continue
    seen.add(entryRef)
    entries.push({
      entryRef,
      at,
      status,
      currency,
      amountMinor,
      decimals,
      requestRef: safeString(item.requestRef, 128),
      priceVersion: safeString(item.priceVersion, 64),
    })
  }
  return { nextCursor: safeString(payload.nextCursor, 256), entries }
}

export class RelayDesktopV1Client {
  private revision = 0
  private credentialId: string | undefined
  private readonly reads = new Map<string, Promise<ServiceReply>>()
  private readonly activeReads = new Set<AbortController>()
  private lastOverview: { at: number; value: RelayDesktopOverviewResponse } | undefined
  private lastPrices: ({ at: number } & ReturnType<typeof parsePrices>) | undefined

  constructor(private readonly fetchImpl: typeof fetch = globalThis.fetch) {}

  get cacheRevision(): number { return this.revision }

  clearCache(): void {
    this.revision++
    this.credentialId = undefined
    this.reads.clear()
    for (const controller of this.activeReads) controller.abort()
    this.activeReads.clear()
    this.lastOverview = undefined
    this.lastPrices = undefined
  }

  // A credential changed by another host can become readable before its
  // notification. Scope both completed and pending reads to the resolved key,
  // without keeping the raw key in a long-lived cache.
  private selectCredential(apiKey: string): number {
    const id = createHash('sha256').update(apiKey).digest('base64')
    if (this.credentialId !== undefined && this.credentialId !== id) this.clearCache()
    this.credentialId = id
    return this.revision
  }

  /** Return cached live bai v1 tariff entry for a provider/model when available. */
  lookupTariff(provider: string, model: string): RelayDesktopPriceEntry | undefined {
    const cached = this.lastPrices
    const now = Date.now()
    if (!cached || !fresh(cached.at, now)) return undefined
    // The local project-relay profile is bai. An upstream with the same model
    // id is not the requested route, and price-list order is not a version rule.
    const exact = cached.byRoute.get(priceKey(provider, model))
    const entry = exact === undefined && provider === RELAY_PROVIDER_ID
      ? cached.byRoute.get(priceKey('bai', model))
      : exact
    if (!entry) return undefined
    if (entry.effectiveAt !== undefined && !(Date.parse(entry.effectiveAt) <= now)) return undefined
    return entry
  }

  // The host owns one credential revision at a time. Never combine writes
  // or allow a previous read's cleanup to evict the new account's request.
  private request(apiKey: string, path: string, init: ServiceRequest = {}): Promise<ServiceReply> {
    if (init.method === 'POST') return this.performRequest(apiKey, path, init)
    const pending = this.reads.get(path)
    if (pending) return pending
    const read = this.performRequest(apiKey, path, init).finally(() => {
      if (this.reads.get(path) === read) this.reads.delete(path)
    })
    this.reads.set(path, read)
    return read
  }

  private async performRequest(apiKey: string, path: string, init: ServiceRequest): Promise<ServiceReply> {
    const revision = this.revision
    const controller = new AbortController()
    if (init.method !== 'POST') this.activeReads.add(controller)
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)
    try {
      const headers: Record<string, string> = {
        authorization: `Bearer ${apiKey}`,
        accept: 'application/json',
      }
      if (init.body !== undefined) headers['content-type'] = 'application/json'
      if (init.idempotencyKey) headers['idempotency-key'] = init.idempotencyKey
      const response = await fetchRelayResponse(this.fetchImpl, `${DESKTOP_API_BASE}${path}`, {
        method: init.method ?? 'GET',
        redirect: 'error',
        cache: 'no-store',
        headers,
        ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
        signal: controller.signal,
      })
      if (!response.ok || controller.signal.aborted || revision !== this.revision) {
        discardRelayBody(response)
        return { state: !controller.signal.aborted && revision === this.revision && [404, 405, 501].includes(response.status)
          ? 'unavailable' : 'unconfirmed' }
      }
      const data = await readRelayJson(response, MAX_RESPONSE_BYTES, controller.signal)
      return controller.signal.aborted || revision !== this.revision || !isRecord(data) || failedReply(data)
        ? { state: 'unconfirmed' } : { state: 'available', data }
    } catch {
      return { state: 'unconfirmed' }
    } finally {
      clearTimeout(timer)
      this.activeReads.delete(controller)
    }
  }

  async fetchOverview(apiKey: string): Promise<RelayDesktopOverviewResponse> {
    const now = Date.now()
    const revision = this.selectCredential(apiKey)
    if (this.lastOverview && fresh(this.lastOverview.at, now)) {
      return this.lastOverview.value
    }

    const cap = await this.request(apiKey, '/capabilities')
    if (revision !== this.revision) return { ok: true, state: 'unconfirmed' }
    if (cap.state === 'unavailable') {
      return { ok: true, state: 'unavailable' }
    }
    const unconfirmed = (): RelayDesktopOverviewResponse => this.lastOverview
      ? { ...this.lastOverview.value, stale: true } : { ok: true, state: 'unconfirmed' }
    if (cap.state !== 'available' || !Array.isArray(cap.data.capabilities)) return unconfirmed()

    const capabilities = cap.data.capabilities.filter((item): item is string => typeof item === 'string' && item.length <= 64)
    const asOf = safeString(cap.data.asOf, 64)

    const [balRes, statusRes] = await Promise.all([
      capabilities.length === 0 || capabilities.includes('balance:read')
        ? this.request(apiKey, '/balance')
        : Promise.resolve({ state: 'unavailable' as const }),
      capabilities.length === 0 || capabilities.includes('service-status:read')
        ? this.request(apiKey, '/service-status')
        : Promise.resolve({ state: 'unavailable' as const }),
    ])

    if (revision !== this.revision) return { ok: true, state: 'unconfirmed' }
    const parsedBal = balRes.state === 'available' ? parseBalances(balRes.data) : undefined
    const parsedStatus = statusRes.state === 'available' ? parseRoutes(statusRes.data) : undefined
    if (!parsedBal && !parsedStatus && (balRes.state !== 'unavailable' || statusRes.state !== 'unavailable')) return unconfirmed()
    const result: RelayDesktopOverviewResponse = {
      ok: true,
      state: 'available',
      asOf: parsedBal?.asOf ?? parsedStatus?.asOf ?? asOf,
      stale: false,
      capabilities,
      ...(parsedBal?.accountRef ? { accountRef: parsedBal.accountRef } : {}),
      ...(parsedBal ? { balances: parsedBal.balances } : {}),
      ...(parsedStatus ? { routes: parsedStatus.routes } : {}),
    }
    this.lastOverview = { at: now, value: result }
    return result
  }

  async fetchPrices(apiKey: string): Promise<{ ok: true; state: RelayCapabilityAvailability; asOf?: string; stale?: boolean; prices: RelayDesktopPriceEntry[] }> {
    const now = Date.now()
    const revision = this.selectCredential(apiKey)
    if (this.lastPrices && fresh(this.lastPrices.at, now)) {
      return { ok: true, state: 'available', asOf: this.lastPrices.asOf, stale: false, prices: this.lastPrices.prices }
    }
    const res = await this.request(apiKey, '/prices')
    if (revision !== this.revision) return { ok: true, state: 'unconfirmed', prices: [] }
    if (res.state === 'unavailable') return { ok: true, state: 'unavailable', prices: [] }
    if (res.state !== 'available' || !Array.isArray(res.data.prices)) {
      if (this.lastPrices) return { ok: true, state: 'available', asOf: this.lastPrices.asOf, stale: true, prices: this.lastPrices.prices }
      return { ok: true, state: 'unconfirmed', prices: [] }
    }
    const parsed = parsePrices(res.data)
    this.lastPrices = { at: now, ...parsed }
    return { ok: true, state: 'available', asOf: parsed.asOf, prices: parsed.prices, stale: false }
  }

  async fetchUsage(apiKey: string, cursor?: string): Promise<{ ok: true; state: RelayCapabilityAvailability; nextCursor?: string; entries: RelayDesktopUsageEntry[] }> {
    const revision = this.selectCredential(apiKey)
    const query = cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''
    const res = await this.request(apiKey, `/usage${query}`)
    if (revision !== this.revision) return { ok: true, state: 'unconfirmed', entries: [] }
    if (res.state !== 'available') return { ok: true, state: res.state, entries: [] }
    if (!Array.isArray(res.data.entries)) return { ok: true, state: 'unconfirmed', entries: [] }
    const parsed = parseUsage(res.data)
    return { ok: true, state: 'available', ...parsed }
  }

  async reserveGrowthBudget(
    apiKey: string,
    input: { idempotencyKey: string; provider: string; model: string; maxRequests: number; maxCostMinor?: string; currency?: string },
  ): Promise<{ ok: true; state: RelayCapabilityAvailability; reservation?: RelayDesktopGrowthReservation }> {
    const revision = this.selectCredential(apiKey)
    const res = await this.request(apiKey, '/growth/reservations', {
      method: 'POST',
      idempotencyKey: input.idempotencyKey,
      body: {
        provider: input.provider,
        model: input.model,
        maxRequests: input.maxRequests,
        ...(input.maxCostMinor ? { maxCostMinor: input.maxCostMinor } : {}),
        ...(input.currency ? { currency: input.currency } : {}),
      },
    })
    if (revision !== this.revision) return { ok: true, state: 'unconfirmed' }
    if (res.state !== 'available') return { ok: true, state: res.state }
    const reservationRef = safeString(res.data.reservationRef, 128)
    if (!reservationRef || res.data.cancelled === true || res.data.canceled === true
      || isCancelled(res.data.status) || isCancelled(res.data.state)) {
      return { ok: true, state: 'unconfirmed' }
    }
    return {
      ok: true,
      state: 'available',
      reservation: {
        reservationRef,
        priceVersion: safeString(res.data.priceVersion, 64),
        maxRequests: typeof res.data.maxRequests === 'number' ? res.data.maxRequests : undefined,
        maxCostMinor: safeMinorUnits(res.data.maxCostMinor),
        currency: safeString(res.data.currency, 12)?.toUpperCase(),
        expiresAt: safeString(res.data.expiresAt, 64),
        status: safeString(res.data.status, 32),
      },
    }
  }

  async cancelGrowthReservation(
    apiKey: string,
    reservationRef: string,
    idempotencyKey: string,
  ): Promise<{ ok: true; state: RelayCapabilityAvailability; cancelled?: boolean }> {
    const safeRef = safeString(reservationRef, 128)
    if (!safeRef) return { ok: true, state: 'unconfirmed', cancelled: false }
    const revision = this.selectCredential(apiKey)
    const res = await this.request(apiKey, `/growth/reservations/${encodeURIComponent(safeRef)}/cancel`, {
      method: 'POST',
      idempotencyKey,
      body: {},
    })
    if (revision !== this.revision) return { ok: true, state: 'unconfirmed', cancelled: false }
    if (res.state !== 'available') return { ok: true, state: res.state, cancelled: false }
    if (!confirmsCancellation(res.data, safeRef)) return { ok: true, state: 'unconfirmed', cancelled: false }
    return { ok: true, state: 'available', cancelled: true }
  }
}
