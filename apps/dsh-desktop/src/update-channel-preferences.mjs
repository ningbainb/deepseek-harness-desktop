import { mkdir, readFile } from 'node:fs/promises'
import { dirname } from 'node:path'

import { withFileLock, writeJsonAtomic } from './atomic-write-adapter.mjs'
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

function preferencesFrom(raw, exists) {
  const channel = parseUpdateChannel(raw?.channel)
  return Object.freeze({
    channel: channel ?? DEFAULT_UPDATE_CHANNEL,
    downloadRoute: normalizeUpdateDownloadRoute(raw?.downloadRoute, DEFAULT_UPDATE_DOWNLOAD_ROUTE),
    exists,
    valid: channel !== undefined,
  })
}

/**
 * Desktop-owned update channel state. This isolated document avoids granting
 * renderer pages access to general preferences and keeps missing 2.x state on
 * the Stable channel by default.
 */
export class DesktopUpdateChannelStore {
  #writeQueue = Promise.resolve()
  #onCommit
  #onLockCleanupError
  #confirmBeta
  #withLock

  constructor(path, { onCommit, onLockCleanupError, confirmBeta, withLock = withFileLock } = {}) {
    if (typeof path !== 'string' || path.length === 0) {
      throw new TypeError('update channel preferences path is required')
    }
    this.path = path
    this.#onCommit = onCommit
    this.#onLockCleanupError = onLockCleanupError
    this.#confirmBeta = confirmBeta
    this.#withLock = withLock
  }

  /**
   * Keep the absence of a preference distinct from malformed historic state.
   * A prerelease installer may seed Beta on a truly fresh install, while every
   * existing or damaged preference stays conservatively on Stable.
   */
  async #read({ tolerateReadErrors = false } = {}) {
    try {
      return { raw: JSON.parse(await readFile(this.path, 'utf8')), exists: true }
    } catch (error) {
      if (error?.code === 'ENOENT') return { exists: false }
      if (tolerateReadErrors || error instanceof SyntaxError) return { exists: true }
      throw error
    }
  }

  async loadPreferences() {
    const { raw, exists } = await this.#read({ tolerateReadErrors: true })
    return preferencesFrom(raw, exists)
  }

  async loadState() {
    const { channel, exists, valid } = await this.loadPreferences()
    return Object.freeze({ channel, exists, valid })
  }

  async load() {
    return (await this.loadState()).channel
  }

  async loadDownloadRoute() {
    return (await this.loadPreferences()).downloadRoute
  }

  #commit(change, { onlyIfMissing = false } = {}) {
    const operation = this.#writeQueue.then(async () => {
      await mkdir(dirname(this.path), { recursive: true })
      const requireConfirmation = !onlyIfMissing && change.channel === 'beta' && this.#confirmBeta
      const write = async (approved) => {
        let committed
        try {
          return await this.#withLock(this.path, async () => {
            const { raw, exists } = await this.#read()
            if (onlyIfMissing && exists) return preferencesFrom(raw, exists)
            const currentChannel = normalizeUpdateChannelPreference(raw).channel
            if (requireConfirmation && currentChannel === 'stable' && !approved) return undefined
            const channel = change.channel ?? currentChannel
            const downloadRoute = change.downloadRoute ?? parseUpdateDownloadRoute(raw?.downloadRoute)
            const document = { schemaVersion: 1, channel, ...(downloadRoute ? { downloadRoute } : {}) }
            await writeJsonAtomic(this.path, document, { mode: 0o600 })
            committed = preferencesFrom(document, true)
            return committed
          })
        } catch (error) {
          if (!committed) throw error
          // Lock cleanup can fail after the settings file has been replaced.
          this.#onLockCleanupError?.(error)
          return committed
        }
      }
      let next = await write(false)
      if (!next) {
        // Keep the request in order, but let other processes release or acquire
        // the file lock while the user is interacting with the native dialog.
        if (await this.#confirmBeta({ from: 'stable', to: 'beta' }) !== true) return this.loadPreferences()
        next = await write(true)
      }
      this.#onCommit?.(next)
      return next
    })
    this.#writeQueue = operation.catch(() => {})
    return operation
  }

  save(channel) {
    return this.#commit({ channel: assertUpdateChannel(channel) }).then(next => next.channel)
  }

  seedIfMissing(channel) {
    return this.#commit({ channel: assertUpdateChannel(channel) }, { onlyIfMissing: true })
  }

  saveDownloadRoute(route) {
    return this.#commit({ downloadRoute: assertUpdateDownloadRoute(route) }).then(next => next.downloadRoute)
  }
}
