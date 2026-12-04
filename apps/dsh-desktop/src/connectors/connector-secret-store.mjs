import { rm } from 'node:fs/promises'

import { isPlainRecord } from '../plain-record.mjs'
import { readFileIfPresent } from '../read-file-if-present.mjs'
import { decryptSafeStorageEnvelope, runSafeStorageTransaction, writeSafeStorageEnvelope } from '../safe-storage-envelope.mjs'

const SAFE_SEGMENT_PATTERN = /^[a-zA-Z0-9._-]{1,64}$/u

export class ConnectorSecretStoreError extends Error {
  constructor(code, message) {
    super(message)
    this.name = 'ConnectorSecretStoreError'
    this.code = code
  }
}

function assertSegment(value, label) {
  if (typeof value !== 'string' || !SAFE_SEGMENT_PATTERN.test(value) || value === '.' || value === '..') {
    throw new ConnectorSecretStoreError('INVALID_IDENTIFIER', `${label} is invalid`)
  }
  return value
}

function normalizeSecretsMap(secrets) {
  if (secrets === null || typeof secrets !== 'object' || Array.isArray(secrets)) {
    throw new ConnectorSecretStoreError('INVALID_SECRETS', 'secrets must be a plain object')
  }
  const normalized = Object.create(null)
  for (const [key, value] of Object.entries(secrets)) {
    assertSegment(key, 'secret field key')
    if (typeof value !== 'string') {
      throw new ConnectorSecretStoreError('INVALID_SECRETS', `secret field "${key}" must be a string`)
    }
    if (value.length > 0) normalized[key] = value
  }
  return normalized
}

function profilesForMutation(records, connectorId) {
  const profiles = records[connectorId]
  if (profiles !== undefined && !isPlainRecord(profiles)) {
    throw new ConnectorSecretStoreError('CORRUPTED_STORE', 'connector secret store is invalid')
  }
  return profiles
}

function removeProfile(records, connectorId, profileId) {
  const profiles = profilesForMutation(records, connectorId)
  if (!profiles || !Object.hasOwn(profiles, profileId)) return false
  delete profiles[profileId]
  if (Object.keys(profiles).length === 0) delete records[connectorId]
  return true
}

export function redactSecretValues(text, secrets) {
  let output = String(text ?? '')
  if (!secrets || typeof secrets !== 'object') return output
  const values = Object.values(secrets)
    .filter(value => typeof value === 'string' && value.length > 0)
    .sort((left, right) => right.length - left.length)
  for (const secret of values) {
    output = output.split(secret).join('[REDACTED]')
  }
  return output
}

export class ConnectorSecretStore {
  constructor({ path, safeStorage }) {
    if (typeof path !== 'string' || path.trim().length === 0) {
      throw new TypeError('credential store path is required')
    }
    if (!safeStorage) {
      throw new TypeError('safeStorage is required')
    }
    this.path = path
    this.safeStorage = safeStorage
  }

  #assertEncryptionAvailable() {
    if (!this.safeStorage.isEncryptionAvailable()) {
      throw new ConnectorSecretStoreError(
        'ENCRYPTION_UNAVAILABLE',
        'operating-system credential encryption is unavailable',
      )
    }
  }

  async #readAll(path = this.path) {
    const content = await readFileIfPresent(path, 'utf8')
    if (content === undefined) return {}
    this.#assertEncryptionAvailable()
    try {
      const parsed = JSON.parse(decryptSafeStorageEnvelope(this.safeStorage, content))
      if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('corrupted secret payload')
      }
      return parsed
    } catch {
      throw new ConnectorSecretStoreError('CORRUPTED_STORE', 'connector secret store is invalid')
    }
  }

  #updateRecords(mutate) {
    return runSafeStorageTransaction(this.path, async path => {
      const records = Object.assign(Object.create(null), await this.#readAll(path))
      if (!mutate(records)) return false
      this.#assertEncryptionAvailable()
      if (Object.keys(records).length === 0) await rm(path, { force: true })
      else await writeSafeStorageEnvelope(path, this.safeStorage, JSON.stringify(records))
      return true
    })
  }

  async getProfileSecrets(connectorId, profileId = 'default') {
    const cid = assertSegment(connectorId, 'connectorId')
    const pid = assertSegment(profileId, 'profileId')
    const all = await this.#readAll()
    const profiles = Object.hasOwn(all, cid) ? all[cid] : undefined
    const profile = profiles && Object.hasOwn(profiles, pid) ? profiles[pid] : undefined
    if (!profile || typeof profile !== 'object' || Array.isArray(profile)) return undefined
    return { ...profile }
  }

  async hasSecrets(connectorId, profileId = 'default') {
    const secrets = await this.getProfileSecrets(connectorId, profileId)
    return secrets !== undefined && Object.keys(secrets).length > 0
  }

  async listProfiles(connectorId) {
    const cid = assertSegment(connectorId, 'connectorId')
    const all = await this.#readAll()
    const entry = Object.hasOwn(all, cid) ? all[cid] : undefined
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return []
    return Object.keys(entry)
  }

  async setProfileSecrets(connectorId, profileId = 'default', secrets = {}) {
    const cid = assertSegment(connectorId, 'connectorId')
    const pid = assertSegment(profileId, 'profileId')
    const normalized = normalizeSecretsMap(secrets)
    await this.#updateRecords(records => {
      if (Object.keys(normalized).length === 0) removeProfile(records, cid, pid)
      else records[cid] = { ...profilesForMutation(records, cid), [pid]: normalized }
      return true
    })
    return { ...normalized }
  }

  async deleteProfileSecrets(connectorId, profileId = 'default') {
    const cid = assertSegment(connectorId, 'connectorId')
    const pid = assertSegment(profileId, 'profileId')
    return this.#updateRecords(records => removeProfile(records, cid, pid))
  }

  async deleteConnectorSecrets(connectorId) {
    const cid = assertSegment(connectorId, 'connectorId')
    return this.#updateRecords(records => Object.hasOwn(records, cid) && delete records[cid])
  }

  async clearAll() {
    await runSafeStorageTransaction(this.path, path => rm(path, { force: true }))
  }
}
