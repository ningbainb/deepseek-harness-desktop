import { createHash } from 'node:crypto'
import { readdir, stat } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { runOrderedFileOperation, runOrderedFileTransaction, writeJsonAtomic } from './atomic-write-adapter.mjs'
import { immutableSnapshot } from './immutable-snapshot.mjs'
import { readFileIfPresent, readJsonIfPresent } from './read-file-if-present.mjs'

const FINGERPRINT_PATTERN = /^[a-f0-9]{64}$/u
const SAFE_NAME_PATTERN = /^[a-zA-Z0-9@._/+:-]{1,128}$/u
const SAFE_CODE_PATTERN = /^[A-Z0-9_-]{1,64}$/u
const TERMINAL_STATES = new Set(['applied', 'rolled-back', 'exhausted'])
const MAX_STALE_LOCK_TTL_MS = 7 * 24 * 60 * 60 * 1000

function defaultIsProcessAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    // A live process owned by another user surfaces as EPERM on Windows.
    return error?.code === 'EPERM'
  }
}
const TRANSITIONS = new Map([
  ['created', new Set(['claimed'])],
  ['claimed', new Set(['running', 'exhausted'])],
  ['running', new Set(['verified', 'applied', 'rolled-back', 'exhausted'])],
  ['verified', new Set(['applied', 'rolled-back', 'exhausted'])],
])

function sha256(value) {
  return createHash('sha256').update(value).digest('hex')
}

function normalizedVersion(value, label) {
  if (typeof value !== 'string' || !/^[0-9A-Za-z][0-9A-Za-z.+-]{0,63}$/u.test(value)) {
    throw new TypeError(`${label} is invalid`)
  }
  return value
}

function normalizedPhase(value) {
  if (typeof value !== 'string' || !/^[a-z][a-z0-9-]{0,47}$/u.test(value)) {
    throw new TypeError('repair phase is invalid')
  }
  return value
}

function normalizedError(error) {
  const name = typeof error?.name === 'string' && /^[A-Za-z][A-Za-z0-9]{0,47}$/u.test(error.name)
    ? error.name
    : 'Error'
  const rawCode = typeof error?.code === 'string' ? error.code.toUpperCase() : undefined
  const code = rawCode !== undefined && SAFE_CODE_PATTERN.test(rawCode) ? rawCode : 'UNCLASSIFIED'
  return Object.freeze({ name, code })
}

function normalizedBundles(value) {
  if (!Array.isArray(value)) throw new TypeError('repair bundle summary must be an array')
  return value.map((bundle) => {
    if (bundle === null || typeof bundle !== 'object' || Array.isArray(bundle)) {
      throw new TypeError('repair bundle summary entry is invalid')
    }
    const name = typeof bundle.name === 'string' && bundle.name.length <= 214 ? bundle.name : 'unknown'
    const version = typeof bundle.version === 'string' && bundle.version.length <= 64 ? bundle.version : 'unknown'
    return `${name}\0${version}\0${bundle.enabled === false ? '0' : '1'}`
  }).sort()
}

function fingerprintEvidence(input) {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    throw new TypeError('repair incident input is invalid')
  }
  const bundles = normalizedBundles(input.bundles ?? [])
  return Object.freeze({
    desktopVersion: normalizedVersion(input.desktopVersion, 'Desktop version'),
    runtimeVersion: normalizedVersion(input.runtimeVersion, 'Runtime version'),
    phase: normalizedPhase(input.phase),
    error: normalizedError(input.error),
    bundleDigest: sha256(bundles.join('\n')),
    bundleCount: bundles.length,
  })
}

export function repairIncidentFingerprint(input) {
  return sha256(JSON.stringify(fingerprintEvidence(input)))
}

function assertFingerprint(value) {
  if (typeof value !== 'string' || !FINGERPRINT_PATTERN.test(value)) {
    throw new TypeError('repair incident fingerprint is invalid')
  }
  return value
}

function safeName(value, label) {
  if (typeof value !== 'string' || !SAFE_NAME_PATTERN.test(value) || value.includes('..')) {
    throw new TypeError(`${label} is invalid`)
  }
  return value
}

function safeRelativePath(value) {
  if (value === undefined) return undefined
  if (
    typeof value !== 'string'
    || value.length === 0
    || value.length > 320
    || value.includes('\\')
    || value.includes('\0')
    || isAbsolute(value)
    || value.split('/').some((part) => part === '' || part === '.' || part === '..')
  ) {
    throw new TypeError('repair action path is invalid')
  }
  return value
}

