/**
 * Local-only relay onboarding routes.
 *
 * The browser submits a key to this loopback route only after the user has
 * explicitly pasted it. The Host validates the key against the fixed relay's
 * `/models` endpoint, stores it through the official credential seam, and
 * updates only `llm-pi-ai.providers.project-relay` through path mutation.
 * Diagnostics expose only bounded, redacted request metadata.
 */

import { randomUUID } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { setTimeout as delay } from 'node:timers/promises'
import { writeJson } from './host/private-json-response.ts'
import { relayRejection, relayTraceView, type RelayFailure, type RelayHistory, type RelayTrace } from './core/relay-delivery.ts'
import { discardRelayBody, fetchRelayResponse, readRelayJson, RelayBodyLimitError } from './core/relay-response.ts'
import type { CredentialProvider } from '@deepseek-ai/dsh-credentials'
import { credentialKeyScope, credentialRef } from '@deepseek-ai/dsh-credentials'
import type { RedactedSecret, SettingsPathOp } from '@deepseek-ai/dsh-settings'
import type { WebRoute } from '@deepseek-ai/dsh-host-webserver'
import { createBridgeRouteGuard, type BridgeAccess } from './bridge.ts'
import { RelayConnectionController } from './relay-connect.ts'
import { RELAY_DESKTOP_CACHE_TTL_MS, RelayDesktopV1Client } from './relay-desktop-client.ts'
import {
  RELAY_API_PREFIX,
  RELAY_BASE_URL,
  RELAY_CONFIGURE_PATH,
  isRelayConnecting, RELAY_CONNECT_PATH, RELAY_CONNECT_STATUS_PATH, RELAY_CONNECT_CANCEL_PATH,
  RELAY_CREDENTIAL_REF,
  RELAY_DIAGNOSTICS_PATH,
  RELAY_DESKTOP_GROWTH_CANCEL_PATH,
  RELAY_DESKTOP_GROWTH_RESERVE_PATH,
  RELAY_DESKTOP_OVERVIEW_PATH,
  RELAY_DESKTOP_PRICES_PATH,
  RELAY_DESKTOP_USAGE_PATH,
  RELAY_PROVIDER_ID,
  RELAY_PENDING_MODEL_ID,
  RELAY_PREFERRED_MODEL_ID,
  RELAY_REMOVE_PATH,
  RELAY_REFRESH_PATH,
  RELAY_REFRESH_INTERVAL_MS,
  RELAY_STATUS_PATH,
  type RelayConfigureResponse,
  type RelayModelView,
  type RelayStatusResponse,
  normalizeRelayModels,
  preferredRelayModel,
  relayFlashModel,
  relayProfileModels,
  relayProviderProfile,
} from './relay-protocol.ts'

const LLM_SETTINGS_NAMESPACE = 'llm-pi-ai'
const MAX_REQUEST_BODY_BYTES = 64 * 1024
const MAX_RELAY_RESPONSE_BYTES = 1 * 1024 * 1024
const MAX_API_KEY_CHARS = 4_096
const RELAY_REQUEST_TIMEOUT_MS = 15_000
const RELAY_MODELS_URL = RELAY_BASE_URL.replace(/\/+$/u, '') + '/models'
const RELAY_CREDENTIAL = credentialRef(RELAY_CREDENTIAL_REF)

type SettingsFace = {
  writable?: boolean
  describe(options?: { redactSecrets?: boolean }): Array<{ ns: string; value: unknown; base?: unknown; user?: unknown; secrets?: RedactedSecret[] }>
  mutate(ns: typeof LLM_SETTINGS_NAMESPACE, ops: readonly SettingsPathOp[]): Promise<void>
}
type CredentialsFace = Pick<CredentialProvider, 'describe' | 'set' | 'unset' | 'resolve'>
  & Partial<Pick<CredentialProvider, 'listRecords'>>

export interface RelayDefaultModel {
  currentSelection(): { provider?: string; model?: string }
  saveSelection(selection: { provider: string; model: string }): Promise<void>
}

export interface RelayRouteDeps {
  settings: SettingsFace
  credentials: CredentialsFace
  readonly diagnostics?: RelayHistory
  fetchImpl?: typeof fetch
  defaultModel?: RelayDefaultModel
  officialAccount?: { getState(): Promise<{ status: 'signed-out' | 'credential-stored' }> }
  privacyPolicy?: { network?: { strictOfflineMode?: boolean; allowedHosts?: readonly string[] } }
  onConnectError?: (info: { code: string; causeName?: string; causeCode?: string }) => void
}

class RelayRouteError extends Error {
  constructor(readonly code: string, readonly causeError?: unknown) {
    super(code)
    this.name = 'RelayRouteError'
  }
}

function normalizePrivacyHost(host: string): string {
  return host.toLowerCase()
    .replace(/^(\[[a-f\d:.]+\]|[a-z\d_.-]+):\d+$/u, '$1')
    .replace(/\.$/u, '')
}

