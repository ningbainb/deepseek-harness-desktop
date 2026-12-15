import { clientRequestSchema } from '@deepseek-ai/dsh-client-connection'
import { isModelCatalogPath } from './model-catalog-route.mjs'

async function *emptyUplink() {}

const CODEX_PROVIDER = 'openai-codex'
// Address from the official pi-ai authorization service. Read only the
// configured/kind projection, never the grant payload.
const CODEX_CREDENTIAL_RECORD = `llm-pi-ai/${CODEX_PROVIDER}`
const SKILL_CATALOG_METHOD = 'skills/list'
const SKILL_CATALOG_PATH = `/api/${SKILL_CATALOG_METHOD}`

async function projectDesktopModelCatalog(ctx, response) {
  if (!response.ok || !response.headers.get('content-type')?.startsWith('application/json')) return response
  const envelope = await response.clone().json().catch(() => undefined)
  if (envelope?.type !== 'server-response' || envelope.result?.ok !== true) return response
  const catalog = envelope.result.value
  if (!Array.isArray(catalog?.groups) || !Array.isArray(catalog?.routableProviders) || !Array.isArray(catalog?.failures)) return response
  const isOtherProvider = item => item?.id !== CODEX_PROVIDER
  if (catalog.groups.every(isOtherProvider) && catalog.failures.every(isOtherProvider)
    && !catalog.routableProviders.includes(CODEX_PROVIDER)) return response

  let grant
  try {
    grant = await ctx.get('credentials')?.describeRecord(CODEX_CREDENTIAL_RECORD)
  } catch {
    // A temporarily unreadable record cannot establish sign-in. Keep all
    // unconnected providers usable while hiding the uncertain Codex catalog.
  }
  if (grant?.configured === true && grant.kind === 'grant') return response

  // The native selectors also use the deployment default to reconstruct a
  // historical/current selection. Hide choices without altering that value.
  const value = {
    ...catalog,
    groups: catalog.groups.filter(isOtherProvider),
    routableProviders: catalog.routableProviders.filter(id => id !== CODEX_PROVIDER),
    failures: catalog.failures.filter(isOtherProvider),
  }
  const headers = new Headers(response.headers)
  headers.delete('content-length')
  void response.body?.cancel().catch(() => {})
  return Response.json({ ...envelope, result: { ...envelope.result, value } }, {
    status: response.status, statusText: response.statusText, headers,
  })
}

function connectionPeer(ctx) {
  const peer = ctx.connection.browserPeer ?? ctx.connection.operator
  if (peer === undefined || peer === null) throw new TypeError('Runtime stream requires the official Connection peer')
  return peer
}

async function fetchDesktopSkillCatalog(ctx, api, request, peer) {
  const fetchCatalog = () => api.fetch(request, peer)
  const { signal } = request
  if (peer.principal?.kind !== 'owner' || peer.signal?.aborted || signal.aborted
    || request.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase() !== 'application/json') return fetchCatalog()

  const trialCatalog = ctx.get('desktopSkillTrialCatalog', false)
  const authority = ctx.get('userScope', false)
  const controller = ctx.get('sessionController', false)
  const scope = authority?.currentScope() ?? authority?.desktopScope()
  if (scope?.source !== 'desktop' || !trialCatalog || !controller) return fetchCatalog()

  const envelope = clientRequestSchema.safeParse(await request.clone().json().catch(() => undefined))
  if (!envelope.success || envelope.data.method !== SKILL_CATALOG_METHOD) return fetchCatalog()
  const { payload } = envelope.data
  const args = payload?.args
  const sessionId = args?.request?.sessionId
  if (typeof sessionId !== 'string' || Object.keys(payload).length !== 1 || Object.keys(args).length !== 1) return fetchCatalog()

  // The private pipe carries the Desktop owner grant. The official catalog
  // chooses the live Agent's skill scope once its provider is registered.
  return authority.run(scope, async () => {
    try {
      if (!signal.aborted && !peer.signal?.aborted && await trialCatalog.hasActiveTrial(sessionId)
        && !signal.aborted && !peer.signal?.aborted) {
        const result = await controller.resolveAgent(sessionId)
        if (result.agent && !signal.aborted && !peer.signal?.aborted) await trialCatalog.ensureProvider(result.agent)
      }
    } catch {
      // Keep the SDK catalog available if trial storage or activation fails.
    }
    return fetchCatalog()
  })
}

export function fetchDesktopConnectionApi(ctx, api, request) {
  const peer = connectionPeer(ctx)
  const path = new URL(request.url).pathname
  if (request.method === 'POST' && path === SKILL_CATALOG_PATH) return fetchDesktopSkillCatalog(ctx, api, request, peer)
  const response = api.fetch(request, peer)
  if (request.method !== 'POST' || !isModelCatalogPath(path)) return response
  return Promise.resolve(response).then(result => projectDesktopModelCatalog(ctx, result))
}

export function openDesktopWireStream(ctx, endpoint, payload, signal, uplink = emptyUplink()) {
  if (!(signal instanceof AbortSignal)) throw new TypeError('Runtime stream cancellation signal is required')
  return ctx.typertGateway.wireStream.open(endpoint, payload, uplink, connectionPeer(ctx), signal)
}
