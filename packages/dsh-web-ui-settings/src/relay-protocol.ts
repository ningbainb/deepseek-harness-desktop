/**
 * Value-free protocol shared by the local relay onboarding route and its
 * browser card. API keys never appear in this protocol's response types.
 */

import type { RelayTrace } from './core/relay-delivery.ts'

/** Stable internal route id; keep it for migration of existing local profiles. */
export const RELAY_PROVIDER_ID = 'project-relay'

/** User-facing provider name shown by the official Models page and selector. */
export const RELAY_PROVIDER_DISPLAY_NAME = '聚合模型中转（bai）'

export interface RelayFeaturedModel {
  id: string
  name: string
  tagZh: string
  tagEn: string
}

export const RELAY_FEATURED_MODELS: readonly RelayFeaturedModel[] = [
  { id: 'claude-sonnet', name: 'Claude Sonnet', tagZh: '强代码', tagEn: 'Coding' },
  { id: 'claude-opus', name: 'Claude Opus', tagZh: '深度推理', tagEn: 'Reasoning' },
  { id: 'gpt', name: 'GPT', tagZh: '全能旗舰', tagEn: 'Flagship' },
  { id: 'gemini', name: 'Gemini', tagZh: '超长上下文', tagEn: 'Long Context' },
  { id: 'deepseek', name: 'DeepSeek', tagZh: '高性价比', tagEn: 'Best Value' },
  { id: 'deepseek-flash', name: 'DeepSeek Flash', tagZh: '快速响应', tagEn: 'Fast' },
]

export const RELAY_PENDING_MODEL_ID = '__bai_login_required__'
export const RELAY_PREFERRED_MODEL_ID = 'deepseek-flash'

/** Use only the account's advertised identifiers. A display name or a
 * similarly named third-party model is not a route to the same model. */
export function relayFlashModel(models: readonly RelayModelView[]): RelayModelView | undefined {
  return models.find(model => model.id === RELAY_PREFERRED_MODEL_ID)
    ?? models.find(model => model.id === 'deepseek-v4.1-flash')
}

export function preferredRelayModel(models: readonly RelayModelView[]): RelayModelView | undefined {
  return relayFlashModel(models) ?? models[0]
}

export function isPendingBaiModel(route?: { provider?: unknown; model?: unknown } | null): boolean {
  return route?.provider === RELAY_PROVIDER_ID && route.model === RELAY_PENDING_MODEL_ID
}

/** The credential-reference name consumed by llm-pi-ai. */
export const RELAY_CREDENTIAL_REF = 'PROJECT_RELAY_API_KEY'

/** The fixed OpenAI-compatible endpoint owned by the project. */
export const RELAY_BASE_URL = 'https://api.1521003.xyz/v1'

/** Local loopback API prefix; every operation is POST and guarded. */
export const RELAY_API_PREFIX = '/api/dsh-relay'
export const RELAY_STATUS_PATH = RELAY_API_PREFIX + '/status'
export const RELAY_DIAGNOSTICS_PATH = RELAY_API_PREFIX + '/diagnostics'
export const RELAY_CONFIGURE_PATH = RELAY_API_PREFIX + '/configure'
export const RELAY_REFRESH_PATH = RELAY_API_PREFIX + '/refresh'
export const RELAY_REMOVE_PATH = RELAY_API_PREFIX + '/remove'
export const RELAY_REFRESH_INTERVAL_MS = 5 * 60_000
export const RELAY_CONNECT_PATH = RELAY_API_PREFIX + '/connect'
export const RELAY_CONNECT_STATUS_PATH = RELAY_API_PREFIX + '/connect/status'
export const RELAY_CONNECT_CANCEL_PATH = RELAY_API_PREFIX + '/connect/cancel'
export const RELAY_DESKTOP_OVERVIEW_PATH = RELAY_API_PREFIX + '/desktop/overview'
export const RELAY_DESKTOP_PRICES_PATH = RELAY_API_PREFIX + '/desktop/prices'
export const RELAY_DESKTOP_USAGE_PATH = RELAY_API_PREFIX + '/desktop/usage'
export const RELAY_DESKTOP_GROWTH_RESERVE_PATH = RELAY_API_PREFIX + '/desktop/growth/reserve'
export const RELAY_DESKTOP_GROWTH_CANCEL_PATH = RELAY_API_PREFIX + '/desktop/growth/cancel'

export type RelayCapabilityAvailability = 'available' | 'unavailable' | 'unconfirmed'

export interface RelayDesktopBalanceEntry {
  currency: string
  decimals: number
  availableMinor: string
  reservedMinor: string
  formattedAvailable: string
  formattedReserved?: string
}

export interface RelayDesktopPriceEntry {
  provider: string
  model: string
  version: string
  effectiveAt?: string
  currency: string
  inputPerMillion?: number
  cacheReadPerMillion?: number
  cacheWritePerMillion?: number
  outputPerMillion?: number
  reasoningPerMillion?: number
}

export interface RelayDesktopServiceRoute {
  provider: string
  model: string
  status: 'available' | 'degraded' | 'unavailable'
  asOf?: string
  retryAfterSeconds?: number
}

export interface RelayDesktopUsageEntry {
  entryRef: string
  at: string
  status: string
  currency: string
  amountMinor: string
  decimals: number
  requestRef?: string
  priceVersion?: string
}