function matchesPrivacyHost(host: string, patterns: readonly string[] | undefined): boolean {
  const normalized = normalizePrivacyHost(host)
  return patterns?.some(pattern => {
    const rule = normalizePrivacyHost(pattern)
    return rule.startsWith('*.')
      ? normalized === rule.slice(2) || normalized.endsWith(rule.slice(1))
      : normalized === rule
  }) ?? false
}

function isRelayBlockedByStrictOffline(deps: RelayRouteDeps): boolean {
  const network = deps.privacyPolicy?.network
  if (network?.strictOfflineMode !== true) return false
  if (managedProfile(profileFromSettings(deps.settings))) return false
  return !matchesPrivacyHost(new URL(RELAY_MODELS_URL).hostname, network.allowedHosts)
}

function safeCauseMeta(error: unknown): { causeName?: string; causeCode?: string } {
  const raw = error instanceof RelayRouteError ? error.causeError : error
  const candidate = raw && typeof raw === 'object' ? raw as { name?: unknown; code?: unknown; cause?: unknown } : undefined
  const nested = candidate?.cause && typeof candidate.cause === 'object'
    ? candidate.cause as { name?: unknown; code?: unknown }
    : undefined
  const rawName = typeof nested?.name === 'string' ? nested.name : typeof candidate?.name === 'string' ? candidate.name : undefined
  const rawCode = typeof nested?.code === 'string' ? nested.code : typeof candidate?.code === 'string' ? candidate.code : undefined
  const causeName = rawName && /^[A-Za-z][A-Za-z0-9]{0,63}$/u.test(rawName) ? rawName : undefined
  const causeCode = rawCode && /^[A-Za-z][A-Za-z0-9_-]{0,63}$/u.test(rawCode) ? rawCode : undefined
  return {
    ...(causeName ? { causeName } : {}),
    ...(causeCode ? { causeCode } : {}),
  }
}

interface RecordLike {
  [key: string]: unknown
}

function isRecord(value: unknown): value is RecordLike {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

async function readJson(request: IncomingMessage): Promise<RecordLike | undefined> {
  const chunks: Buffer[] = []
  let size = 0
  try {
    for await (const chunk of request) {
      const part = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array)
      size += part.length
      if (size > MAX_REQUEST_BODY_BYTES) return undefined
      chunks.push(part)
    }
    const value: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    return isRecord(value) ? value : undefined
  } catch {
    return undefined
  }
}

function serviceText(value: unknown): value is string {
  // Reject control characters and unpaired surrogates before encoding URLs.
  return typeof value === 'string' && value.trim() !== '' && !/[\u0000-\u001f\u007f\ud800-\udfff]/u.test(value)
}

function validServiceRequest(path: string, body: RecordLike): boolean {
  if (path === RELAY_DESKTOP_USAGE_PATH) {
    return body.cursor === undefined || body.cursor === '' || (serviceText(body.cursor) && body.cursor.length <= 256)
  }
  if (body.idempotencyKey !== undefined && !serviceText(body.idempotencyKey)) return false
  if (path === RELAY_DESKTOP_GROWTH_CANCEL_PATH) {
    const ref = body.reservationRef
    return serviceText(ref) && ref.trim().length <= 128 && !['.', '..'].includes(ref.trim())
  }
  // Preserve defaults for omitted fields only. An invalid explicit budget
  // must never silently become a reservation for a different amount.
  return (body.maxRequests === undefined || (typeof body.maxRequests === 'number' && Number.isSafeInteger(body.maxRequests) && body.maxRequests > 0))
    && (body.maxCostMinor === undefined || (typeof body.maxCostMinor === 'string' && /^\d{1,24}$/u.test(body.maxCostMinor)))
    && [body.provider, body.model, body.currency].every(field => field === undefined || serviceText(field))
}

function normalizedApiKey(value: unknown): string {
  if (typeof value !== 'string') throw new RelayRouteError('invalid-key')
  const key = value.trim()
  if (key === '' || key.length > MAX_API_KEY_CHARS || /[\u0000-\u001f\u007f]/u.test(key)) {
    throw new RelayRouteError('invalid-key')
  }
  return key
}

function profileFromSettings(settings: SettingsFace): RecordLike | undefined {
  try {
    const value = settings.describe({ redactSecrets: true }).find(entry => entry.ns === LLM_SETTINGS_NAMESPACE)?.value
    if (!isRecord(value) || !isRecord(value.providers)) return undefined
    const profile = value.providers[RELAY_PROVIDER_ID]
    return isRecord(profile) ? profile : undefined
  } catch {
    return undefined
  }
}

function modelViewsFromProfile(profile: RecordLike | undefined): RelayModelView[] {
  return normalizeRelayModels({ data: profile?.models })
}

function managedProfile(profile: RecordLike | undefined, models = modelViewsFromProfile(profile)): boolean {
  return profile?.apiKeyEnv === RELAY_CREDENTIAL_REF
    && profile.api === 'openai-completions'
    && profile.baseURL === RELAY_BASE_URL
    && models.length > 0
}

