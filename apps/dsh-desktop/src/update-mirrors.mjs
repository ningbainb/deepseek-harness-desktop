import { performance } from 'node:perf_hooks'
import { DESKTOP_RELEASE_MIRROR, isDesktopReleaseAsset, parseGitHubReleaseAsset, releasePathOnMirror } from './release-downloads.mjs'
import { classifyUpdateError } from './update-diagnostics.mjs'

const PROBE_BYTES = 64 * 1024
const DESKTOP_RELEASE_MIRROR_HOST = new URL(DESKTOP_RELEASE_MIRROR).hostname

// Built-in first-party Cloudflare R2/Workers release mirror. In mainland China
// `auto` probes both sources and prefers this mirror when healthy and faster,
// keeping GitHub official first elsewhere and as the automatic fallback on
// 429, unavailability, or transfer errors. Administrators may override or
// disable mirrors via DSH_DESKTOP_UPDATE_MIRRORS=off.
export const DEFAULT_UPDATE_MIRRORS = Object.freeze([
  Object.freeze({
    id: DESKTOP_RELEASE_MIRROR_HOST,
    label: `CDN 加速 ${DESKTOP_RELEASE_MIRROR_HOST}`,
    prefix: DESKTOP_RELEASE_MIRROR,
    mode: 'release-path',
  }),
])

export const OFFICIAL_UPDATE_SOURCE = Object.freeze({
  id: 'github',
  label: 'GitHub 官方',
  prefix: undefined,
})

// All routes share the publisher metadata and the local download environment.
// Checksum failures can still be specific to the bytes served by one source.
const SOURCE_INDEPENDENT_FAILURES = new Set(['disk_full', 'permission', 'file_busy', 'cancelled', 'metadata', 'signature'])

function isSourceIndependentFailure(error) {
  if (typeof error?.path === 'string' && typeof error.syscall === 'string') return true
  if (error?.name === 'AbortError' || error?.constructor?.name === 'CancellationError') return true
  const { code, status, statusCode } = error ?? {}
  return SOURCE_INDEPENDENT_FAILURES.has(classifyUpdateError({ code, status, statusCode }).error_type)
}

export const UPDATE_DOWNLOAD_ROUTES = Object.freeze(['auto', 'cdn', 'github'])
export const DEFAULT_UPDATE_DOWNLOAD_ROUTE = 'auto'
const UPDATE_DOWNLOAD_ROUTE_SET = new Set(UPDATE_DOWNLOAD_ROUTES)
const CHINA_TIMEZONES = new Set(['Asia/Shanghai', 'Asia/Chongqing', 'Asia/Harbin', 'Asia/Urumqi', 'PRC'])

export function parseUpdateDownloadRoute(value) {
  const candidate = typeof value === 'string' ? value.trim().toLowerCase() : ''
  return UPDATE_DOWNLOAD_ROUTE_SET.has(candidate) ? candidate : undefined
}

export function normalizeUpdateDownloadRoute(value, fallback = DEFAULT_UPDATE_DOWNLOAD_ROUTE) {
  return parseUpdateDownloadRoute(value) ?? parseUpdateDownloadRoute(fallback) ?? DEFAULT_UPDATE_DOWNLOAD_ROUTE
}

export function assertUpdateDownloadRoute(value) {
  const route = parseUpdateDownloadRoute(value)
  if (route === undefined) {
    throw new TypeError(`invalid update download route: ${JSON.stringify(value)}`)
  }
  return route
}

export function detectChinaRegion({ timeZone, locale } = {}) {
  try {
    const resolved = Intl.DateTimeFormat().resolvedOptions()
    const tz = typeof timeZone === 'string' ? timeZone : resolved.timeZone
    if (typeof tz === 'string' && CHINA_TIMEZONES.has(tz)) return true
    const loc = typeof locale === 'string' ? locale : resolved.locale
    if (typeof loc === 'string' && /^zh(?:[-_](?:hans[-_])?cn)\b/iu.test(loc)) return true
  } catch {
    // Fall back safely when Intl options are unavailable.
  }
  return false
}

function normalizedMirror(value) {
  try {
    const url = new URL(value)
    if (url.protocol !== 'https:' || url.username || url.password) return undefined
    url.hash = ''
    url.search = ''
    if (!url.pathname.endsWith('/')) url.pathname += '/'
    if (/\/releases\/$/iu.test(url.pathname)) {
      return Object.freeze({
        id: url.hostname,
        label: `CDN 加速 ${url.hostname}`,
        prefix: url.href,
        mode: 'release-path',
      })
    }
    return Object.freeze({
      id: url.hostname,
      label: `备用线路 ${url.hostname}`,
      prefix: url.href,
    })
  } catch {
    return undefined
  }
}