function assertIncident(value, fingerprint) {
  if (
    value === null
    || typeof value !== 'object'
    || Array.isArray(value)
    || value.schemaVersion !== 1
    || value.fingerprint !== fingerprint
    || !['created', 'claimed', 'running', 'verified', 'applied', 'rolled-back', 'exhausted'].includes(value.state)
    || (value.claimOwnerPid !== undefined && (!Number.isSafeInteger(value.claimOwnerPid) || value.claimOwnerPid <= 0))
    || !Array.isArray(value.history)
    || !Array.isArray(value.modelAttempts)
    || !Array.isArray(value.toolActions)
    || value.modelAttempts.length > 2
    || value.toolActions.length > 12
  ) {
    throw new Error('repair incident state is invalid')
  }
  const changedFiles = value.changedFiles ?? []
  const checks = value.checks ?? []
  if (!Array.isArray(changedFiles) || changedFiles.length > 4_096
    || changedFiles.some(path => safeRelativePath(path) === undefined)
    || !Array.isArray(checks) || checks.length > 64
    || checks.some(name => typeof name !== 'string' || !/^[a-z0-9][a-z0-9-]{0,79}$/u.test(name))) {
    throw new Error('repair incident verification summary is invalid')
  }
  return { ...value, changedFiles, checks }
}

function publicIncident({ claimOwnerPid, ...incident }) {
  return immutableSnapshot(incident)
}

function isUnstarted(incident) {
  return (incident.state === 'created' || incident.state === 'claimed')
    && incident.modelAttempts.length === 0 && incident.toolActions.length === 0
}

export class RepairIncidentStore {
  #pendingWrites = new Set()

  constructor({ userDataDir, now = Date.now, staleLockTtlMs = 15 * 60 * 1000, isProcessAlive = defaultIsProcessAlive } = {}) {
    if (typeof userDataDir !== 'string' || !isAbsolute(userDataDir)) {
      throw new TypeError('repair incident userDataDir must be absolute')
    }
    if (typeof now !== 'function') throw new TypeError('repair incident clock must be a function')
    if (!Number.isInteger(staleLockTtlMs) || staleLockTtlMs < 1 || staleLockTtlMs > MAX_STALE_LOCK_TTL_MS) {
      throw new TypeError('repair incident stale lock TTL must be between 1ms and 7 days')
    }
    if (typeof isProcessAlive !== 'function') {
      throw new TypeError('repair incident process liveness probe must be a function')
    }
    this.rootDir = join(userDataDir, 'repair-agent', 'incidents')
    this.now = now
    this.staleLockTtlMs = staleLockTtlMs
    this.isProcessAlive = isProcessAlive
  }