async function statusOf(deps: RelayRouteDeps): Promise<RelayStatusResponse> {
  const profile = profileFromSettings(deps.settings)
  let credential: { configured: boolean; writable: boolean }
  try {
    const info = await deps.credentials.describe(RELAY_CREDENTIAL)
    credential = { configured: info.configured, writable: info.writable }
  } catch {
    credential = { configured: false, writable: false }
  }
  const models = modelViewsFromProfile(profile)
  const profileConfigured = managedProfile(profile, models)
  return {
    ok: true,
    configured: profileConfigured && credential.configured,
    profileConfigured,
    credentialConfigured: credential.configured,
    writable: deps.settings.writable !== false && credential.writable,
    modelCount: models.length,
    models,
  }
}

const TRANSIENT_TRANSPORT_ERRORS = new Set([
  'ECONNRESET', 'EAI_AGAIN', 'ETIMEDOUT', 'UND_ERR_SOCKET', 'UND_ERR_CONNECT_TIMEOUT',
])

/** Read just enough of a gateway error to distinguish an unfunded
 * account from an invalid key. Never wait out a stalled error response. */
async function catalogFailure(response: Response, signal: AbortSignal): Promise<string> {
  const { status } = response
  const failure: RelayFailure = { status }
  const readable = /^(?:application\/(?:[\w.-]+\+)?json|text\/plain)\b/iu.test(response.headers.get('content-type') ?? '')
  if (!signal.aborted && status !== 401 && readable) {
    try {
      const body = await readRelayJson(response, 16_384, AbortSignal.any([signal, AbortSignal.timeout(500)]))
      const detail = isRecord(body) && isRecord(body.error) ? body.error : body
      if (isRecord(detail)) {
        if (typeof detail.code === 'string') failure.code = detail.code
        if (typeof detail.message === 'string') failure.message = detail.message
      }
    } catch { /* Keep the original HTTP status for an unreadable error. */ }
  } else discardRelayBody(response)
  signal.throwIfAborted()
  const reason = relayRejection(failure)
  if (reason) return 'relay-' + reason
  if (status === 403) return 'relay-auth'
  if (status === 429) return 'relay-rate-limit'
  return status >= 500 ? 'relay-server' : 'relay-http'
}

async function relayModels(
  apiKey: string,
  deps: RelayRouteDeps,
  credentialSignal: AbortSignal,
): Promise<RelayModelView[]> {
  const timeout = new AbortController()
  const timer = setTimeout(() => timeout.abort(), RELAY_REQUEST_TIMEOUT_MS)
  const signal = AbortSignal.any([credentialSignal, timeout.signal])
  const fetchImpl = deps.fetchImpl ?? fetch
  try {
    // Only this idempotent GET can be repeated, once, within the same deadline.
    // A server-specified backoff is left to the next refresh.
    for (let attempt = 0; ; attempt++) {
      if (attempt) await delay(300, undefined, { signal })
      signal.throwIfAborted()
      if (isRelayBlockedByStrictOffline(deps)) throw new RelayRouteError('offline-mode')
      try {
        const response = await fetchRelayResponse(fetchImpl, RELAY_MODELS_URL, {
          method: 'GET',
          headers: { authorization: 'Bearer ' + apiKey, accept: 'application/json' },
          redirect: 'error',
          signal,
        })
        if (signal.aborted || !response.ok) {
          const code = await catalogFailure(response, signal)
          if (code === 'relay-server' && !attempt && [502, 503, 504].includes(response.status) && !response.headers.has('retry-after')) continue
          throw new RelayRouteError(code)
        }
        if (response.status === 204 && deps.privacyPolicy?.network?.strictOfflineMode) throw new RelayRouteError('offline-mode')
        const payload = await readRelayJson(response, MAX_RELAY_RESPONSE_BYTES, signal)
        signal.throwIfAborted()
        const models = normalizeRelayModels(payload)
        if (models.length === 0) throw new RelayRouteError('no-models')
        return models
      } catch (error) {
        if (error instanceof RelayRouteError) throw error
        if (error instanceof RelayBodyLimitError) throw new RelayRouteError('relay-response-too-large')
        if (error instanceof SyntaxError) throw new RelayRouteError('relay-malformed-response')
        if (attempt || signal.aborted || !TRANSIENT_TRANSPORT_ERRORS.has(safeCauseMeta(error).causeCode ?? '')) throw error
      }
    }
  } catch (error) {
    if (credentialSignal.aborted) throw new RelayRouteError('configuration-changed')
    if (error instanceof RelayRouteError) throw error
    throw new RelayRouteError('relay-unreachable', error)
  } finally {
    clearTimeout(timer)
  }
}

