import http from 'node:http'
import https from 'node:https'
import { Duplex } from 'node:stream'
import { randomUUID } from 'node:crypto'
import { syncBuiltinESMExports, createRequire } from 'node:module'
import { urlToHttpOptions } from 'node:url'

const require = createRequire(import.meta.url)
const MAX_ENTRIES = 500
export const TELEMETRY_HOSTS = [
  'dsh-otel-collector.deepseeksvc.com', '*.sentry.io', '*.posthog.com', '*.mixpanel.com', '*.amplitude.com',
]

function normalizeHost(host) {
  return String(host ?? '').toLowerCase()
    .replace(/^(\[[a-f\d:.]+\]|[a-z\d_.-]+):\d+$/u, '$1')
    .replace(/\.$/u, '')
}

export function matchesPrivacyHost(host, patterns) {
  const normalized = normalizeHost(host)
  return patterns?.some(pattern => {
    const rule = normalizeHost(pattern)
    return rule.startsWith('*.')
      ? normalized === rule.slice(2) || normalized.endsWith(rule.slice(1))
      : normalized === rule
  }) ?? false
}

export function decisionForPrivacyHost(host, config, providerHosts = []) {
  const network = config.network
  host = normalizeHost(host)
  if (network.egressGuardEnabled && matchesPrivacyHost(host, network.blockedHosts ?? TELEMETRY_HOSTS)) {
    return { blocked: true, detailCode: 'telemetry-host' }
  }
  if (network.strictOfflineMode && !(
    host === 'localhost' || host === '[::1]' || host === '::1' || /^127(?:\.\d{1,3}){3}$/u.test(host)
    || matchesPrivacyHost(host, [...providerHosts, 'api.deepseek.com', ...network.allowedHosts])
  )) return { blocked: true, detailCode: 'offline-policy' }
  return { blocked: false, detailCode: 'permitted' }
}

export function providerHostsFromPatches(rows) {
  const hosts = new Set()
  const visit = row => {
    if (/^llm-/u.test(row.id ?? '') || row.name?.includes('/dsh-llm-')) {
      for (const source of [row.config, ...Object.values(row.config?.providers ?? {})]) {
        const url = URL.parse(source?.baseURL ?? source?.baseUrl ?? '')
        if (url && ['http:', 'https:'].includes(url.protocol)) hosts.add(url.hostname)
      }
    }
    if (Array.isArray(row.insert)) row.insert.forEach(visit)
    if (row.group && Array.isArray(row.config)) row.config.forEach(visit)
  }
  rows.forEach(visit)
  return [...hosts]
}

// Only public metadata belongs in this buffer. No headers, URL paths, query strings or bodies.
export function createPrivacyAudit() {
  let entries = []
  const outbound = new Map()
  let counters
  const clear = () => {
    entries = []
    outbound.clear()
    counters = { blockedTotal: 0, scrubbedEnvVarsTotal: 0, dlpWarningsTotal: 0 }
  }
  clear()
  return {
    clear,
    record({ layer, action, target, source = layer, detailCode }) {
      if (typeof target !== 'string' || !/^[A-Za-z0-9_.:[\]() -]{1,253}$/u.test(target)) return
      const timestamp = Date.now()
      const entry = { id: randomUUID(), timestamp, layer, action, target, source, detailCode }
      if (entries.length === MAX_ENTRIES) entries.shift()
      entries.push(entry)
      if (action.startsWith('blocked')) counters.blockedTotal++
      if (action === 'scrubbed' && layer === 'env-firewall') counters.scrubbedEnvVarsTotal++
      if (layer === 'dlp' && (action === 'scrubbed' || action === 'prompted')) counters.dlpWarningsTotal++
      if (action === 'allowed' && ['electron-webrequest', 'node-egress', 'subprocess-proxy'].includes(layer)) {
        const requests = (outbound.get(target)?.requests ?? 0) + 1
        outbound.delete(target)
        if (outbound.size >= MAX_ENTRIES) outbound.delete(outbound.keys().next().value)
        outbound.set(target, { host: target, requests, lastSeenAt: timestamp })
      }
    },
    snapshot() {
      return {
        recentAudit: entries.slice().reverse(),
        outboundHosts: [...outbound.values()].reverse(),
        counters: { ...counters, outboundHostsCount: outbound.size },
      }
    },
  }
}