export function parseUpdateMirrors(value, defaults = DEFAULT_UPDATE_MIRRORS) {
  if (value == null || String(value).trim() === '') return [...defaults]
  const setting = String(value).trim().toLowerCase()
  if (setting === 'off' || setting === 'official' || setting === 'none') return []
  const seen = new Set()
  return String(value)
    .split(/[;,\s]+/)
    .map(normalizedMirror)
    .filter((mirror) => {
      if (!mirror || seen.has(mirror.prefix)) return false
      seen.add(mirror.prefix)
      return true
    })
}

export function rewriteGitHubReleaseUrl(value, source) {
  const original = new URL(value)
  if (!source?.prefix) return original
  const asset = parseGitHubReleaseAsset(original)
  if (!asset || (source.prefix === DESKTOP_RELEASE_MIRROR && !isDesktopReleaseAsset(asset))) return original
  if (source.mode === 'release-path' || /\/releases\/$/iu.test(source.prefix)) {
    return releasePathOnMirror(asset, source.prefix)
  }
  return new URL(`${source.prefix}${original.href}`)
}

function isHtmlResponse(response) {
  const contentType = response?.headers?.get?.('content-type') || ''
  return /(?:text\/html|application\/xhtml\+xml)/i.test(contentType)
}

export async function probeUpdateSource(url, {
  fetchFn = globalThis.fetch,
  timeoutMs = 3_000,
  now = () => performance.now(),
  signal,
} = {}) {
  signal?.throwIfAborted()
  const startedAt = now()
  const elapsed = () => Math.max(0, now() - startedAt)
  const timeout = new AbortController()
  const probeSignal = signal ? AbortSignal.any([signal, timeout.signal]) : timeout.signal
  const timeoutError = new Error('update source probe timed out')
  let reader
  const checkDeadline = () => {
    const milliseconds = elapsed()
    if (milliseconds >= timeoutMs) timeout.abort(timeoutError)
    probeSignal.throwIfAborted()
    return milliseconds
  }
  const cancelReader = () => {
    if (!reader) return
    const current = reader
    reader = undefined
    try {
      void Promise.resolve(current.cancel?.()).catch(() => {})
    } catch {
      // Response cleanup does not determine source health.
    }
  }
  const readSample = async () => {
    if (typeof fetchFn !== 'function') throw new Error('update source probe is unavailable')
    const response = await fetchFn(url, {
      method: 'GET',
      headers: {
        Accept: 'application/octet-stream',
        Range: `bytes=0-${PROBE_BYTES - 1}`,
      },
      redirect: 'follow',
      cache: 'no-store',
      signal: probeSignal,
    })
    const stream = response?.body?.getReader?.()
    reader = stream
    let observedAt = checkDeadline()
    if (!response?.ok || ![200, 206].includes(response.status) || isHtmlResponse(response)) {
      throw new Error(`unexpected probe response ${response?.status || 'unknown'}`)
    }
    let received = 0
    while (stream && received < PROBE_BYTES) {
      const chunk = await stream.read()
      observedAt = checkDeadline()
      if (chunk.done) break
      received += chunk.value?.byteLength || 0
    }
    if (received === 0) throw new Error('update source probe returned no bytes')
    return observedAt
  }
  const cancellation = Promise.withResolvers()
  const abortProbe = () => cancellation.reject(probeSignal.reason)
  probeSignal.addEventListener('abort', abortProbe, { once: true })
  const timer = setTimeout(() => timeout.abort(timeoutError), timeoutMs)
  timer.unref?.()
  try {
    const elapsedMs = await Promise.race([readSample().finally(cancelReader), cancellation.promise])
    return { ok: true, elapsedMs }
  } catch (error) {
    signal?.throwIfAborted()
    return {
      ok: false,
      elapsedMs: elapsed(),
      error: error instanceof Error ? error.message : String(error),
    }
  } finally {
    clearTimeout(timer)
    probeSignal.removeEventListener('abort', abortProbe)
    // A stalled read may still be pending. A response that arrives later
    // is released by readSample's own cleanup path.
    cancelReader()
  }
}