async function isFirstRun(deps: RelayRouteDeps): Promise<boolean> {
  try {
    const entries = deps.settings.describe({ redactSecrets: true })
    const savedDefault = entries.find(entry => entry.ns === 'agent-default-model')?.user
    const pendingDefault = (selection: { provider?: unknown; model?: unknown } | undefined) => selection?.provider === RELAY_PROVIDER_ID && selection.model === RELAY_PENDING_MODEL_ID
    if (isRecord(savedDefault) && (savedDefault.provider || savedDefault.model) && !pendingDefault(savedDefault)) return false
    const selection = deps.defaultModel?.currentSelection()
    const untouchedOfficialDefault = selection?.provider === 'deepseek-official' && selection.model === 'deepseek-flash'
    if (!untouchedOfficialDefault && !pendingDefault(selection) && (selection?.provider?.trim() || selection?.model?.trim())) return false
    if (untouchedOfficialDefault && !deps.officialAccount) return false
    if (deps.officialAccount && (await deps.officialAccount.getState()).status !== 'signed-out') return false
    if ((await deps.credentials.listRecords?.())?.some(entry => credentialKeyScope(entry.key) === LLM_SETTINGS_NAMESPACE)) return false
    for (const entry of entries) {
      if (!isRecord(entry.value)) continue
      if (entry.ns === LLM_SETTINGS_NAMESPACE && isRecord(entry.value.providers)) {
        const layers = entry.base !== undefined || entry.user !== undefined
          ? [entry.base, entry.user] : [entry.value]
        for (const layer of layers) {
          if (!isRecord(layer) || !isRecord(layer.providers)) continue
          if (Object.entries(layer.providers).some(([id, provider]) => id !== RELAY_PROVIDER_ID
            && isRecord(provider) && (id !== 'openai-codex' || Object.keys(provider).length > 0))) return false
        }
      }
      if (!entry.ns.startsWith('llm-')) continue
      if (entry.secrets?.some(secret => secret.set)) return false
      if (entry.value.apiKey) return false
      if (typeof entry.value.apiKeyEnv === 'string'
        && (await deps.credentials.describe(credentialRef(entry.value.apiKeyEnv))).configured) return false
    }
    return true
  } catch { return false }
}

async function setFirstDefault(
  deps: RelayRouteDeps, models: readonly RelayModelView[], confirmCredential: () => Promise<void>,
): Promise<void> {
  const before = deps.defaultModel?.currentSelection()
  const preferred = preferredRelayModel(models)
  const firstRun = before && preferred && await isFirstRun(deps)
  // Both the catalog write and account discovery may outlive a credential.
  // Validate even when a user-selected default prevents a selection change.
  await confirmCredential()
  if (!deps.defaultModel || !before || !firstRun) return
  const current = deps.defaultModel.currentSelection()
  if (before.provider !== current.provider || before.model !== current.model) return
  try { await deps.defaultModel.saveSelection({ provider: RELAY_PROVIDER_ID, model: preferred.id }) }
  catch { throw new RelayRouteError('default-save-failed') }
}

function providerMutation(models: readonly RelayModelView[]): SettingsPathOp[] {
  return [{
    op: 'set',
    path: ['providers', RELAY_PROVIDER_ID],
    value: relayProviderProfile(models),
  }]
}

function removeMutation(): SettingsPathOp[] {
  return [{ op: 'unset', path: ['providers', RELAY_PROVIDER_ID] }]
}

function codeOf(error: unknown): string {
  if (error instanceof RelayRouteError) return error.code
  return 'request-failed'
}

function statusFor(code: string): number {
  if (code === 'offline-mode') return 403
  if (code.startsWith('relay-')) return 502
  if (['credential-save-failed', 'credential-rollback-failed', 'credential-delete-failed', 'credential-unavailable', 'settings-save-failed', 'default-save-failed'].includes(code)) return 503
  if (code === 'busy' || code === 'configuration-changed') return 409
  return 400
}

function formatTariffRate(value: number | undefined): string | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return undefined
  const fixed = value.toFixed(6).replace(/\.?0+$/u, '')
  return /^[0-9]+(?:\.[0-9]{1,6})?$/u.test(fixed) && Number(fixed) === value ? fixed : undefined
}

function toModelRequestTariff(
  provider: string,
  model: string,
  entry: {
    currency: string
    inputPerMillion?: number
    cacheReadPerMillion?: number
    cacheWritePerMillion?: number
    outputPerMillion?: number
    reasoningPerMillion?: number
  } | undefined,
): Readonly<{
  provider: string
  model: string
  currency: string
  uncachedInputPerMillion: string
  cacheReadPerMillion: string
  cacheWritePerMillion: string
  outputPerMillion: string
  reasoningPerMillion?: string
}> | undefined {
  if (!entry || !/^[A-Z]{3}$/u.test(entry.currency)) return undefined
  const uncachedInputPerMillion = formatTariffRate(entry.inputPerMillion)
  const outputPerMillion = formatTariffRate(entry.outputPerMillion)
  const cacheReadPerMillion = formatTariffRate(entry.cacheReadPerMillion)
  const cacheWritePerMillion = formatTariffRate(entry.cacheWritePerMillion)
  const reasoningPerMillion = formatTariffRate(entry.reasoningPerMillion)
  if (!uncachedInputPerMillion || !outputPerMillion || !cacheReadPerMillion || !cacheWritePerMillion) return undefined
  if (entry.reasoningPerMillion !== undefined && reasoningPerMillion === undefined) return undefined
  return Object.freeze({
    provider,
    model,
    currency: entry.currency,
    uncachedInputPerMillion,
    cacheReadPerMillion,
    cacheWritePerMillion,
    outputPerMillion,
    ...(reasoningPerMillion !== undefined && reasoningPerMillion !== outputPerMillion ? { reasoningPerMillion } : {}),
  })
}

