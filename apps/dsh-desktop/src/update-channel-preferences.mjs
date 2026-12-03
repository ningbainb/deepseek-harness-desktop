import { writeFileAtomic } from './atomic-write-adapter.mjs'
import { readFile } from 'node:fs/promises'

import {
  DEFAULT_UPDATE_CHANNEL,
  normalizeUpdateChannel,
  parseUpdateChannel,
} from './release-channel.mjs'
import {
  DEFAULT_UPDATE_DOWNLOAD_ROUTE,
  assertUpdateDownloadRoute,
  normalizeUpdateDownloadRoute,
  parseUpdateDownloadRoute,
} from './update-mirrors.mjs'

/** Return the conservative Stable default for absent or malformed Desktop state. */
export function normalizeUpdateChannelPreference(input) {
  return Object.freeze({
    channel: normalizeUpdateChannel(input?.channel, DEFAULT_UPDATE_CHANNEL),
  })
}

/** Validate an explicit renderer request instead of silently changing it to Stable. */
export function assertUpdateChannel(value) {
  const channel = parseUpdateChannel(value)
  if (channel === undefined) {
    throw new TypeError(`invalid update channel: ${JSON.stringify(value)}`)
  }
  return channel
}

/**
 * Desktop-owned update channel state. This isolated document avoids granting
 * renderer pages access to general preferences and keeps missing 2.x state on
 * the Stable channel by default.
 */
export class DesktopUpdateChannelStore {
  constructor(path) {
    if (typeof path !== 'string' || path.length === 0) {
      throw new TypeError('update channel preferences path is required')
    }
    this.path = path
    this.writeQueue = Promise.resolve()
  }

  /**
   * Keep the absence of a preference distinct from malformed historic state.
   * A prerelease installer may seed Beta on a truly fresh install, while every
   * existing or damaged preference stays conservatively on Stable.
   */
  async loadState() {
    try {
      const raw = JSON.parse(await readFile(this.path, 'utf8'))
      const channel = parseUpdateChannel(raw?.channel)
      return Object.freeze({
        channel: channel ?? DEFAULT_UPDATE_CHANNEL,
        exists: true,
        valid: channel !== undefined,
      })
    } catch (error) {
      return Object.freeze({
        channel: DEFAULT_UPDATE_CHANNEL,
        exists: error?.code !== 'ENOENT',
        valid: false,
      })
    }
  }

  async load() {
    return (await this.loadState()).channel
  }

  async loadDownloadRoute() {
    try {
      const raw = JSON.parse(await readFile(this.path, 'utf8'))
      return normalizeUpdateDownloadRoute(raw?.downloadRoute, DEFAULT_UPDATE_DOWNLOAD_ROUTE)
    } catch {
      return DEFAULT_UPDATE_DOWNLOAD_ROUTE
    }
  }

  async #readExistingRaw() {
    try {
      const raw = JSON.parse(await readFile(this.path, 'utf8'))
      return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
    } catch {
      return {}
    }
  }

  save(channel) {
    const normalized = assertUpdateChannel(channel)
    const operation = this.writeQueue.then(async () => {
      const existing = await this.#readExistingRaw()
      const route = parseUpdateDownloadRoute(existing.downloadRoute)
      await writeFileAtomic(
        this.path,
        `${JSON.stringify({ schemaVersion: 1, channel: normalized, ...(route ? { downloadRoute: route } : {}) }, null, 2)}\n`,
        { mode: 0o600 },
      )
    })
    this.writeQueue = operation.catch(() => {})
    return operation.then(() => normalized)
  }

  saveDownloadRoute(route) {
    const normalized = assertUpdateDownloadRoute(route)
    const operation = this.writeQueue.then(async () => {
      const existing = await this.#readExistingRaw()
      const channel = normalizeUpdateChannelPreference(existing).channel
      await writeFileAtomic(
        this.path,
        `${JSON.stringify({ schemaVersion: 1, channel, downloadRoute: normalized }, null, 2)}\n`,
        { mode: 0o600 },
      )
    })
    this.writeQueue = operation.catch(() => {})
    return operation.then(() => normalized)
  }
}