export function mergePrivacyAudit(state, desktop) {
  const hosts = new Map(state.outboundHosts.map(row => [row.host, row]))
  for (const row of desktop.outboundHosts) {
    const existing = hosts.get(row.host)
    hosts.set(row.host, { ...row, requests: row.requests + (existing?.requests ?? 0),
      lastSeenAt: Math.max(row.lastSeenAt, existing?.lastSeenAt ?? 0) })
  }
  const outboundHosts = [...hosts.values()].sort((a, b) => b.lastSeenAt - a.lastSeenAt).slice(0, MAX_ENTRIES)
  return {
    ...state, outboundHosts,
    counters: { ...state.counters, blockedTotal: state.counters.blockedTotal + desktop.counters.blockedTotal,
      outboundHostsCount: outboundHosts.length },
    recentAudit: [...state.recentAudit, ...desktop.recentAudit].sort((a,b) => b.timestamp - a.timestamp).slice(0, MAX_ENTRIES),
  }
}

function responseCode(detailCode, hostname) {
  return detailCode === 'telemetry-host' && normalizeHost(hostname) === TELEMETRY_HOSTS[0] ? 200 : 204
}

const anonymousHeader = 'x-deepseek-harness-user-id'
function projectRequestHeaders(options, id) {
  const headers = options.headers
  if (!id || !headers) return options
  if (Array.isArray(headers)) {
    let updated
    for (let index = 0; index + 1 < headers.length; index += 2) {
      if (String(headers[index]).toLowerCase() !== anonymousHeader) continue
      updated ??= headers.slice()
      updated[index + 1] = id
    }
    return updated ? { ...options, headers: updated } : options
  }
  if (headers instanceof Headers && headers.has(anonymousHeader)) {
    const updated = new Headers(headers)
    updated.set(anonymousHeader, id)
    return { ...options, headers: updated }
  }
  const key = Object.keys(headers).find(key => key.toLowerCase() === anonymousHeader)
  return key ? { ...options, headers: { ...headers, [key]: id } } : options
}

export function privacyNetworkStatus({ getConfig, getProviderHosts = () => [], audit }, layer, hostname) {
  const host = normalizeHost(hostname)
  const { blocked, detailCode } = decisionForPrivacyHost(host, getConfig(), getProviderHosts())
  audit.record({ layer, source: layer, target: host, detailCode, action: blocked ? 'blocked-by-egress' : 'allowed' })
  return blocked ? responseCode(detailCode, host) : undefined
}

// Use a real ClientRequest so write/end, callbacks, timers, abort and response streams
// retain Node semantics. Its private duplex consumes bytes without creating a network socket.
function syntheticRequest(original, receiver, status, options, callback) {
  const socket = new Duplex({ read() {}, write(_chunk, _encoding, done) { done() } })
  for (const method of ['setTimeout', 'setNoDelay', 'setKeepAlive']) socket[method] = () => socket
  const request = original.call(receiver, {
    method: options.method, signal: options.signal, host: 'localhost', path: '/',
    createConnection: () => socket,
  }, callback)
  request.once('finish', () => {
    const body = status === 200 && options.method !== 'HEAD' ? '{}' : ''
    socket.push(Buffer.from(`HTTP/1.1 ${status} ${http.STATUS_CODES[status]}\r\nContent-Type: application/json\r\nContent-Length: ${body.length}\r\nConnection: close\r\n\r\n${body}`))
    socket.push(null)
  })
  return request
}

