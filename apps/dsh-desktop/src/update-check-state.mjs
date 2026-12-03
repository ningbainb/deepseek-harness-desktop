import { mkdir, readFile } from 'node:fs/promises'
import { dirname } from 'node:path'

import { withFileLock, writePrivateJson } from './atomic-write-adapter.mjs'
import { DEFAULT_UPDATE_CHANNEL, UPDATE_CHANNELS } from './release-channel-contract.mjs'

export const UPDATE_CHECK_SUCCESS_INTERVAL_MS = 6 * 60 * 60 * 1000
export const UPDATE_CHECK_OFFLINE_RETRY_MS = 60 * 60 * 1000

const NETWORK_BACKOFF_MS = Object.freeze([
  60 * 60 * 1000,
  3 * 60 * 60 * 1000,
  6 * 60 * 60 * 1000,
  12 * 60 * 60 * 1000,
  24 * 60 * 60 * 1000,
])
const SERVICE_BACKOFF_MS = Object.freeze([
  6 * 60 * 60 * 1000,
  12 * 60 * 60 * 1000,
  24 * 60 * 60 * 1000,
])
const LOCAL_BACKOFF_MS = Object.freeze([24 * 60 * 60 * 1000])
const CHANNELS = new Set(UPDATE_CHANNELS)
const FAILURE_TYPES = new Set([
  'network',
  'timeout',
  'http',
  'rate_limit',
  'metadata',
  'checksum',
  'signature',
  'permission',
  'file_busy',
  'disk_full',
  'prepare_timeout',
  'launch_timeout',
  'cancelled',
  'unknown',
])

function timestamp(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : undefined
}

function cadenceFields(value) {
  const failures = Number.isSafeInteger(value?.consecutiveFailures)
    ? Math.max(0, Math.min(100, value.consecutiveFailures))
    : 0
  return {
    consecutiveFailures: failures,
    lastAttemptAt: timestamp(value?.lastAttemptAt) ?? null,
    lastSuccessAt: timestamp(value?.lastSuccessAt) ?? null,
    nextAutomaticCheckAt: timestamp(value?.nextAutomaticCheckAt) ?? 0,
    lastFailureType: FAILURE_TYPES.has(value?.lastFailureType) ? value.lastFailureType : null,
    lastDeferralReason: value?.lastDeferralReason === 'offline' ? 'offline' : null,
  }
}

export function normalizeUpdateCheckState(value, channel = DEFAULT_UPDATE_CHANNEL) {
  const safeChannel = CHANNELS.has(channel) ? channel : DEFAULT_UPDATE_CHANNEL
  const record = value?.schemaVersion === 2
    ? value.channels?.[safeChannel]
    : value?.schemaVersion === 1 && value.channel === safeChannel ? value : undefined
  // Keep the existing per-channel view while storing both channels together.
  return Object.freeze({
    schemaVersion: 1,
    channel: safeChannel,
    ...cadenceFields(record),
  })
}

function backoffFor(errorType, consecutiveFailures) {
  const schedule = ['network', 'timeout', 'cancelled'].includes(errorType)
    ? NETWORK_BACKOFF_MS
    : ['http', 'rate_limit', 'metadata', 'checksum', 'signature', 'unknown'].includes(errorType)
      ? SERVICE_BACKOFF_MS
      : LOCAL_BACKOFF_MS
  return schedule[Math.min(Math.max(1, consecutiveFailures), schedule.length) - 1]
}

/**
 * Desktop-owned automatic update cadence. The file contains only bounded
 * timestamps and fixed error categories per release channel. Manual checks are
 * deliberately handled by the controller and never blocked by this store.
 */
export class DesktopUpdateCheckStore {
  constructor({ path, now = Date.now, random = Math.random } = {}) {
    if (typeof path !== 'string' || path.length === 0) throw new TypeError('update check state path is required')
    if (typeof now !== 'function') throw new TypeError('update check clock is required')
    if (typeof random !== 'function') throw new TypeError('update check random source is required')
    this.path = path
    this.now = now
    this.random = random
    this.writeQueue = Promise.resolve()
  }

  async #read({ tolerateReadErrors = false } = {}) {
    try {
      return JSON.parse(await readFile(this.path, 'utf8'))
    } catch (error) {
      if (tolerateReadErrors || error?.code === 'ENOENT' || error instanceof SyntaxError) return undefined
      throw error
    }
  }

  async load(channel = DEFAULT_UPDATE_CHANNEL) {
    return normalizeUpdateCheckState(await this.#read({ tolerateReadErrors: true }), channel)
  }

  async shouldCheck(channel = DEFAULT_UPDATE_CHANNEL) {
    const state = await this.load(channel)
    return this.now() >= state.nextAutomaticCheckAt
  }

  recordAttempt(channel = DEFAULT_UPDATE_CHANNEL) {
    return this.#update(channel, (state, now) => ({
      ...state,
      lastAttemptAt: now,
      nextAutomaticCheckAt: now + UPDATE_CHECK_SUCCESS_INTERVAL_MS,
      lastDeferralReason: null,
    }))
  }

  recordSuccess(channel = DEFAULT_UPDATE_CHANNEL) {
    return this.#update(channel, (state, now) => ({
      ...state,
      consecutiveFailures: 0,
      lastSuccessAt: now,
      nextAutomaticCheckAt: now + UPDATE_CHECK_SUCCESS_INTERVAL_MS,
      lastFailureType: null,
      lastDeferralReason: null,
    }))
  }

  recordFailure(channel = DEFAULT_UPDATE_CHANNEL, errorType = 'unknown') {
    const safeType = FAILURE_TYPES.has(errorType) ? errorType : 'unknown'
    return this.#update(channel, (state, now) => {
      const consecutiveFailures = Math.min(100, state.consecutiveFailures + 1)
      const base = backoffFor(safeType, consecutiveFailures)
      const jitter = Math.floor(base * 0.15 * Math.max(0, Math.min(1, Number(this.random()) || 0)))
      return {
        ...state,
        consecutiveFailures,
        nextAutomaticCheckAt: now + base + jitter,
        lastFailureType: safeType,
        lastDeferralReason: null,
      }
    })
  }

  deferOffline(channel = DEFAULT_UPDATE_CHANNEL) {
    return this.#update(channel, (state, now) => ({
      ...state,
      nextAutomaticCheckAt: Math.max(state.nextAutomaticCheckAt, now + UPDATE_CHECK_OFFLINE_RETRY_MS),
      lastDeferralReason: 'offline',
    }))
  }

  #update(channel, transform) {
    const safeChannel = CHANNELS.has(channel) ? channel : DEFAULT_UPDATE_CHANNEL
    const operation = this.writeQueue.then(async () => {
      await mkdir(dirname(this.path), { recursive: true, mode: 0o700 })
      return withFileLock(this.path, async () => {
        const raw = await this.#read()
        const current = normalizeUpdateCheckState(raw, safeChannel)
        const next = normalizeUpdateCheckState(transform(current, this.now()), safeChannel)
        const channels = Object.fromEntries(UPDATE_CHANNELS.map(candidate => [
          candidate,
          cadenceFields(candidate === safeChannel ? next : normalizeUpdateCheckState(raw, candidate)),
        ]))
        await writePrivateJson(this.path, { schemaVersion: 2, channels })
        return next
      })
    })
    this.writeQueue = operation.catch(() => {})
    return operation
  }
}
