import { randomUUID } from 'node:crypto'
import { runOrderedFileTransaction, writePrivateJson } from './atomic-write-adapter.mjs'
import { readJsonIfPresent } from './read-file-if-present.mjs'
import { DEFAULT_UPDATE_CHANNEL, UPDATE_CHANNELS } from './release-channel-contract.mjs'
import { isUpdateAttemptId, isUpdateFailureType } from './update-diagnostics.mjs'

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
    lastFailureType: isUpdateFailureType(value?.lastFailureType) ? value.lastFailureType : null,
    lastDeferralReason: value?.lastDeferralReason === 'offline' ? 'offline' : null,
  }
}

function safeUpdateChannel(channel) {
  return CHANNELS.has(channel) ? channel : DEFAULT_UPDATE_CHANNEL
}

function channelRecord(value, channel) {
  const record = value?.schemaVersion === 2
    ? value.channels?.[channel]
    : value?.schemaVersion === 1 && value.channel === channel ? value : undefined
  const cadence = cadenceFields(record)
  const attempt = record?.attempt
  if (!isUpdateAttemptId(attempt?.id)) return cadence
  const { id, phase } = attempt
  if (phase === 'pending') {
    const settledCheckAt = timestamp(attempt.settledCheckAt)
    if (settledCheckAt !== undefined) return { ...cadence, nextAutomaticCheckAt: settledCheckAt, attempt: { id, phase } }
  }
  if (phase === 'settled' || phase === 'abandoned') return { ...cadence, attempt: { id, phase } }
  return cadence
}

function effectiveCadence(record) {
  const cadence = cadenceFields(record)
  const reservedUntil = record.attempt?.phase === 'pending' && cadence.lastAttemptAt !== null
    ? timestamp(cadence.lastAttemptAt + UPDATE_CHECK_SUCCESS_INTERVAL_MS) ?? 0 : 0
  return { ...cadence, nextAutomaticCheckAt: Math.max(cadence.nextAutomaticCheckAt, reservedUntil) }
}

function fileChannelRecord(record) {
  const attempt = record.attempt?.phase === 'pending'
    ? { ...record.attempt, settledCheckAt: timestamp(record.nextAutomaticCheckAt) ?? 0 }
    : record.attempt
  // Original v2 readers still see the effective deadline in its established field.
  return { ...effectiveCadence(record), attempt }
}

function projectChannelRecord(record, channel) {
  // Keep the existing per-channel view while storing both channels together.
  return Object.freeze({ schemaVersion: 1, channel, ...effectiveCadence(record) })
}

export function normalizeUpdateCheckState(value, channel = DEFAULT_UPDATE_CHANNEL) {
  const safeChannel = safeUpdateChannel(channel)
  return projectChannelRecord(channelRecord(value, safeChannel), safeChannel)
}

function backoffFor(errorType, consecutiveFailures) {
  const schedule = ['network', 'timeout', 'cancelled'].includes(errorType)
    ? NETWORK_BACKOFF_MS
    : ['http', 'rate_limit', 'metadata', 'checksum', 'signature', 'unknown'].includes(errorType)
      ? SERVICE_BACKOFF_MS
      : LOCAL_BACKOFF_MS
  return schedule[Math.min(Math.max(1, consecutiveFailures), schedule.length) - 1]
}

async function readCadence(path, { tolerateReadErrors = false } = {}) {
  try {
    return await readJsonIfPresent(path)
  } catch (error) {
    if (tolerateReadErrors || error instanceof SyntaxError) return undefined
    throw error
  }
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
  }

  async load(channel = DEFAULT_UPDATE_CHANNEL) {
    return normalizeUpdateCheckState(await readCadence(this.path, { tolerateReadErrors: true }), channel)
  }

  async shouldCheck(channel = DEFAULT_UPDATE_CHANNEL) {
    const state = await this.load(channel)
    return this.now() >= state.nextAutomaticCheckAt
  }

  recordAttempt(channel = DEFAULT_UPDATE_CHANNEL, attemptId = randomUUID()) {
    if (!isUpdateAttemptId(attemptId)) throw new TypeError('invalid update attempt id')
    return this.#update(channel, (state, now) => ({
      ...state,
      lastAttemptAt: now,
      attempt: { id: attemptId, phase: 'pending' },
      lastDeferralReason: null,
    }))
  }

  abandonAttempt(channel, attemptId) {
    return this.#update(channel, state => state.attempt?.phase === 'pending' && state.attempt.id === attemptId
      ? { ...state, attempt: { id: attemptId, phase: 'abandoned' } }
      : state)
  }

  recordSuccess(channel = DEFAULT_UPDATE_CHANNEL, attemptId) {
    return this.#settle(channel, attemptId, (state, now) => ({
      ...state,
      consecutiveFailures: 0,
      lastSuccessAt: now,
      nextAutomaticCheckAt: now + UPDATE_CHECK_SUCCESS_INTERVAL_MS,
      lastFailureType: null,
      lastDeferralReason: null,
    }))
  }

  recordFailure(channel = DEFAULT_UPDATE_CHANNEL, errorType = 'unknown', attemptId) {
    const safeType = isUpdateFailureType(errorType) ? errorType : 'unknown'
    return this.#settle(channel, attemptId, (state, now) => {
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

  #settle(channel, attemptId, transform) {
    if (attemptId !== undefined && !isUpdateAttemptId(attemptId)) throw new TypeError('invalid update attempt id')
    return this.#update(channel, (state, now) => {
      const owner = state.attempt
      if (attemptId !== undefined && (owner?.id !== attemptId || owner.phase === 'abandoned')) return state
      const id = attemptId ?? owner?.id
      return { ...transform(state, now), attempt: id ? { id, phase: 'settled' } : undefined }
    })
  }

  #update(channel, transform) {
    const safeChannel = safeUpdateChannel(channel)
    return runOrderedFileTransaction(this.path, async path => {
      const raw = await readCadence(path)
      const current = channelRecord(raw, safeChannel)
      const next = transform(current, this.now())
      if (next !== current) {
        const channels = Object.fromEntries(UPDATE_CHANNELS.map(candidate => [
          candidate,
          fileChannelRecord(candidate === safeChannel ? next : channelRecord(raw, candidate)),
        ]))
        await writePrivateJson(path, { schemaVersion: 2, channels })
      }
      return projectChannelRecord(next, safeChannel)
    }, { dirMode: 0o700 })
  }
}