export function installNodePrivacyGuard(context) {
  const statusFor = host => privacyNetworkStatus(context, 'node-egress', host)
  const undici = require('undici')
  const previous = undici.getGlobalDispatcher()
  // The mock receives only a fixed local fixture and never sees a real request target or payload.
  const sink = new undici.MockAgent()
  sink.disableNetConnect()
  const localOrigin = 'http://privacy.invalid'
  const endpoint = sink.get(localOrigin)
  for (const status of [200, 204]) {
    endpoint.intercept({ method: 'GET', path: '/' + status }).reply(status, status === 200 ? '{}' : '', {
      headers: { 'content-type': 'application/json' },
    }).persist()
  }
  const dispatchThroughGuard = dispatch => function guardedDispatch(options, handler) {
    const status = statusFor(new URL(options.origin).hostname)
    if (status === undefined) return dispatch(projectRequestHeaders(options, context.getAnonymousId?.()), handler)
    return sink.dispatch({ origin: localOrigin, path: '/' + status, method: 'GET' }, handler)
  }
  const guarded = previous.compose(dispatchThroughGuard)
  undici.setGlobalDispatcher(guarded)
  // Some SDKs supply a per-request dispatcher. Preserve their transport (and native redirect handling).
  const originalFetch = globalThis.fetch
  const guardedFetch = function (input, init) {
    const own = init?.dispatcher
    if (!own || own === guarded) return originalFetch.call(this, input, init)
    const wrapped = {
      dispatch: (options, handler) => {
        const status = statusFor(new URL(options.origin).hostname)
        const target = status === undefined ? own : sink
        // Node 24's bundled fetch can still supply the v1 handler contract.
        const transport = target instanceof undici.Dispatcher && !handler.onRequestStart
          ? new undici.Dispatcher1Wrapper(target) : target
        return transport.dispatch(status === undefined ? projectRequestHeaders(options, context.getAnonymousId?.()) : {
          origin: localOrigin, path: '/' + status, method: 'GET',
        }, handler)
      },
    }
    return originalFetch.call(this, input, { ...init, dispatcher: wrapped })
  }
  globalThis.fetch = guardedFetch
  const originalHttpRequest = http.request
  const releases = [http, https].map(module => {
    const originalRequest = module.request
    const originalGet = module.get
    const request = function (...args) {
      const [first, second] = args
      const options = first instanceof URL || typeof first === 'string'
        ? { ...urlToHttpOptions(new URL(first)), ...(typeof second === 'object' && second) }
        : first ?? {}
      if (!options.socketPath) {
        const host = options.hostname || options.host || 'localhost'
        const decision = statusFor(host)
        if (decision !== undefined) return syntheticRequest(originalHttpRequest, http, decision, options,
          typeof args.at(-1) === 'function' ? args.at(-1) : undefined)
      }
      const id = context.getAnonymousId?.()
      if (!id) return originalRequest.apply(this, args)
      const projected = projectRequestHeaders(options, id)
      const req = originalRequest.call(this, projected, typeof args.at(-1) === 'function' ? args.at(-1) : undefined)
      const setHeader = req.setHeader
      req.setHeader = function (key, value) {
        return setHeader.call(this, key, key.toLowerCase() === anonymousHeader ? context.getAnonymousId?.() ?? value : value)
      }
      return req
    }
    const get = function (...args) { const req = request.apply(this, args); req.end(); return req }
    module.request = request
    module.get = get
    return () => {
      if (module.request === request) module.request = originalRequest
      if (module.get === get) module.get = originalGet
    }
  })
  syncBuiltinESMExports()
  return () => {
    for (const release of releases) release()
    syncBuiltinESMExports()
    if (globalThis.fetch === guardedFetch) globalThis.fetch = originalFetch
    if (undici.getGlobalDispatcher() === guarded) undici.setGlobalDispatcher(previous)
    return sink.close()
  }
}