export async function rankUpdateSources({
  officialUrl,
  mirrors,
  probe,
  route = DEFAULT_UPDATE_DOWNLOAD_ROUTE,
  preferCdn = false,
  signal,
}) {
  signal?.throwIfAborted()
  const normalizedRoute = normalizeUpdateDownloadRoute(route)
  const officialAsset = new URL(officialUrl)
  const candidates = [{ ...OFFICIAL_UPDATE_SOURCE, url: officialAsset }]
  const seen = new Set([officialAsset.href])
  if (normalizedRoute !== 'github') {
    for (const source of mirrors) {
      const url = rewriteGitHubReleaseUrl(officialAsset, source)
      if (seen.has(url.href)) continue
      seen.add(url.href)
      candidates.push({ ...source, url })
    }
  }
  const results = await Promise.all(candidates.map(async (source, index) => {
    try {
      signal?.throwIfAborted()
      const result = await probe(source.url.href, source, signal)
      return { ...source, probe: result, index }
    } catch (error) {
      signal?.throwIfAborted()
      return {
        ...source,
        probe: { ok: false, elapsedMs: Number.POSITIVE_INFINITY, error: String(error) },
        index,
      }
    }
  }))
  signal?.throwIfAborted()
  const [official, ...fallbacks] = results
  fallbacks.sort((left, right) => {
    if (left.probe.ok !== right.probe.ok) return left.probe.ok ? -1 : 1
    if (left.probe.ok && left.probe.elapsedMs !== right.probe.elapsedMs) {
      return left.probe.elapsedMs - right.probe.elapsedMs
    }
    return left.index - right.index
  })
  const healthyFallbacks = fallbacks.filter((item) => item.probe.ok)
  const failedFallbacks = fallbacks.filter((item) => !item.probe.ok)
  if (normalizedRoute === 'cdn' && healthyFallbacks.length > 0) {
    return [...healthyFallbacks, official, ...failedFallbacks]
  }
  if (normalizedRoute === 'auto' && preferCdn && healthyFallbacks.length > 0) {
    if (!official.probe.ok || healthyFallbacks[0].probe.elapsedMs < official.probe.elapsedMs) {
      return [...healthyFallbacks, official, ...failedFallbacks]
    }
  }
  return [official, ...fallbacks]
}

function rewriteResolvedFiles(files, source) {
  return files.map((file) => ({
    ...file,
    url: rewriteGitHubReleaseUrl(file.url, source),
    ...(file.packageInfo ? {
      packageInfo: {
        ...file.packageInfo,
        path: rewriteGitHubReleaseUrl(file.packageInfo.path, source).href,
      },
    } : {}),
  }))
}

export class UpdateDownloadRouter {
  constructor({
    updater,
    mirrors = DEFAULT_UPDATE_MIRRORS,
    probe = (url, _source, signal) => probeUpdateSource(url, { signal }),
    getDownloadRoute = () => DEFAULT_UPDATE_DOWNLOAD_ROUTE,
    preferCdn = () => detectChinaRegion(),
  }) {
    this.updater = updater
    this.mirrors = mirrors
    this.probe = probe
    this.getDownloadRoute = getDownloadRoute
    this.preferCdn = preferCdn
  }

  async downloadUpdate(info, { onSource = () => {}, onRetry = () => {}, signal } = {}) {
    signal?.throwIfAborted()
    const route = normalizeUpdateDownloadRoute(this.getDownloadRoute())
    const provider = this.updater?.updateInfoAndProvider?.provider
    const ownResolveFiles = provider?.resolveFiles
    const resolveOfficialFiles = typeof ownResolveFiles === 'function' ? ownResolveFiles.bind(provider) : undefined
    const officialAsset = route !== 'github' && this.mirrors.length > 0
      ? resolveOfficialFiles?.(info).find((file) => parseGitHubReleaseAsset(file.url))
      : undefined
    if (!officialAsset) {
      onSource({ ...OFFICIAL_UPDATE_SOURCE, attempt: 1, total: 1 })
      signal?.throwIfAborted()
      return this.updater.downloadUpdate()
    }

    const hadOwnResolveFiles = Object.hasOwn(provider, 'resolveFiles')
    const sources = await rankUpdateSources({
      officialUrl: officialAsset.url,
      mirrors: this.mirrors,
      probe: this.probe,
      route,
      preferCdn: Boolean(this.preferCdn()),
      signal,
    })
    signal?.throwIfAborted()
    try {
      for (const [index, source] of sources.entries()) {
        signal?.throwIfAborted()
        provider.resolveFiles = (nextInfo) => rewriteResolvedFiles(resolveOfficialFiles(nextInfo), source)
        onSource({ ...source, attempt: index + 1, total: sources.length })
        signal?.throwIfAborted()
        try {
          return await this.updater.downloadUpdate()
        } catch (error) {
          signal?.throwIfAborted()
          if (index === sources.length - 1 || isSourceIndependentFailure(error)) throw error
          onRetry(error)
        }
      }
      throw new Error('no update download source')
    } finally {
      if (hadOwnResolveFiles) provider.resolveFiles = ownResolveFiles
      else delete provider.resolveFiles
    }
  }
}