  #directory(fingerprint) {
    return join(this.rootDir, assertFingerprint(fingerprint))
  }

  incidentDirectory(fingerprint) {
    return this.#directory(fingerprint)
  }

  #path(fingerprint) {
    return join(this.#directory(fingerprint), 'incident.json')
  }

  #at() {
    return new Date(this.now()).toISOString()
  }

  async #read(path, fingerprint) {
    let value
    try {
      value = await readJsonIfPresent(path)
    } catch (error) {
      throw new Error('repair incident state is unreadable', { cause: error })
    }
    return value === undefined ? undefined : assertIncident(value, fingerprint)
  }

  async #write(path, value) {
    const incident = assertIncident(value, value.fingerprint)
    await writeJsonAtomic(path, incident, { mode: 0o600 })
    return publicIncident(incident)
  }

  #transaction(fingerprint, perform) {
    const pending = runOrderedFileTransaction(this.#path(fingerprint), perform)
    this.#pendingWrites.add(pending)
    return pending.finally(() => this.#pendingWrites.delete(pending))
  }

  /** Old builds wrote the owner separately. New claims publish it in the incident. */
  async #readLegacyClaim(fingerprint) {
    const lockPath = join(this.#directory(fingerprint), 'claim.lock')
    let raw
    try {
      raw = await readFileIfPresent(lockPath, 'utf8')
    } catch {
      return { recent: true }
    }
    if (raw === undefined) return { recent: false }
    let owner
    try {
      owner = JSON.parse(raw)
    } catch {
      owner = undefined
    }
    const pid = Number(owner?.pid)
    const startedAt = Number(owner?.startedAt)
    if (Number.isSafeInteger(pid) && pid > 0 && Number.isFinite(startedAt)) {
      return { pid, recent: this.now() - startedAt <= this.staleLockTtlMs }
    }
    try {
      return { recent: this.now() - (await stat(lockPath)).mtimeMs <= this.staleLockTtlMs }
    } catch (error) {
      return { recent: error?.code !== 'ENOENT' }
    }
  }

  #claimOwner(fingerprint, incident) {
    return incident?.claimOwnerPid !== undefined
      ? { pid: incident.claimOwnerPid, recent: true }
      : this.#readLegacyClaim(fingerprint)
  }

  async claim(input) {
    const evidence = fingerprintEvidence(input)
    const fingerprint = sha256(JSON.stringify(evidence))
    return this.#transaction(fingerprint, async path => {
      const existing = await this.#read(path, fingerprint)
      if (existing !== undefined && !isUnstarted(existing)) {
        return immutableSnapshot({ claimed: false, incident: publicIncident(existing) })
      }
      const owner = await this.#claimOwner(fingerprint, existing)
      const ownerActive = owner.pid === undefined
        ? owner.recent
        : this.isProcessAlive(owner.pid) && (existing !== undefined || owner.recent)
      if (ownerActive) {
        if (existing === undefined) throw new Error('repair incident claim is incomplete')
        return immutableSnapshot({ claimed: false, incident: publicIncident(existing) })
      }
      const at = this.#at()
      const createdAt = existing?.createdAt ?? at
      const incident = await this.#write(path, {
        schemaVersion: 1,
        fingerprint,
        ...evidence,
        state: 'claimed',
        claimOwnerPid: process.pid,
        createdAt,
        updatedAt: at,
        history: [
          { state: 'created', at: createdAt },
          { state: 'claimed', at },
        ],
        modelAttempts: [],
        toolActions: [],
        changedFiles: [],
        checks: [],
      })
      return immutableSnapshot({ claimed: true, incident })
    })
  }

  async inspect(fingerprint) {
    return runOrderedFileOperation(this.#path(fingerprint), async path => {
      const incident = await this.#read(path, fingerprint)
      return incident === undefined ? undefined : publicIncident(incident)
    })
  }

  async latest() {
    await Promise.allSettled(this.#pendingWrites)
    let entries
    try {
      entries = await readdir(this.rootDir, { withFileTypes: true })
    } catch (error) {
      if (error?.code === 'ENOENT') return undefined
      throw error
    }
    let latest
    for (const entry of entries) {
      if (!entry.isDirectory() || !FINGERPRINT_PATTERN.test(entry.name)) continue
      const incident = await this.inspect(entry.name)
      if (incident !== undefined && (!latest || incident.updatedAt.localeCompare(latest.updatedAt) > 0)) latest = incident
    }
    return latest
  }

  async #update(fingerprint, change) {
    return this.#transaction(fingerprint, async path => {
      const current = await this.#read(path, fingerprint)
      if (current === undefined) throw new Error('repair incident is missing')
      const owner = await this.#claimOwner(fingerprint, current)
      if (owner.pid === undefined ? owner.recent : owner.pid !== process.pid) {
        throw new Error('repair incident is owned by another process')
      }
      const next = change(current)
      return next === current ? publicIncident(current) : this.#write(path, next)
    })
  }

  #updateRunning(fingerprint, change) {
    return this.#update(fingerprint, current => {
      if (current.state !== 'running') throw new Error('repair incident is not running')
      return change(current)
    })
  }

  transition(fingerprint, state, detail) {
    return this.#update(fingerprint, current => {
      if (current.state === state) return current
      if (TERMINAL_STATES.has(current.state) || !TRANSITIONS.get(current.state)?.has(state)) {
        throw new Error(`repair incident cannot transition from ${current.state} to ${state}`)
      }
      const at = this.#at()
      const safeDetail = detail === undefined ? undefined : safeName(detail, 'repair transition detail')
      return {
        ...current,
        state,
        updatedAt: at,
        history: [...current.history, { state, at, ...(safeDetail === undefined ? {} : { detail: safeDetail }) }],
      }
    })
  }

  recordModelAttempt(fingerprint, attempt) {
    return this.#updateRunning(fingerprint, current => {
      if (current.modelAttempts.length >= 2) throw new Error('repair model attempt budget exhausted')
      const at = this.#at()
      return {
        ...current,
        updatedAt: at,
        modelAttempts: [...current.modelAttempts, {
          provider: safeName(attempt?.provider, 'repair provider'),
          model: safeName(attempt?.model, 'repair model'),
          outcome: safeName(attempt?.outcome, 'repair model outcome'),
          at,
        }],
      }
    })
  }

  recordToolAction(fingerprint, action) {
    return this.#updateRunning(fingerprint, current => {
      if (current.toolActions.length >= 12) throw new Error('repair tool action budget exhausted')
      const at = this.#at()
      const path = safeRelativePath(action?.path)
      return {
        ...current,
        updatedAt: at,
        toolActions: [...current.toolActions, {
          tool: safeName(action?.tool, 'repair tool'),
          outcome: safeName(action?.outcome, 'repair tool outcome'),
          ...(path === undefined ? {} : { path }),
          at,
        }],
      }
    })
  }

  recordVerification(fingerprint, { changedFiles = [], checks = [] } = {}) {
    return this.#updateRunning(fingerprint, current => {
      if (!Array.isArray(changedFiles) || changedFiles.length > 4_096
        || !Array.isArray(checks) || checks.length > 64) {
        throw new TypeError('repair verification summary exceeds its budget')
      }
      const safeFiles = [...new Set(changedFiles.map((path) => {
        const normalized = safeRelativePath(path)
        if (normalized === undefined) throw new TypeError('repair changed file path is invalid')
        return normalized
      }))]
        .toSorted((left, right) => left.localeCompare(right, 'en'))
      const safeChecks = [...new Set(checks.map((name) => {
        if (typeof name !== 'string' || !/^[a-z0-9][a-z0-9-]{0,79}$/u.test(name)) {
          throw new TypeError('repair check is invalid')
        }
        return name
      }))]
        .toSorted((left, right) => left.localeCompare(right, 'en'))
      const at = this.#at()
      return {
        ...current,
        updatedAt: at,
        changedFiles: safeFiles,
        checks: safeChecks,
      }
    })
  }
}
