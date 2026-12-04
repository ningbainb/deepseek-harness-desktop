import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import semver from 'semver'

import { runBestEffort } from '../best-effort-events.mjs'
import { PROBE_PROXY_AUTH_REQUIRED } from '../network-proxy.mjs'

export const COMMUNITY_MARKET_URL = 'https://awesome-dsh-plugin.com/plugins.json'
/**
 * dshmarket consumes this public registry for discovery. Desktop exposes that
 * compatible catalog in its own Dock while retaining Desktop-owned staging,
 * approval, and rollback for every mutation.
 */
export const DSHMARKET_CATALOG_BRIDGE = Object.freeze({
  provider: 'dshmarket',
  catalog: 'awesome-dsh-plugin',
  installation: 'desktop-managed',
})

const DEFAULT_TIMEOUT_MS = 20_000
const DEFAULT_CACHE_TTL_MS = 5 * 60_000
const DEFAULT_MAX_BYTES = 24_000_000
const MAX_PLUGINS = 20_000
const MAX_NAME_LENGTH = 200
const MAX_OWNER_LENGTH = 100
const MAX_CATEGORY_LENGTH = 80
const MAX_DESCRIPTION_LENGTH = 600
const MAX_URL_LENGTH = 2_048

const NPM_NAME_PATTERN = /^(?:@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*$/u
const CATEGORY_PATTERN = /^[a-z0-9][a-z0-9._-]*$/u
const GITHUB_REPOSITORY_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u
const SAFE_PATH_SEGMENT_PATTERN = /^[A-Za-z0-9._~-]+$/u
const OPAQUE_ID_PATTERN = /^[A-Za-z0-9_-]{20}$/u
const RETIRED_MARKET_PACKAGES = new Set(['dshmarket'])
const IM_CONNECT = '@michengai/dsh-im-connect'
const DESKTOP_INDEX = new URL('../../runtime-support/community-plugin-index.json', import.meta.url)

function boundedString(value, maxLength) {
  if (typeof value !== 'string') return undefined
  const result = value.trim()
  if (result.length === 0 || result.length > maxLength) return undefined
  return result
}

function boundedInteger(value) {
  if (!Number.isSafeInteger(value) || value < 0) return undefined
  return value
}

function parseGithubRepository(value) {
  const url = boundedString(value, MAX_URL_LENGTH)
  if (url === undefined) return undefined

  let parsed
  try {
    parsed = new URL(url)
  } catch {
    return undefined
  }
  if (parsed.protocol !== 'https:' || parsed.hostname !== 'github.com' || parsed.search || parsed.hash) {
    return undefined
  }

  const segments = parsed.pathname.split('/').filter(Boolean)
  if (segments.length < 2) return undefined
  const repositoryName = segments[1].replace(/\.git$/u, '')
  const repository = `${segments[0]}/${repositoryName}`
  if (!GITHUB_REPOSITORY_PATTERN.test(repository)) return undefined

  if (segments.length === 2) return { repository, subpath: undefined, url }
  if (segments.length < 5 || segments[2] !== 'tree') return undefined
  const subpathSegments = segments.slice(4)
  if (subpathSegments.length === 0 || subpathSegments.some((segment) => !SAFE_PATH_SEGMENT_PATTERN.test(segment))) {
    return undefined
  }
  return { repository, subpath: `/${subpathSegments.join('/')}`, url }
}

function displayName(name) {
  const compoundLeaf = name.split('#').at(-1)?.split('/').filter(Boolean).at(-1)
  return boundedString(compoundLeaf, MAX_NAME_LENGTH) ?? name
}

function description(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return Object.freeze({})
  const result = {}
  const zh = boundedString(value.zh, MAX_DESCRIPTION_LENGTH)
  const en = boundedString(value.en, MAX_DESCRIPTION_LENGTH)
  if (zh !== undefined) result.zh = zh
  if (en !== undefined) result.en = en
  return Object.freeze(result)
}

function opaqueId(entry) {
  return createHash('sha256')
    .update(`${entry.name}\0${entry.npm ?? ''}\0${entry.url ?? ''}`)
    .digest('base64url')
    .slice(0, 20)
}

function projectPlugin(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined
  const name = boundedString(value.name, MAX_NAME_LENGTH)
  if (name === undefined) return undefined

  const npm = boundedString(value.npm, MAX_NAME_LENGTH)
  if (RETIRED_MARKET_PACKAGES.has(name.toLowerCase()) || RETIRED_MARKET_PACKAGES.has(npm?.toLowerCase())) {
    return undefined
  }
  const github = parseGithubRepository(value.url)
  let sourceKind
  let installSpec
  if (npm !== undefined && NPM_NAME_PATTERN.test(npm)) {
    sourceKind = 'npm'
    installSpec = npm
  } else if (github !== undefined) {
    sourceKind = 'github'
    installSpec = `github:${github.repository}${github.subpath === undefined ? '' : `#path:${github.subpath}`}`
  } else {
    return undefined
  }

  const categoryValue = boundedString(value.category, MAX_CATEGORY_LENGTH)
  const category = categoryValue !== undefined && CATEGORY_PATTERN.test(categoryValue)
    ? categoryValue
    : 'other'
  const owner = boundedString(value.owner, MAX_OWNER_LENGTH)
  const added = boundedString(value.added, 32)
  const replacement = boundedString(value.replacement, MAX_NAME_LENGTH)
  const entry = {
    name,
    npm: npm !== undefined && NPM_NAME_PATTERN.test(npm) ? npm : undefined,
    url: github?.url,
  }

  return Object.freeze({
    id: opaqueId(entry),
    name,
    displayName: displayName(name),
    owner,
    repository: github?.repository,
    npm: entry.npm,
    category,
    description: description(value.description),
    stars: boundedInteger(value.stars),
    downloads: boundedInteger(value.downloads),
    added,
    deprecated: value.deprecated === true,
    replacement,
    sourceKind,
    verification: sourceKind === 'npm' ? 'registry' : 'required',
    installSpec,
  })
}

function categoryLabel(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return Object.freeze({})
  const result = {}
  const zh = boundedString(value.zh, MAX_CATEGORY_LENGTH)
  const en = boundedString(value.en, MAX_CATEGORY_LENGTH)
  if (zh !== undefined) result.zh = zh
  if (en !== undefined) result.en = en
  return Object.freeze(result)
}

function readImConnectTrial() {
  const index = JSON.parse(readFileSync(DESKTOP_INDEX, 'utf8'))
  const row = index.plugins.find((plugin) => plugin.name === IM_CONNECT)
  const releases = row?.versions ?? []
  const [release] = releases
  if (releases.length !== 1 || !semver.valid(release.version) || release.source.type !== 'npm') {
    throw new Error('desktop IM Connect trial must pin a single npm version')
  }
  const plugin = projectPlugin({
    name: row.name,
    npm: row.name,
    url: row.repository.url,
    owner: row.author,
    category: row.metadata.category,
    description: row.description,
    added: new Date(release.publishTimestamp * 1000).toISOString().slice(0, 10),
  })
  return {
    plugin: Object.freeze({
      ...plugin,
      displayName: row.title.zh,
      installSpec: `${row.name}@${release.version}`,
    }),
    label: index.metadata.categories[plugin.category].title,
  }
}

function projectCatalog(value, { plugin: pinnedTrial, label: trialLabel }) {
  if (value === null || typeof value !== 'object' || Array.isArray(value) || !Array.isArray(value.plugins)) {
    throw new TypeError('community market catalog shape is invalid')
  }

  const plugins = []
  const installById = new Map()
  const trialRepository = pinnedTrial.repository.toLowerCase()
  let upstreamTrial
  for (const candidate of value.plugins.slice(0, MAX_PLUGINS)) {
    const plugin = projectPlugin(candidate)
    if (plugin === undefined || installById.has(plugin.id)) continue
    if (plugin.npm === pinnedTrial.npm || plugin.repository?.toLowerCase() === trialRepository) {
      if (upstreamTrial === undefined || plugin.npm === pinnedTrial.npm) upstreamTrial = plugin
      continue
    }
    plugins.push(plugin)
    installById.set(plugin.id, plugin)
  }
  if (plugins.length === 0 && upstreamTrial === undefined) throw new TypeError('community market catalog contains no installable plugins')
  const trial = Object.freeze({ ...pinnedTrial, stars: upstreamTrial?.stars, downloads: upstreamTrial?.downloads })
  plugins.push(trial)
  installById.set(trial.id, trial)

  const categorySource = value.categories !== null && typeof value.categories === 'object' && !Array.isArray(value.categories)
    ? value.categories
    : {}
  const categoryIds = new Set(plugins.map((plugin) => plugin.category))
  const categories = [...categoryIds]
    .sort((left, right) => left.localeCompare(right, 'en'))
    .map((id) => Object.freeze({
      id,
      label: categoryLabel(categorySource[id] ?? (id === trial.category ? trialLabel : undefined)),
    }))

  const publicCatalog = Object.freeze({
    source: 'community',
    updated: boundedString(value.updated, 32),
    count: plugins.length,
    bridge: DSHMARKET_CATALOG_BRIDGE,
    categories: Object.freeze(categories),
    plugins: Object.freeze(plugins),
  })
  return { publicCatalog, installById }
}

function responseHeader(response, name) {
  const value = response.headers?.get?.(name)
  return boundedString(value, 512)
}

function catalogUnavailable(error, signal) {
  if (signal.aborted) return new Error('community market catalog unavailable: timeout')
  if (error?.code === PROBE_PROXY_AUTH_REQUIRED ||
      error instanceof Error && /^net::ERR_(?:PROXY_\w+|TUNNEL_CONNECTION_FAILED)$/u.test(error.message)) {
    return new Error('community market catalog unavailable: proxy')
  }
  return new Error('community market catalog unavailable: network')
}

async function readCatalogBytes(response, maxBytes, signal) {
  const announcedLength = Number(responseHeader(response, 'content-length'))
  if (Number.isFinite(announcedLength) && announcedLength > maxBytes) {
    void response.body?.cancel().catch(() => {})
    throw new Error('community market catalog response is too large')
  }

  const chunks = []
  let length = 0
  try {
    for await (const chunk of response.body ?? []) {
      length += chunk.byteLength
      if (length > maxBytes) break
      chunks.push(chunk)
    }
  } catch (error) {
    throw catalogUnavailable(error, signal)
  }
  if (length > maxBytes) throw new Error('community market catalog response is too large')
  return Buffer.concat(chunks, length)
}

export function createCommunityMarketService({
  fetch: fetchImpl = globalThis.fetch,
  catalogUrl = COMMUNITY_MARKET_URL,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  cacheTtlMs = DEFAULT_CACHE_TTL_MS,
  maxBytes = DEFAULT_MAX_BYTES,
  now = Date.now,
} = {}) {
  if (typeof fetchImpl !== 'function') throw new TypeError('community market fetch implementation is required')
  if (catalogUrl !== COMMUNITY_MARKET_URL) throw new TypeError('community market URL is fixed')
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0) throw new TypeError('community market timeout is invalid')
  if (!Number.isSafeInteger(cacheTtlMs) || cacheTtlMs < 0 || cacheTtlMs > 60 * 60_000) {
    throw new TypeError('community market cache TTL is invalid')
  }
  if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0) throw new TypeError('community market size limit is invalid')
  if (typeof now !== 'function') throw new TypeError('community market clock is invalid')

  let served
  let inFlight
  let trial
  const verificationById = new Map()
  const getTrial = () => (trial ??= readImConnectTrial())

  function presentCatalog(catalog) {
    if (verificationById.size === 0) return catalog
    return Object.freeze({
      ...catalog,
      plugins: Object.freeze(catalog.plugins.map((plugin) => {
        const verification = verificationById.get(plugin.id)
        return verification === undefined ? plugin : Object.freeze({ ...plugin, ...verification })
      })),
    })
  }

  function listAvailable() {
    if (served !== undefined) {
      return Object.freeze({ ...presentCatalog(served.publicCatalog), source: 'cache' })
    }
    const { plugin, label } = getTrial()
    return Object.freeze({
      source: 'curated',
      count: 1,
      bridge: DSHMARKET_CATALOG_BRIDGE,
      categories: Object.freeze([Object.freeze({ id: plugin.category, label: categoryLabel(label) })]),
      plugins: Object.freeze([plugin]),
    })
  }

  async function fetchCatalog() {
    const headers = { accept: 'application/json' }
    if (served?.etag !== undefined) headers['if-none-match'] = served.etag
    else if (served?.lastModified !== undefined) headers['if-modified-since'] = served.lastModified

    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    timer.unref?.()
    let response
    let bytes
    try {
      try {
        response = await fetchImpl(catalogUrl, {
          method: 'GET',
          headers,
          redirect: 'error',
          signal: controller.signal,
        })
      } catch (error) {
        throw catalogUnavailable(error, controller.signal)
      }
      if (response.status !== 304) {
        if (!response.ok) {
          runBestEffort(() => response.body?.cancel())
          throw new Error(`community market catalog request failed with HTTP ${response.status}`)
        }
        bytes = await readCatalogBytes(response, maxBytes, controller.signal)
      }
    } finally {
      clearTimeout(timer)
    }

    if (response.status === 304) {
      if (served === undefined) throw new Error('community market catalog returned 304 without cached data')
      served.servedAt = now()
      return presentCatalog(served.publicCatalog)
    }

    let parsed
    try {
      parsed = JSON.parse(new TextDecoder().decode(bytes))
    } catch {
      throw new TypeError('community market catalog JSON is invalid')
    }

    const projected = projectCatalog(parsed, getTrial())
    served = {
      ...projected,
      etag: responseHeader(response, 'etag'),
      lastModified: responseHeader(response, 'last-modified'),
      servedAt: now(),
    }
    return presentCatalog(served.publicCatalog)
  }

  function list({ force = false } = {}) {
    if (typeof force !== 'boolean') throw new TypeError('community market force flag is invalid')
    if (!force && served !== undefined && now() - served.servedAt <= cacheTtlMs) {
      return Promise.resolve(presentCatalog(served.publicCatalog))
    }
    if (inFlight !== undefined) return inFlight
    inFlight = fetchCatalog().finally(() => { inFlight = undefined })
    return inFlight
  }

  async function resolveInstall(id) {
    return (await resolveInstallEntry(id)).installSpec
  }

  async function resolveInstallEntry(id) {
    if (typeof id !== 'string' || !OPAQUE_ID_PATTERN.test(id)) {
      throw new TypeError('invalid community market plugin identifier')
    }
    const { plugin: curated } = getTrial()
    if (served === undefined && curated.id !== id) await list()
    const plugin = served?.installById.get(id) ?? (curated.id === id ? curated : undefined)
    if (plugin === undefined) throw new TypeError('invalid community market plugin identifier')
    return Object.freeze({
      id: plugin.id,
      name: plugin.npm ?? plugin.name,
      sourceKind: plugin.sourceKind,
      installSpec: plugin.installSpec,
    })
  }

  function recordVerification(id, { verification, failureCategory } = {}) {
    if (typeof id !== 'string' || !OPAQUE_ID_PATTERN.test(id) || served?.installById.has(id) !== true) {
      throw new TypeError('invalid community market plugin identifier')
    }
    if (!['required', 'passed', 'incompatible', 'failed'].includes(verification)) {
      throw new TypeError('invalid community market verification state')
    }
    verificationById.set(id, Object.freeze({
      verification,
      ...(typeof failureCategory === 'string' ? { failureCategory } : {}),
    }))
    return verificationById.get(id)
  }

  return Object.freeze({ list, listAvailable, resolveInstall, resolveInstallEntry, recordVerification })
}
