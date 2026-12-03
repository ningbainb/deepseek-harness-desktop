import { AnalyticsService } from './analytics-service.mjs'
import * as sql from './analytics-sql.mjs'
import { exactFields, validCostEvent } from '../../dsh-desktop/src/cost-mode-events.mjs'
import { PRODUCT_BATCH_MAX_BYTES as MAX_REQUEST_BYTES, PRODUCT_BATCH_MAX_EVENTS as MAX_BATCH_EVENTS, PRODUCT_EVENT_POLICY, productEventPolicy } from '../../dsh-desktop/src/product-telemetry-policy.mjs'
import { validUpdateEventDiagnostic } from '../../dsh-desktop/src/update-diagnostics.mjs'
import { handleAdminRequest } from './admin-dashboard.mjs'

const MAX_DOWNLOAD_CLICK_BYTES = 256
const ADMIN_HOSTNAME = 'guanli.1521003.xyz'
const OFFICIAL_WEBSITE_ORIGINS = new Set([
  'https://ningbainb.github.io',
  'https://1521003.xyz',
  'https://www.1521003.xyz',
])
const EVENT_FIELDS_V2 = Object.freeze([
  'name',
  'appVersion',
  'channel',
  'os',
  'language',
  'dailyActor',
  'monthlyActor',
  'outcome',
  'detail',
  'bucket',
])
const EVENT_FIELDS_V3 = Object.freeze([
  ...EVENT_FIELDS_V2.slice(0, 7),
  'installationActor',
  ...EVENT_FIELDS_V2.slice(7),
])
const TOP_LEVEL_FIELDS = Object.freeze(['schema', 'events'])
const DOWNLOAD_CLICK_FIELDS = Object.freeze(['schema', 'source', 'version'])
const APP_VERSION_PATTERN = /^\d{1,4}\.\d{1,4}\.\d{1,4}(?:-[0-9A-Za-z.-]{1,20})?$/u
const ACTOR_PATTERN = /^[a-f0-9]{64}$/u

const CHANNELS = new Set(['stable', 'prerelease'])
const OPERATING_SYSTEMS = new Set(['windows-10', 'windows-11', 'windows-other', 'macos', 'linux'])
const LANGUAGES = new Set(['zh', 'en', 'other'])
const DOWNLOAD_SOURCES = new Set(['nav', 'hero', 'terminal', 'install'])

function response(status, body = null, headers = {}) {
  return new Response(body, {
    status,
    headers: {
      'cache-control': 'no-store',
      ...headers,
    },
  })
}

function exactSearchParams(params, fields) {
  const entries = [...params.entries()]
  return entries.length === fields.length && exactFields(Object.fromEntries(entries), fields)
}

function validEvent(event, schema = 3) {
  if ([5, 6].includes(schema) && event?.name?.startsWith('cost_mode_')) return validCostEvent(event)
  const hasUpdate = schema === 6 && event?.update !== undefined
  if (hasUpdate && !validUpdateEventDiagnostic(event)) return false
  const fields = schema === 2 ? EVENT_FIELDS_V2 : [3, 4, 5, 6].includes(schema) ? [...EVENT_FIELDS_V3, ...(hasUpdate ? ['update'] : [])] : undefined
  if (fields === undefined || !exactFields(event, fields)) return false
  if (typeof event.appVersion !== 'string' || !APP_VERSION_PATTERN.test(event.appVersion)) return false
  if (!ACTOR_PATTERN.test(event.dailyActor) || !ACTOR_PATTERN.test(event.monthlyActor)) return false
  if ([3, 4, 5, 6].includes(schema) && !ACTOR_PATTERN.test(event.installationActor)) return false
  if (!CHANNELS.has(event.channel) || !OPERATING_SYSTEMS.has(event.os) || !LANGUAGES.has(event.language)) return false
  const policy = productEventPolicy(event.name, schema)
  return policy !== undefined
    && policy.outcomes.has(event.outcome)
    && policy.details.has(event.detail)
    && policy.buckets.has(event.bucket)
}

