/**
 * Host-only bai Evolution v1 desktop service client.
 * Secrets stay exclusively inside the Host and are never returned or logged.
 * Missing or unsupported v1 endpoints (404/405/501) downgrade cleanly to
 * `unavailable` without disrupting standard `/v1/models` operation.
 */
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

async function readBoundedJson(response: Response): Promise<unknown> {
  const text = await response.text()
  if (Buffer.byteLength(text, 'utf8') > MAX_RESPONSE_BYTES) return undefined
  try { return JSON.parse(text) } catch { return undefined }
}

function parseBalances(payload: unknown): { accountRef?: string; asOf?: string; balances: RelayDesktopBalanceEntry[] } | undefined {
  if (!isRecord(payload)) return undefined
  const rawList = Array.isArray(payload.balances) ? payload.balances : Array.isArray(payload.currencies) ? payload.currencies : []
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
  if (!isRecord(payload)) return undefined
  const rawRoutes = Array.isArray(payload.routes) ? payload.routes : []
  const routes: RelayDesktopServiceRoute[] = []
  for (const item of rawRoutes) {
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
  private lastOverview: { at: number; value: RelayDesktopOverviewResponse } | undefined
  private lastPrices: ({ at: number } & ReturnType<typeof parsePrices>) | undefined

  constructor(private readonly fetchImpl: typeof fetch = globalThis.fetch) {}

  get cacheRevision(): number { return this.revision }

  clearCache(): void {
    this.revision++
    this.lastOverview = undefined
    this.lastPrices = undefined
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

  private async request(
    apiKey: string,
    path: string,
    init: { method?: 'GET' | 'POST'; body?: Record<string, unknown>; idempotencyKey?: string } = {},
  ): Promise<{ state: RelayCapabilityAvailability; data?: unknown }> {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)
    try {
      const headers: Record<string, string> = {
        authorization: `Bearer ${apiKey}`,
        accept: 'application/json',
      }
      if (init.body !== undefined) headers['content-type'] = 'application/json'
      if (init.idempotencyKey) headers['idempotency-key'] = init.idempotencyKey
      const response = await this.fetchImpl(`${DESKTOP_API_BASE}${path}`, {
        method: init.method ?? 'GET',
        headers,
        ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
        signal: controller.signal,
      })
      if (response.status === 404 || response.status === 405 || response.status === 501) {
        return { state: 'unavailable' }
      }
      if (!response.ok) {
        return { state: 'unconfirmed' }
      }
      const data = await readBoundedJson(response)
      return data === undefined ? { state: 'unconfirmed' } : { state: 'available', data }
    } catch {
      return { state: 'unconfirmed' }
    } finally {
      clearTimeout(timer)
    }
  }

  async fetchOverview(apiKey: string): Promise<RelayDesktopOverviewResponse> {
    const now = Date.now()
    const revision = this.revision
    if (this.lastOverview && fresh(this.lastOverview.at, now)) {
      return this.lastOverview.value
    }

    const cap = await this.request(apiKey, '/capabilities')
    if (revision !== this.revision) return { ok: true, state: 'unconfirmed' }
    if (cap.state === 'unavailable') {
      return { ok: true, state: 'unavailable' }
    }
    if (cap.state !== 'available' || !isRecord(cap.data)) {
      if (this.lastOverview) {
        return { ...this.lastOverview.value, stale: true }
      }
      return { ok: true, state: 'unconfirmed' }
    }

    const capabilities = Array.isArray(cap.data.capabilities)
      ? cap.data.capabilities.filter((item): item is string => typeof item === 'string' && item.length <= 64)
      : []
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
    const revision = this.revision
    if (this.lastPrices && fresh(this.lastPrices.at, now)) {
      return { ok: true, state: 'available', asOf: this.lastPrices.asOf, stale: false, prices: this.lastPrices.prices }
    }
    const res = await this.request(apiKey, '/prices')
    if (revision !== this.revision) return { ok: true, state: 'unconfirmed', prices: [] }
    if (res.state === 'unavailable') return { ok: true, state: 'unavailable', prices: [] }
    if (res.state !== 'available') {
      if (this.lastPrices) return { ok: true, state: 'available', asOf: this.lastPrices.asOf, stale: true, prices: this.lastPrices.prices }
      return { ok: true, state: 'unconfirmed', prices: [] }
    }
    const parsed = parsePrices(res.data)
    this.lastPrices = { at: now, ...parsed }
    return { ok: true, state: 'available', asOf: parsed.asOf, prices: parsed.prices, stale: false }
  }

  async fetchUsage(apiKey: string, cursor?: string): Promise<{ ok: true; state: RelayCapabilityAvailability; nextCursor?: string; entries: RelayDesktopUsageEntry[] }> {
    const query = cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''
    const res = await this.request(apiKey, `/usage${query}`)
    if (res.state !== 'available') return { ok: true, state: res.state, entries: [] }
    const parsed = parseUsage(res.data)
    return { ok: true, state: 'available', ...parsed }
  }

  async reserveGrowthBudget(
    apiKey: string,
    input: { idempotencyKey: string; provider: string; model: string; maxRequests: number; maxCostMinor?: string; currency?: string },
  ): Promise<{ ok: true; state: RelayCapabilityAvailability; reservation?: RelayDesktopGrowthReservation }> {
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
    if (res.state !== 'available' || !isRecord(res.data)) return { ok: true, state: res.state }
    const reservationRef = safeString(res.data.reservationRef, 128)
    if (!reservationRef) return { ok: true, state: 'unconfirmed' }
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
    const res = await this.request(apiKey, `/growth/reservations/${encodeURIComponent(safeRef)}/cancel`, {
      method: 'POST',
      idempotencyKey,
      body: {},
    })
    if (res.state !== 'available') return { ok: true, state: res.state, cancelled: false }
    return { ok: true, state: 'available', cancelled: true }
  }
}