export interface RelayDesktopGrowthReservation {
  reservationRef: string
  priceVersion?: string
  maxRequests?: number
  maxCostMinor?: string
  currency?: string
  expiresAt?: string
  acceptedCount?: number
  settledMinor?: string
  pendingMinor?: string
  remainingMinor?: string
  status?: string
}

export interface RelayDesktopOverviewResponse {
  ok: true
  state: RelayCapabilityAvailability
  asOf?: string
  stale?: boolean
  capabilities?: readonly string[]
  accountRef?: string
  balances?: readonly RelayDesktopBalanceEntry[]
  routes?: readonly RelayDesktopServiceRoute[]
}

export interface RelayConnection {
  phase: 'idle' | 'starting' | 'pending' | 'connecting' | 'connected' | 'failed' | 'expired' | 'cancelled'
  url?: string
  expiresAt?: number
  /** Correlates a completed handoff with its originating desktop window. */
  returnReceipt?: string
  /** Closed-set, secret-free failure code populated only when `phase === 'failed'`. */
  errorCode?: string
}
export type RelayConnectResponse = { ok: true; connection: RelayConnection }
export type RelayDiagnosticsResponse = { ok: true; traces: readonly RelayTrace[] }

/** User-facing relay destinations. No key is placed in any URL. */
export const RELAY_HOME_URL = 'https://api.1521003.xyz/'
export const RELAY_SIGN_UP_URL = 'https://api.1521003.xyz/sign-up'
export const RELAY_KEYS_URL = 'https://api.1521003.xyz/keys'
export const RELAY_WALLET_URL = 'https://api.1521003.xyz/wallet'

/** Bounded fallback values for hand-declared models. */
export const RELAY_DEFAULT_CONTEXT_WINDOW = 262_144
export const RELAY_DEFAULT_MAX_TOKENS = 32_768
export const RELAY_MAX_MODELS = 256

export interface RelayModelView {
  id: string
  name: string
}

export interface RelayStatusResponse {
  ok: true
  configured: boolean
  profileConfigured: boolean
  credentialConfigured: boolean
  writable: boolean
  modelCount: number
  models: RelayModelView[]
  firstRun?: boolean
  sync?: { phase: 'idle' | 'refreshing' | 'ready' | 'failed'; updatedAt?: number; error?: string }
}

export function isRelayConnecting(phase: RelayConnection['phase']): boolean {
  return phase === 'starting' || phase === 'pending' || phase === 'connecting'
}

/** A cached catalog does not confirm sufficient credit for generation. */
export function relayAuthenticated(status?: RelayStatusResponse | null): status is RelayStatusResponse & { configured: true } {
  return status?.configured === true && status.sync?.error !== 'relay-auth'
}

export interface RelayConfigureResponse {
  ok: true
  modelCount: number
  models: RelayModelView[]
}

export interface RelayErrorResponse {
  ok: false
  code: string
}

export type RelayResponse =
  | RelayStatusResponse
  | RelayConfigureResponse
  | RelayErrorResponse
  | RelayConnectResponse
  | RelayDiagnosticsResponse
  | RelayDesktopOverviewResponse

function safeModelId(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const id = value.trim()
  if (id === '' || id.length > 256 || /[\u0000-\u001f\u007f]/u.test(id)) return undefined
  return id
}

/**
 * Read the standard OpenAI `/models` response without trusting optional
 * provider-specific fields. The model id is the only value sent back into the
 * official provider profile; all capacity defaults stay project-owned.
 */
export function normalizeRelayModels(payload: unknown): RelayModelView[] {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) return []
  const data = (payload as { data?: unknown }).data
  if (!Array.isArray(data)) return []

  const seen = new Set<string>()
  const models: RelayModelView[] = []
  for (const entry of data) {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) continue
    const record = entry as { id?: unknown; name?: unknown }
    const id = safeModelId(record.id)
    if (id === undefined || seen.has(id)) continue
    seen.add(id)
    models.push({
      id,
      name: safeModelId(record.name) ?? id,
    })
    if (models.length >= RELAY_MAX_MODELS) break
  }
  return models
}

export function relayProfileModels(
  models: readonly RelayModelView[],
  previous: readonly Record<string, unknown>[] = [],
): Record<string, unknown>[] {
  return models.map(({ id, name }) => {
    const saved = previous.find(model => model.id === id)
    const entry: Record<string, unknown> = { ...saved, id, name }
    // Anthropic documents text and image input for this exact Sonnet release.
    if (id === 'claude-sonnet-5-5' && entry.input === undefined) entry.input = ['text', 'image']
    return entry
  })
}

/**
 * Build the only profile shape this onboarding route writes. It deliberately
 * names the credential reference rather than embedding the user's secret.
 */
export function relayProviderProfile(models: readonly RelayModelView[]): Record<string, unknown> {
  return {
    displayName: RELAY_PROVIDER_DISPLAY_NAME,
    apiKeyEnv: RELAY_CREDENTIAL_REF,
    api: 'openai-completions',
    baseURL: RELAY_BASE_URL,
    models: relayProfileModels(models),
    defaultContextWindow: RELAY_DEFAULT_CONTEXT_WINDOW,
    defaultMaxTokens: RELAY_DEFAULT_MAX_TOKENS,
    defaultInput: ['text'],
    toolsCapability: 'auto',
  }
}