async function parseBody(request) {
  const length = Number.parseInt(request.headers.get('content-length') ?? '', 10)
  if (Number.isFinite(length) && length > MAX_REQUEST_BYTES) return { status: 413 }
  const contentType = request.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase()
  if (contentType !== 'application/json') return { status: 400 }
  const text = await request.text()
  if (new TextEncoder().encode(text).byteLength > MAX_REQUEST_BYTES) return { status: 413 }
  try {
    return { value: JSON.parse(text) }
  } catch {
    return { status: 400 }
  }
}

async function parseDownloadClick(request) {
  const length = Number.parseInt(request.headers.get('content-length') ?? '', 10)
  if (Number.isFinite(length) && length > MAX_DOWNLOAD_CLICK_BYTES) return { status: 413 }
  const contentType = request.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase()
  if (contentType !== 'application/x-www-form-urlencoded') return { status: 400 }
  const text = await request.text()
  if (new TextEncoder().encode(text).byteLength > MAX_DOWNLOAD_CLICK_BYTES) return { status: 413 }
  const params = new URLSearchParams(text)
  if (!exactSearchParams(params, DOWNLOAD_CLICK_FIELDS)) return { status: 400 }
  const value = Object.fromEntries(params.entries())
  if (
    value.schema !== '1'
    || !APP_VERSION_PATTERN.test(value.version)
    || !DOWNLOAD_SOURCES.has(value.source)
  ) return { status: 400 }
  return { value }
}

function downloadResponse(status, body = null, origin, headers = {}) {
  return response(status, body, {
    'access-control-allow-origin': origin,
    vary: 'Origin',
    ...headers,
  })
}

function countryCode(request, seams, fallback = 'XX') {
  const value = typeof seams.country === 'function' ? seams.country(request) : request.cf?.country
  return typeof value === 'string' && /^[A-Z]{2}$/u.test(value) ? value : fallback
}

const RATE_LIMIT_HEADERS = { 'retry-after': '60', 'cache-control': 'no-store' }

async function ingestThrottle(request, env, route) {
  const visitor = env.INGEST_VISITOR_LIMIT
  const routeLimit = env.INGEST_ROUTE_LIMIT
  if (!visitor && !routeLimit && !request.cf && new URL(request.url).hostname !== ADMIN_HOSTNAME) return 0
  if (!visitor?.limit || !routeLimit?.limit) return 503
  const ip = request.headers.get('cf-connecting-ip')?.trim()
  const visitorKey = ip && ip.length <= 64 && /^[a-f0-9.:]+$/iu.test(ip) ? ip : 'unknown'
  try {
    if (!(await visitor.limit({ key: `${route}/${visitorKey}` }))?.success) return 429
    return (await routeLimit.limit({ key: route }))?.success ? 0 : 429
  } catch {
    return 503
  }
}

function throttleMessage(status) {
  return status === 429 ? 'too many requests' : 'ingestion temporarily unavailable'
}

async function handleProductEvents(request, env, seams) {
  if (request.method !== 'POST') return response(405, 'method not allowed', { allow: 'POST' })
  if (request.headers.has('origin')) return response(403, 'forbidden')
  if (env?.INGEST_ENABLED !== '1') return response(204)
  const throttle = await ingestThrottle(request, env, 'product')
  if (throttle) return response(throttle, throttleMessage(throttle), RATE_LIMIT_HEADERS)

  const parsed = await parseBody(request)
  if (parsed.status) return response(parsed.status, parsed.status === 413 ? 'request too large' : 'invalid request')
  const body = parsed.value
  if (!exactFields(body, TOP_LEVEL_FIELDS) || ![2, 3, 4, 5, 6].includes(body.schema) || !Array.isArray(body.events)) {
    return response(400, 'invalid request')
  }
  if (body.events.length < 1 || body.events.length > MAX_BATCH_EVENTS || body.events.some(event => !validEvent(event, body.schema))) {
    return response(400, 'invalid request')
  }

  const service = new AnalyticsService(env, { ...seams, countryCode: countryCode(request, seams, 'ZZ') })
  const operation = service.record(body.events, body.schema)
  if (typeof seams.waitUntil === 'function') seams.waitUntil(operation)
  else await operation
  return response(204)
}

