import semver from 'semver'

import { discardResponseBody, readBoundedResponseBytes } from '../bounded-response-body.mjs'
import { packagePathSegments } from '../profile.mjs'

export const NPM_REGISTRY_ORIGIN = 'https://registry.npmjs.org'
const REGISTRY_VERSION_PATTERN = /^[0-9a-z][0-9a-z._+~-]*$/iu
const MAX_MANIFEST_BYTES = 4 * 1024 * 1024
const MAX_CACHED_MANIFESTS = 128
const MAX_CACHED_MANIFEST_BYTES = 16 * 1024 * 1024

function parseManifest(bytes) {
  return JSON.parse(new TextDecoder().decode(bytes))
}

export function registryManifestUrl(name, version = 'latest') {
  packagePathSegments(name)
  if (typeof version !== 'string' || !REGISTRY_VERSION_PATTERN.test(version)) {
    throw new TypeError(`invalid package version: ${JSON.stringify(version)}`)
  }
  return `${NPM_REGISTRY_ORIGIN}/${encodeURIComponent(name)}/${encodeURIComponent(version)}`
}

export class PluginRegistry {
  #cache = new Map()
  #cachedBytes = 0
  #cacheExpiry
  #inFlight = new Map()

  constructor({
    fetchImpl = fetch,
    timeoutMs = 6_000,
    cacheTtlMs = 5 * 60_000,
    concurrency = 8,
    maxBytes = MAX_MANIFEST_BYTES,
    cacheMaxEntries = MAX_CACHED_MANIFESTS,
    cacheMaxBytes = MAX_CACHED_MANIFEST_BYTES,
    now = Date.now,
    schedule = setTimeout,
    cancelSchedule = clearTimeout,
  } = {}) {
    if (typeof fetchImpl !== 'function') throw new TypeError('registry fetch implementation is required')
    if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 60_000) {
      throw new TypeError('registry timeout must be between 1 and 60000ms')
    }
    if (!Number.isInteger(cacheTtlMs) || cacheTtlMs < 0 || cacheTtlMs > 60 * 60_000) {
      throw new TypeError('registry cache TTL is invalid')
    }
    if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 8) {
      throw new TypeError('registry concurrency must be between 1 and 8')
    }
    if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) throw new TypeError('registry manifest size limit is invalid')
    if (!Number.isSafeInteger(cacheMaxEntries) || cacheMaxEntries < 1
      || !Number.isSafeInteger(cacheMaxBytes) || cacheMaxBytes < 1) throw new TypeError('registry cache budget is invalid')
    this.fetchImpl = fetchImpl
    this.timeoutMs = timeoutMs
    this.cacheTtlMs = cacheTtlMs
    this.concurrency = concurrency
    this.maxBytes = maxBytes
    this.cacheMaxEntries = cacheMaxEntries
    this.cacheMaxBytes = cacheMaxBytes
    this.now = now
    this.schedule = schedule
    this.cancelSchedule = cancelSchedule
  }

  fetchManifest(name, version = 'latest') {
    const url = registryManifestUrl(name, version)
    const key = `${name}@${version}`
    const cached = this.#cache.get(key)
    if (cached) {
      const now = this.now()
      if (cached.expiresAt >= now) {
        this.#cache.delete(key)
        this.#cache.set(key, cached)
        return Promise.resolve(Object.freeze(parseManifest(cached.bytes)))
      }
      this.#expireCache(now)
      this.#scheduleCacheExpiry(now)
    }
    const pending = this.#inFlight.get(key)
    if (pending) return pending.then(({ bytes }) => Object.freeze(parseManifest(bytes)))
    const operation = Promise.resolve().then(() => this.#fetch({ key, name, url }))
      .finally(() => this.#inFlight.delete(key))
    this.#inFlight.set(key, operation)
    return operation.then(({ manifest }) => manifest)
  }

  #removeCached(key, entry) {
    this.#cache.delete(key)
    this.#cachedBytes -= entry.bytes.byteLength
  }

  #expireCache(now) {
    for (const [key, entry] of this.#cache) {
      if (entry.expiresAt < now) this.#removeCached(key, entry)
    }
  }

  #scheduleCacheExpiry(now) {
    let earliest = Infinity
    for (const { expiresAt } of this.#cache.values()) earliest = Math.min(earliest, expiresAt)
    if (this.#cacheExpiry?.expiresAt === earliest) return
    if (this.#cacheExpiry) this.cancelSchedule(this.#cacheExpiry.timer)
    this.#cacheExpiry = undefined
    if (earliest === Infinity) return

    const expiry = { expiresAt: earliest }
    this.#cacheExpiry = expiry
    expiry.timer = this.schedule(() => {
      if (this.#cacheExpiry !== expiry) return
      this.#cacheExpiry = undefined
      const expiredAt = this.now()
      this.#expireCache(expiredAt)
      this.#scheduleCacheExpiry(expiredAt)
    }, Math.max(1, earliest - now + 1))
    expiry.timer?.unref?.()
  }

  #remember(key, bytes) {
    if (bytes.byteLength > this.cacheMaxBytes) return
    const now = this.now()
    this.#expireCache(now)
    if (this.#cache.has(key)) this.#removeCached(key, this.#cache.get(key))
    while (this.#cache.size >= this.cacheMaxEntries || this.#cachedBytes + bytes.byteLength > this.cacheMaxBytes) {
      const [oldestKey, oldest] = this.#cache.entries().next().value
      this.#removeCached(oldestKey, oldest)
    }
    this.#cache.set(key, { bytes: Buffer.from(bytes), expiresAt: now + this.cacheTtlMs })
    this.#cachedBytes += bytes.byteLength
    this.#scheduleCacheExpiry(now)
  }

  async #fetch({ key, name, url }) {
    const controller = new AbortController()
    const timer = this.schedule(() => controller.abort(), this.timeoutMs)
    try {
      const response = await this.fetchImpl(url, {
        headers: { accept: 'application/json' },
        signal: controller.signal,
      })
      if (!response?.ok) {
        discardResponseBody(response)
        throw new Error(`registry request failed with HTTP ${String(response?.status ?? 'unknown')}`)
      }
      const bytes = await readBoundedResponseBytes(response, { maxBytes: this.maxBytes, signal: controller.signal })
      const manifest = parseManifest(bytes)
      if (manifest === null || typeof manifest !== 'object' || Array.isArray(manifest)) {
        throw new Error('registry returned an invalid package manifest')
      }
      if (manifest.name !== name) throw new Error('registry package identity does not match the request')
      if (typeof manifest.version !== 'string' || semver.valid(manifest.version) === null) {
        throw new Error('registry returned an invalid package version')
      }
      this.#remember(key, bytes)
      return { bytes, manifest: Object.freeze(manifest) }
    } finally {
      this.cancelSchedule(timer)
    }
  }

  async check(names) {
    if (!Array.isArray(names)) throw new TypeError('registry package names must be an array')
    const results = new Array(names.length)
    let cursor = 0
    const worker = async () => {
      for (;;) {
        const index = cursor
        cursor += 1
        if (index >= names.length) return
        const name = names[index]
        try {
          results[index] = { name, manifest: await this.fetchManifest(name) }
        } catch {
          results[index] = { name, error: 'unavailable' }
        }
      }
    }
    await Promise.all(Array.from(
      { length: Math.min(this.concurrency, names.length) },
      () => worker(),
    ))
    return results
  }
}
