import { execFile } from 'node:child_process'
import { createRequire } from 'node:module'
import { promisify } from 'node:util'

const require = createRequire(import.meta.url)
const execFileAsync = promisify(execFile)
const INTERNET_SETTINGS_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings'
const DEFAULT_TTL_MS = 5_000
const DEFAULT_TIMEOUT_MS = 1_500

function normalizeHttpProxyUrl(raw) {
  if (typeof raw !== 'string') return undefined
  const trimmed = raw.trim()
  if (trimmed === '') return undefined
  const candidate = /^[a-z][a-z0-9+.-]*:\/\//iu.test(trimmed) ? trimmed : `http://${trimmed}`
  const parsed = URL.parse(candidate)
  if (parsed === null || (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')) return undefined
  return parsed.href.replace(/\/$/u, '')
}

function isLoopbackHostname(hostname) {
  const lower = String(hostname ?? '').toLowerCase()
  return lower === 'localhost'
    || lower === '::1'
    || lower === '[::1]'
    || /^127(?:\.\d{1,3}){3}$/u.test(lower)
}

function globToRegExp(pattern) {
  const escaped = pattern.replace(/[.+?^${}()|[\]\\]/gu, '\\$&').replace(/\*/gu, '.*')
  return new RegExp(`^${escaped}$`, 'iu')
}

/**
 * Parse `reg.exe query "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings"`.
 * Supports bare `host:port`, `http(s)://...`, and semicolon-separated per-scheme entries.
 * Only HTTP and HTTPS proxy URLs are accepted; SOCKS and malformed entries are safely ignored.
 */
export function parseWindowsInternetSettingsRegistry(output) {
  if (typeof output !== 'string' || output.trim() === '') return undefined
  const enableMatch = /^\s*ProxyEnable\s+REG_DWORD\s+(0x[0-9a-f]+|\d+)\s*$/imu.exec(output)
  if (!enableMatch || Number(enableMatch[1]) !== 1) return undefined

  const serverMatch = /^\s*ProxyServer\s+REG_SZ\s+(.+?)\s*$/imu.exec(output)
  if (!serverMatch) return undefined
  const rawServer = serverMatch[1].trim()
  if (rawServer === '') return undefined

  let http
  let https
  for (const part of rawServer.split(';')) {
    const entry = part.trim()
    if (entry === '') continue
    const schemeMatch = /^([a-z][a-z0-9+.-]*)=(.+)$/iu.exec(entry)
    if (schemeMatch) {
      const scheme = schemeMatch[1].toLowerCase()
      if (scheme === 'http') http = normalizeHttpProxyUrl(schemeMatch[2])
      else if (scheme === 'https') https = normalizeHttpProxyUrl(schemeMatch[2])
      continue
    }
    const normalized = normalizeHttpProxyUrl(entry)
    if (normalized !== undefined) {
      http ??= normalized
      https ??= normalized
    }
  }
  if (http === undefined && https === undefined) return undefined

  const overrideMatch = /^\s*ProxyOverride\s+REG_SZ\s+(.*?)\s*$/imu.exec(output)
  const bypass = overrideMatch
    ? overrideMatch[1].split(';').map(rule => rule.trim()).filter(Boolean)
    : []

  return {
    ...(http !== undefined ? { http } : {}),
    https: https ?? http,
    bypass,
  }
}

export function matchesWindowsProxyBypass(targetUrl, bypassRules = []) {
  const parsed = targetUrl instanceof URL ? targetUrl : URL.parse(String(targetUrl))
  if (parsed === null) return true
  const hostname = parsed.hostname.toLowerCase()
  if (isLoopbackHostname(hostname)) return true
  const bareHost = hostname.startsWith('[') && hostname.endsWith(']') ? hostname.slice(1, -1) : hostname
  const hostPort = parsed.port ? `${hostname}:${parsed.port}` : undefined

  for (const rawRule of bypassRules) {
    const rule = typeof rawRule === 'string' ? rawRule.trim() : ''
    if (rule === '') continue
    if (rule.toLowerCase() === '<local>') {
      if (!bareHost.includes('.') && !bareHost.includes(':')) return true
      continue
    }
    const matchWithPort = rule.includes(':') && !rule.startsWith('[') && !/^[a-f\d:]+$/iu.test(rule)
    const matcher = globToRegExp(rule)
    if (matchWithPort) {
      if (hostPort !== undefined && matcher.test(hostPort)) return true
      if (matcher.test(hostname)) return true
    } else if (matcher.test(hostname) || matcher.test(bareHost)) {
      return true
    }
  }
  return false
}

export function resolveWindowsSystemProxyUrl(config, targetUrl) {
  if (!config) return undefined
  const parsed = targetUrl instanceof URL ? targetUrl : URL.parse(String(targetUrl))
  if (parsed === null) return undefined
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return undefined
  if (matchesWindowsProxyBypass(parsed, config.bypass)) return undefined
  return parsed.protocol === 'https:' ? (config.https ?? config.http) : config.http
}

export async function readWindowsSystemProxy({ execFileImpl = execFileAsync, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  try {
    const result = await execFileImpl('reg.exe', ['query', INTERNET_SETTINGS_KEY], {
      timeout: timeoutMs,
      windowsHide: true,
      encoding: 'utf8',
    })
    const stdout = typeof result === 'string' ? result : result?.stdout
    return parseWindowsInternetSettingsRegistry(stdout)
  } catch {
    return undefined
  }
}

/**
 * Install a dynamic global undici Dispatcher backed by the Windows registry
 * system proxy when no explicit environment proxy or direct override is set.
 * Must be installed BEFORE `installNodePrivacyGuard` so privacy egress checks
 * always inspect the target hostname prior to proxy dispatch.
 */
export async function installRuntimeSystemProxy({
  platform = process.platform,
  disabled = false,
  hasExplicitProxy = false,
  readProxy = readWindowsSystemProxy,
  ttlMs = DEFAULT_TTL_MS,
  now = Date.now,
  undiciModule,
} = {}) {
  if (platform !== 'win32' || disabled || hasExplicitProxy) {
    return {
      proxyForUrl: () => undefined,
      close: async () => {},
    }
  }

  const undici = undiciModule ?? require('undici')
  const previous = undici.getGlobalDispatcher()
  const agents = new Map()
  let cached
  let cachedAt = -Infinity
  let inflight
  let closed = false

  const syncAgents = (config) => {
    const keep = new Set()
    if (config?.http) keep.add(config.http)
    if (config?.https) keep.add(config.https)
    for (const [uri, agent] of agents) {
      if (keep.has(uri)) continue
      agents.delete(uri)
      void agent.close?.().catch?.(() => {})
    }
  }

  const agentFor = (uri) => {
    let agent = agents.get(uri)
    if (!agent) {
      agent = new undici.ProxyAgent({ uri })
      agents.set(uri, agent)
    }
    return agent
  }

  const refresh = () => {
    if (closed) return Promise.resolve(cached)
    if (inflight) return inflight
    inflight = Promise.resolve()
      .then(() => readProxy())
      .catch(() => undefined)
      .then((next) => {
        if (!closed) {
          cached = next
          cachedAt = now()
          syncAgents(next)
        }
        return next
      })
      .finally(() => { inflight = undefined })
    return inflight
  }

  await refresh()

  const dispatchVia = (config, origin, options, handler) => {
    const proxyUri = resolveWindowsSystemProxyUrl(config, origin)
    const target = proxyUri !== undefined ? agentFor(proxyUri) : previous
    return target.dispatch(options, handler)
  }

  class WindowsSystemProxyDispatcher extends undici.Dispatcher {
    dispatch(options, handler) {
      const origin = typeof options?.origin === 'string' ? options.origin : options?.origin?.href
      const parsed = origin ? URL.parse(origin) : null
      if (!parsed || (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || isLoopbackHostname(parsed.hostname)) {
        return previous.dispatch(options, handler)
      }
      if (now() - cachedAt < ttlMs) {
        return dispatchVia(cached, parsed, options, handler)
      }
      void refresh()
        .then(config => dispatchVia(config, parsed, options, handler))
        .catch(error => {
          try { previous.dispatch(options, handler) } catch { handler?.onError?.(error) }
        })
      return true
    }

    async close() {
      await close()
    }

    async destroy() {
      await close()
    }
  }

  const dispatcher = new WindowsSystemProxyDispatcher()
  undici.setGlobalDispatcher(dispatcher)

  const close = async () => {
    if (closed) return
    closed = true
    if (undici.getGlobalDispatcher() === dispatcher) undici.setGlobalDispatcher(previous)
    const pending = [...agents.values()].map(agent => agent.close?.().catch?.(() => {}))
    agents.clear()
    await Promise.all(pending)
  }

  return {
    proxyForUrl: (url) => resolveWindowsSystemProxyUrl(cached, url),
    close,
  }
}