async function handleDownloadClick(request, env, seams) {
  const origin = request.headers.get('origin')
  if (!OFFICIAL_WEBSITE_ORIGINS.has(origin)) return response(403, 'forbidden')
  if (request.method !== 'POST') {
    return downloadResponse(405, 'method not allowed', origin, { allow: 'POST' })
  }
  if (env?.INGEST_ENABLED !== '1') return downloadResponse(204, null, origin)
  const throttle = await ingestThrottle(request, env, 'download')
  if (throttle) return downloadResponse(throttle, throttleMessage(throttle), origin, RATE_LIMIT_HEADERS)
  const parsed = await parseDownloadClick(request)
  if (parsed.status) {
    return downloadResponse(
      parsed.status,
      parsed.status === 413 ? 'request too large' : 'invalid request',
      origin,
    )
  }
  await new AnalyticsService(env, seams).download(parsed.value, countryCode(request, seams))
  return downloadResponse(204, null, origin)
}

async function handleFetch(request, env, seams = {}) {
  const url = new URL(request.url)
  if (url.hostname === ADMIN_HOSTNAME && url.pathname === '/') {
    return response(302, null, { location: '/admin' })
  }
  if (url.pathname === '/v1/events') return handleProductEvents(request, env, seams)
  if (url.pathname === '/v1/download-clicks') return handleDownloadClick(request, env, seams)
  if (url.pathname === '/admin' || url.pathname.startsWith('/admin/')) {
    return handleAdminRequest(request, env, seams)
  }
  return response(404, 'not found')
}

async function handleScheduled(controller, env) {
  await new AnalyticsService(env).scheduled(controller)
}

export const __test = Object.freeze({
  ADMIN_HOSTNAME,
  EVENT_FIELDS_V2,
  EVENT_FIELDS_V3,
  EVENT_POLICY: PRODUCT_EVENT_POLICY,
  DOWNLOAD_CLICK_FIELDS,
  DOWNLOAD_CLICK_UPSERT_SQL: sql.DOWNLOAD_CLICK_UPSERT_SQL,
  DOWNLOAD_RETENTION_SQL: sql.DOWNLOAD_RETENTION_SQL,
  DAILY_ACTOR_INSERT_SQL: sql.DAILY_ACTOR_INSERT_SQL,
  MONTHLY_ACTOR_INSERT_SQL: sql.MONTHLY_ACTOR_INSERT_SQL,
  INSTALLATION_FIRST_SEEN_INSERT_SQL: sql.INSTALLATION_FIRST_SEEN_INSERT_SQL,
  INSTALLATION_DAILY_INSERT_SQL: sql.INSTALLATION_DAILY_INSERT_SQL,
  DAILY_ACTOR_RETENTION_SQL: sql.DAILY_ACTOR_RETENTION_SQL,
  MONTHLY_ACTOR_RETENTION_SQL: sql.MONTHLY_ACTOR_RETENTION_SQL,
  INSTALLATION_FIRST_SEEN_RETENTION_SQL: sql.INSTALLATION_FIRST_SEEN_RETENTION_SQL,
  INSTALLATION_DAILY_RETENTION_SQL: sql.INSTALLATION_DAILY_RETENTION_SQL,
  DOWNLOAD_SOURCES,
  MAX_BATCH_EVENTS,
  MAX_DOWNLOAD_CLICK_BYTES,
  MAX_REQUEST_BYTES,
  OFFICIAL_WEBSITE_ORIGINS,
  RETENTION_SQL: sql.RETENTION_SQL,
  UPSERT_SQL: sql.UPSERT_SQL,
  RELEASE_DAILY_INSERT_SQL: sql.RELEASE_DAILY_INSERT_SQL,
  RELEASE_RETENTION_SQL: sql.RELEASE_RETENTION_SQL,
  validEvent,
})

export default Object.freeze({
  fetch: handleFetch,
  scheduled: handleScheduled,
})