/** Build the guarded routes used by the browser onboarding card. */
export function makeRelayRoutes(deps: RelayRouteDeps, access?: BridgeAccess): WebRoute[] & {
  initializeDefault(): Promise<void>
  warmPrices(): Promise<void>
  invalidateCredential(): void
  lookupLiveTariff(provider: string, model: string): ReturnType<RelayDesktopV1Client['lookupTariff']>
  lookupModelRequestTariff(provider: string, model: string): ReturnType<typeof toModelRequestTariff>
  dispose(): void
} {
  const guard = createBridgeRouteGuard(access)
  const fetchImpl = deps.fetchImpl ?? fetch
  let configuring = false
  let disposed = false
  let sync: NonNullable<RelayStatusResponse['sync']> = { phase: 'idle' }
  const credentialError = () => sync.error === 'relay-auth' || sync.error === 'credential-rollback-failed' ? sync.error : undefined
  let pendingRefresh: Promise<RelayConfigureResponse> | undefined
  let lastAttempt = 0
  const desktopV1 = new RelayDesktopV1Client(fetchImpl)
  let credentialScope = new AbortController()
  let pendingPrices: Promise<void> | undefined
  let lastPriceAttempt: number | undefined
  const invalidateCredential = () => {
    credentialScope.abort()
    credentialScope = new AbortController()
    sync = { phase: 'idle' }
    lastAttempt = 0
    desktopV1.clearCache()
    try { deps.diagnostics?.clear() } catch { /* optional observer may have unloaded */ }
    pendingPrices = undefined
    lastPriceAttempt = undefined
  }
  const checkCredential = (signal: AbortSignal, expected: string) => async () => {
    if (signal.aborted) throw new RelayRouteError('configuration-changed')
    const current = await deps.credentials.resolve(RELAY_CREDENTIAL).catch(() => {
      throw new RelayRouteError('credential-unavailable')
    })
    // An external writer can replace the stored value before notifying us.
    if (!signal.aborted && current?.value !== expected) invalidateCredential()
    if (signal.aborted) throw new RelayRouteError('configuration-changed')
  }
  const initializeDefault = async () => {
    if (disposed || deps.settings.writable === false || !deps.defaultModel) return
    const { signal } = credentialScope
    const before = deps.defaultModel.currentSelection()
    if (!(await isFirstRun(deps)) || signal.aborted) return
    const current = deps.defaultModel.currentSelection()
    if (before.provider !== current.provider || before.model !== current.model) return
    const status = await statusOf(deps)
    if (!status.writable || signal.aborted) return
    const latest = deps.defaultModel.currentSelection()
    if (latest.provider !== before.provider || latest.model !== before.model) return
    const model = status.configured ? preferredRelayModel(status.models)?.id : RELAY_PENDING_MODEL_ID
    if (!model || (latest.provider === RELAY_PROVIDER_ID && latest.model === model)) return
    await deps.defaultModel.saveSelection({ provider: RELAY_PROVIDER_ID, model })
  }
  const configure = async (key: unknown): Promise<RelayConfigureResponse> => {
    if (disposed || configuring) throw new RelayRouteError('busy')
    configuring = true
    let candidate: string | undefined
    let committed: AbortSignal | undefined
    try {
      candidate = normalizedApiKey(key)
      const { signal } = credentialScope
      const models = await relayModels(candidate, deps, signal)
      const previousCredential = await deps.credentials.resolve(RELAY_CREDENTIAL).catch(() => {
        throw new RelayRouteError('credential-unavailable')
      })
      if (disposed || signal.aborted) throw new RelayRouteError('configuration-changed')
      const previousSync = sync
      const previousAttempt = lastAttempt
      try { await deps.credentials.set(RELAY_CREDENTIAL, candidate) }
      catch { throw new RelayRouteError('credential-save-failed') }
      invalidateCredential()
      const savedScope = credentialScope
      const confirmCredential = checkCredential(savedScope.signal, candidate)
      try {
        if (disposed) throw new RelayRouteError('configuration-changed')
        await confirmCredential()
        const profile = profileFromSettings(deps.settings)
        const previous = managedProfile(profile) && Array.isArray(profile?.models) ? profile.models.filter(isRecord) : []
        const mutations: SettingsPathOp[] = managedProfile(profile)
          ? [{ op: 'set', path: ['providers', RELAY_PROVIDER_ID, 'models'], value: relayProfileModels(models, previous) }]
          : providerMutation(models)
        await deps.settings.mutate(LLM_SETTINGS_NAMESPACE, mutations)
      } catch (error) {
        let restored = false
        try {
          const current = await deps.credentials.resolve(RELAY_CREDENTIAL)
          if (current?.value === candidate) {
            // Unset the saved reference to reveal any previous ambient layer.
            if (previousCredential?.source !== current.source) await deps.credentials.unset(RELAY_CREDENTIAL)
            else if (previousCredential.value !== candidate) await deps.credentials.set(RELAY_CREDENTIAL, previousCredential.value)
            restored = true
          }
        } catch {
          throw new RelayRouteError('credential-rollback-failed')
        } finally {
          invalidateCredential()
          if (restored) {
            sync = previousSync
            lastAttempt = previousAttempt
          }
        }
        throw error instanceof RelayRouteError ? error : new RelayRouteError('settings-save-failed')
      }
      // Never change the default or publish success for a superseded account.
      // A completed settings write belongs to the host and must not be undone
      // over a newer writer. The next status read can refresh the new account.
      committed = savedScope.signal
      await setFirstDefault(deps, models, confirmCredential)
      if (committed.aborted) throw new RelayRouteError('configuration-changed')
      sync = { phase: 'ready', updatedAt: Date.now() }
      lastAttempt = Date.now()
      return { ok: true, modelCount: models.length, models }
    } catch (error) {
      if (committed?.aborted) throw new RelayRouteError('configuration-changed')
      const code = codeOf(error)
      // Chat reads the status of the stored key. A rejected replacement has its own response.
      const storedCredential = code === 'relay-auth' && candidate !== undefined
        ? await deps.credentials.resolve(RELAY_CREDENTIAL).catch(() => undefined)
        : undefined
      if (committed || code === 'credential-rollback-failed' || (candidate !== undefined && storedCredential?.value === candidate)) {
        sync = { ...sync, phase: 'failed', error: code }
        lastAttempt = Date.now()
      }
      throw error
    } finally { configuring = false }
  }
  const connection = new RelayConnectionController(configure, undefined, {
    codeOf: error => (error instanceof RelayRouteError ? error.code : undefined),
    onError: (code, error) => {
      deps.onConnectError?.({ code: code ?? 'request-failed', ...safeCauseMeta(error) })
    },
  })

  const refresh = (): Promise<RelayConfigureResponse> => {
    if (pendingRefresh) return pendingRefresh
    const operation = (async (): Promise<RelayConfigureResponse> => {
      if (disposed || configuring || isRelayConnecting(connection.status().phase)) throw new RelayRouteError('busy')
      configuring = true
      lastAttempt = Date.now()
      // A new catalog read does not reauthorize a previously rejected key.
      sync = { ...sync, phase: 'refreshing', error: credentialError() }
      const { signal } = credentialScope
      try {
        const before = profileFromSettings(deps.settings)
        if (!managedProfile(before)) throw new RelayRouteError('not-configured')
        const credential = await deps.credentials.resolve(RELAY_CREDENTIAL)
        if (!credential?.value) throw new RelayRouteError('relay-auth')
        // A late failure (especially 401) has the same ownership requirements
        // as a successful catalog. External key edits can precede the event.
        const confirmCredential = checkCredential(signal, credential.value)
        const models = await relayModels(normalizedApiKey(credential.value), deps, signal).finally(confirmCredential)
        const profile = profileFromSettings(deps.settings)
        if (disposed || signal.aborted || !managedProfile(profile)) throw new RelayRouteError('configuration-changed')
        const previous = Array.isArray(profile!.models) ? profile!.models.filter(isRecord) : []
        const next = relayProfileModels(models, previous)
        if (JSON.stringify(previous) !== JSON.stringify(next)) {
          try { await deps.settings.mutate(LLM_SETTINGS_NAMESPACE, [{ op: 'set', path: ['providers', RELAY_PROVIDER_ID, 'models'], value: next }]) }
          catch { throw new RelayRouteError('settings-save-failed') }
        }
        await setFirstDefault(deps, models, confirmCredential)
        if (signal.aborted) throw new RelayRouteError('configuration-changed')
        sync = { phase: 'ready', updatedAt: Date.now() }
        return { ok: true, modelCount: models.length, models }
      } catch (error) {
        if (signal.aborted) throw new RelayRouteError('configuration-changed')
        sync = { ...sync, phase: 'failed', error: credentialError() ?? codeOf(error) }
        throw error
      } finally { configuring = false }
    })()
    pendingRefresh = operation
    void operation.finally(() => { if (pendingRefresh === operation) pendingRefresh = undefined }).catch(() => {})
    return operation
  }

  const warmPrices = (): Promise<void> => {
    if (pendingPrices) return pendingPrices
    const now = Date.now()
    // Limit failed probes as well as successful ones. Pricing never blocks a model request.
    if (disposed || (lastPriceAttempt !== undefined && now >= lastPriceAttempt && now - lastPriceAttempt < RELAY_DESKTOP_CACHE_TTL_MS)
      || !managedProfile(profileFromSettings(deps.settings))) return Promise.resolve()
    lastPriceAttempt = now
    const revision = desktopV1.cacheRevision
    const operation = (async () => {
      try {
        const credential = await deps.credentials.resolve(RELAY_CREDENTIAL)
        if (!disposed && revision === desktopV1.cacheRevision && credential?.value && !isRelayBlockedByStrictOffline(deps)) {
          await desktopV1.fetchPrices(normalizedApiKey(credential.value))
        }
      } catch {
        // Optional bai desktop v1 price feed; standard /models remains unaffected.
      }
    })().finally(() => {
      if (pendingPrices === operation) pendingPrices = undefined
    })
    pendingPrices = operation
    return operation
  }

  const refreshIfDue = () => {
    if (!disposed && deps.settings.writable !== false && Date.now() - lastAttempt >= RELAY_REFRESH_INTERVAL_MS && managedProfile(profileFromSettings(deps.settings))) {
      void refresh().catch(() => {})
    }
  }
  const timer = setInterval(refreshIfDue, RELAY_REFRESH_INTERVAL_MS)
  timer.unref()
  refreshIfDue()

  const handler = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    if (!guard(request, response)) return
    const pathname = new URL(request.url ?? '/', 'http://127.0.0.1').pathname
    const desktopV1Paths = [
      RELAY_DESKTOP_OVERVIEW_PATH,
      RELAY_DESKTOP_PRICES_PATH,
      RELAY_DESKTOP_USAGE_PATH,
      RELAY_DESKTOP_GROWTH_RESERVE_PATH,
      RELAY_DESKTOP_GROWTH_CANCEL_PATH,
    ]
    if (![
      RELAY_STATUS_PATH, RELAY_DIAGNOSTICS_PATH, RELAY_CONFIGURE_PATH, RELAY_REMOVE_PATH, RELAY_REFRESH_PATH,
      RELAY_CONNECT_PATH, RELAY_CONNECT_STATUS_PATH, RELAY_CONNECT_CANCEL_PATH,
      ...desktopV1Paths,
    ].includes(pathname)) {
      writeJson(response, 404, { ok: false, code: 'not-found' })
      return
    }

    if (pathname === RELAY_DIAGNOSTICS_PATH) {
      let traces: RelayTrace[] = []
      if (!disposed) {
        try { traces = relayTraceView(deps.diagnostics?.read()) } catch { /* optional service */ }
      }
      writeJson(response, 200, { ok: true, traces })
      return
    }

    if (desktopV1Paths.includes(pathname)) {
      if (isRelayBlockedByStrictOffline(deps)) {
        writeJson(response, 403, { ok: false, code: 'offline-mode' })
        return
      }
      const revision = desktopV1.cacheRevision
      const credential = await deps.credentials.resolve(RELAY_CREDENTIAL).catch(() => undefined)
      if (disposed || revision !== desktopV1.cacheRevision || !credential?.value) {
        writeJson(response, 200, { ok: true, state: 'unavailable' })
        return
      }
      let key: string
      try { key = normalizedApiKey(credential.value) }
      catch {
        writeJson(response, 200, { ok: true, state: 'unavailable' })
        return
      }
      if (pathname === RELAY_DESKTOP_OVERVIEW_PATH) {
        writeJson(response, 200, await desktopV1.fetchOverview(key))
        return
      }
      if (pathname === RELAY_DESKTOP_PRICES_PATH) {
        writeJson(response, 200, await desktopV1.fetchPrices(key))
        return
      }
      const body = await readJson(request)
      if (!body) {
        writeJson(response, 400, { ok: false, code: 'invalid-json' })
        return
      }
      if (!validServiceRequest(pathname, body)) {
        writeJson(response, 400, { ok: false, code: 'invalid-request' })
        return
      }
      // No operation begun on the previous account may cross an asynchronous
      // body read into the next one, even if credential notifications are late.
      const current = await deps.credentials.resolve(RELAY_CREDENTIAL).catch(() => undefined)
      if (disposed || revision !== desktopV1.cacheRevision || current?.value !== credential.value) {
        writeJson(response, 409, { ok: false, code: 'configuration-changed' })
        return
      }
      if (isRelayBlockedByStrictOffline(deps)) {
        writeJson(response, 403, { ok: false, code: 'offline-mode' })
        return
      }
      if (pathname === RELAY_DESKTOP_USAGE_PATH) {
        const cursor = typeof body.cursor === 'string' ? body.cursor : undefined
        writeJson(response, 200, await desktopV1.fetchUsage(key, cursor))
        return
      }
      if (pathname === RELAY_DESKTOP_GROWTH_RESERVE_PATH) {
        const idempotencyKey = typeof body.idempotencyKey === 'string' && body.idempotencyKey.trim()
          ? body.idempotencyKey.trim()
          : `res-${randomUUID()}`
        const provider = typeof body.provider === 'string' ? body.provider : RELAY_PROVIDER_ID
        // A reservation with no explicit model must never follow an unrelated
        // first catalog item. Keep the legacy default if no Flash ID is known.
        const implicit = body.model === undefined && provider === RELAY_PROVIDER_ID
          ? relayFlashModel(modelViewsFromProfile(profileFromSettings(deps.settings))) : undefined
        const model = typeof body.model === 'string' ? body.model : implicit?.id ?? RELAY_PREFERRED_MODEL_ID
        const maxRequests = typeof body.maxRequests === 'number' ? body.maxRequests : 10
        writeJson(response, 200, await desktopV1.reserveGrowthBudget(key, {
          idempotencyKey,
          provider,
          model,
          maxRequests,
          ...(typeof body.maxCostMinor === 'string' ? { maxCostMinor: body.maxCostMinor } : {}),
          ...(typeof body.currency === 'string' ? { currency: body.currency } : {}),
        }))
        return
      }
      if (pathname === RELAY_DESKTOP_GROWTH_CANCEL_PATH) {
        const ref = typeof body.reservationRef === 'string' ? body.reservationRef : ''
        const idempotencyKey = typeof body.idempotencyKey === 'string' && body.idempotencyKey.trim()
          ? body.idempotencyKey.trim()
          : `cancel-${randomUUID()}`
        writeJson(response, 200, await desktopV1.cancelGrowthReservation(key, ref, idempotencyKey))
        return
      }
    }

    if (pathname === RELAY_STATUS_PATH) {
      const { signal } = credentialScope
      refreshIfDue()
      const status = await statusOf(deps)
      const firstRun = await isFirstRun(deps)
      if (disposed || signal.aborted) {
        writeJson(response, 409, { ok: false, code: 'configuration-changed' })
        return
      }
      writeJson(response, 200, { ...status, configured: status.configured && !credentialError(), firstRun, sync })
      return
    }

    if (pathname === RELAY_REFRESH_PATH) {
      if (deps.settings.writable === false) { writeJson(response, 403, { ok: false, code: 'forbidden' }); return }
      try { writeJson(response, 200, await refresh()) }
      catch (error) { const code = codeOf(error); writeJson(response, statusFor(code), { ok: false, code }) }
      return
    }

    if (pathname === RELAY_CONNECT_STATUS_PATH || pathname === RELAY_CONNECT_CANCEL_PATH || pathname === RELAY_CONNECT_PATH) {
      if (pathname === RELAY_CONNECT_PATH && !(await statusOf(deps)).writable) {
        writeJson(response, 403, { ok: false, code: 'forbidden' }); return
      }
      writeJson(response, 200, { ok: true, connection: pathname === RELAY_CONNECT_PATH ? await connection.start() : pathname === RELAY_CONNECT_CANCEL_PATH ? connection.cancel() : connection.status() })
      return
    }

    // A delayed configure or remove must not overwrite a newer login.
    const { signal } = credentialScope
    const body = await readJson(request)
    if (disposed || signal.aborted) {
      writeJson(response, 409, { ok: false, code: 'configuration-changed' })
      return
    }
    if (body === undefined) {
      writeJson(response, 400, { ok: false, code: 'invalid-json' })
      return
    }

    if (configuring || isRelayConnecting(connection.status().phase)) {
      writeJson(response, 409, { ok: false, code: 'busy' })
      return
    }
    try {
      if (pathname === RELAY_CONFIGURE_PATH) {
        const result = await configure(body.apiKey)
        writeJson(response, 200, result)
        return
      }

      configuring = true

      // An explicit remove prioritizes erasing the secret. If the provider
      // settings write is temporarily unavailable, the remaining profile is
      // inert and a later retry can remove it without retaining the Key.
      try {
        await deps.credentials.unset(RELAY_CREDENTIAL)
        invalidateCredential()
      } catch {
        throw new RelayRouteError('credential-delete-failed')
      }
      try {
        await deps.settings.mutate(LLM_SETTINGS_NAMESPACE, removeMutation())
      } catch {
        throw new RelayRouteError('settings-save-failed')
      }
      sync = { phase: 'idle' }
      writeJson(response, 200, { ok: true })
    } catch (error) {
      const code = codeOf(error)
      writeJson(response, statusFor(code), { ok: false, code })
    } finally {
      configuring = false
    }
  }

  return Object.assign([{ kind: 'prefix' as const, path: RELAY_API_PREFIX, handler }], {
    initializeDefault,
    warmPrices,
    invalidateCredential,
    lookupLiveTariff: (provider: string, model: string) => desktopV1.lookupTariff(provider, model),
    lookupModelRequestTariff: (provider: string, model: string) => {
      if (disposed || provider !== RELAY_PROVIDER_ID || !managedProfile(profileFromSettings(deps.settings))) return undefined
      const entry = desktopV1.lookupTariff(provider, model)
      if (!entry) void warmPrices()
      return toModelRequestTariff(provider, model, entry)
    },
    dispose: () => { disposed = true; invalidateCredential(); clearInterval(timer); connection.dispose() },
  })
}

export { RELAY_MODELS_URL }
