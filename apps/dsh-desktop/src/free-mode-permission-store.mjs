import { randomUUID } from 'node:crypto'
import { isAbsolute } from 'node:path'

import { runOrderedFileOperation, withWritableFileLock, writePrivateJson } from './atomic-write-adapter.mjs'
import {
  authorizeFreeModeFullPermission,
  issueFreeModeFullPermissionGrant,
  restoreFreeModeFullPermissionGrant,
  revokeFreeModeFullPermissionGrant,
  serializeFreeModeFullPermissionGrant,
} from './free-mode-permission-contract.mjs'
import { readJsonIfPresent } from './read-file-if-present.mjs'

export const FREE_MODE_PERMISSION_STORE_SCHEMA_VERSION = 1

const PERSISTED_TRUST_SCOPES = new Set(['content', 'source'])

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function assertPath(value) {
  if (typeof value !== 'string' || !isAbsolute(value)) {
    throw new TypeError('free-mode permission store path must be absolute')
  }
  return value
}

function normalizeSnapshot(value) {
  if (!isRecord(value) || value.schemaVersion !== FREE_MODE_PERMISSION_STORE_SCHEMA_VERSION || !Array.isArray(value.grants)) {
    throw new TypeError('free-mode permission store is invalid')
  }
  const grants = value.grants.map((serialized) => {
    const grant = restoreFreeModeFullPermissionGrant(serialized)
    if (!PERSISTED_TRUST_SCOPES.has(grant.trustScope)) {
      throw new TypeError('free-mode permission store cannot persist once grants')
    }
    return grant
  })
  const ids = new Set()
  for (const grant of grants) {
    if (ids.has(grant.grantId)) throw new TypeError('free-mode permission store has duplicate grants')
    ids.add(grant.grantId)
  }
  return grants
}

function publicGrant(grant) {
  return Object.freeze({
    grantId: grant.grantId,
    trustScope: grant.trustScope,
    source: Object.freeze({
      id: grant.source.id,
      contentSha256: grant.source.contentSha256,
    }),
    approvedAt: grant.approval.approvedAt,
    active: grant.state === 'active',
  })
}

async function readPersistentGrants(path) {
  let value
  try {
    value = await readJsonIfPresent(path)
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error
    throw new Error('free-mode permission store is not valid JSON', { cause: error })
  }
  const grants = value === undefined ? [] : normalizeSnapshot(value)
  return new Map(grants.map(grant => [grant.grantId, grant]))
}

function byGrantId(left, right) {
  return left.grantId.localeCompare(right.grantId)
}

/**
 * Main-process persistence for explicitly approved full-user permissions.
 * Renderer data can request an approval flow, but only the caller that owns a
 * native confirmation can supply the approval object to this store.
 */
export class FreeModePermissionStore {
  #persistedGrants = new Map()
  #sessionGrants = new Map()

  constructor({ path, idFactory = randomUUID } = {}) {
    if (typeof idFactory !== 'function') throw new TypeError('free-mode permission store idFactory must be a function')
    this.path = assertPath(path)
    this.idFactory = idFactory
  }

  #withSnapshot(perform) {
    return runOrderedFileOperation(this.path, async path => {
      this.#persistedGrants = await readPersistentGrants(path)
      return perform()
    })
  }

  #changePersistedGrants(path, change) {
    return withWritableFileLock(path, async absolute => {
      const current = await readPersistentGrants(absolute)
      this.#persistedGrants = current
      const next = new Map(current)
      const { result, changed } = change(next)
      if (changed) {
        const grants = [...next.values()].sort(byGrantId).map(serializeFreeModeFullPermissionGrant)
        await writePrivateJson(absolute, { schemaVersion: FREE_MODE_PERMISSION_STORE_SCHEMA_VERSION, grants })
        this.#persistedGrants = next
      }
      return result
    }, { dirMode: 0o700 })
  }

  #grants() {
    const session = [...this.#sessionGrants.values()].filter(grant => !this.#persistedGrants.has(grant.grantId))
    return [...this.#persistedGrants.values(), ...session]
  }

  #addGrant(target, grant) {
    if (this.#persistedGrants.has(grant.grantId) || this.#sessionGrants.has(grant.grantId)) {
      throw new TypeError('free-mode permission grant ID already exists')
    }
    target.set(grant.grantId, grant)
    return publicGrant(grant)
  }

  load() {
    return this.#withSnapshot(() => this.list())
  }

  list() {
    return Object.freeze(this.#grants().sort(byGrantId).map(publicGrant))
  }

  async approve({ grantId, trustScope, source, sessionId, approval } = {}) {
    const grant = issueFreeModeFullPermissionGrant({
      grantId: grantId ?? this.idFactory(),
      trustScope,
      source,
      sessionId,
      approval,
    })
    if (grant.trustScope === 'once') return this.#withSnapshot(() => this.#addGrant(this.#sessionGrants, grant))
    return runOrderedFileOperation(this.path, path =>
      this.#changePersistedGrants(path, grants => ({ result: this.#addGrant(grants, grant), changed: true })))
  }

  authorize({ source, sessionId } = {}) {
    return this.#withSnapshot(() => {
      const grants = this.#grants()
        .filter((grant) => grant.state === 'active')
        .sort((left, right) => left.trustScope.localeCompare(right.trustScope) || byGrantId(left, right))
      for (const grant of grants) {
        const decision = authorizeFreeModeFullPermission({ grant, source, sessionId })
        if (decision.allowed) return decision
      }
      return Object.freeze({ allowed: false, reason: 'approval-required', permission: 'none' })
    })
  }

  revoke(grantId, { revokedAt = new Date().toISOString() } = {}) {
    return runOrderedFileOperation(this.path, path => {
      const sessionGrant = this.#sessionGrants.get(grantId)
      if (sessionGrant !== undefined && !this.#persistedGrants.has(grantId)) {
        if (sessionGrant.state === 'revoked') return false
        this.#sessionGrants.set(grantId, revokeFreeModeFullPermissionGrant(sessionGrant, { revokedAt }))
        return true
      }
      return this.#changePersistedGrants(path, grants => {
        const grant = grants.get(grantId)
        if (grant === undefined || grant.state === 'revoked') return { result: false }
        grants.set(grantId, revokeFreeModeFullPermissionGrant(grant, { revokedAt }))
        return { result: true, changed: true }
      })
    })
  }

  revokePersistentGrants({ revokedAt = new Date().toISOString() } = {}) {
    return runOrderedFileOperation(this.path, path => this.#changePersistedGrants(path, grants => {
      let revoked = 0
      for (const [grantId, grant] of grants) {
        if (grant.state !== 'active') continue
        grants.set(grantId, revokeFreeModeFullPermissionGrant(grant, { revokedAt }))
        revoked += 1
      }
      return { result: revoked, changed: revoked > 0 }
    }))
  }

  clearSession(sessionId) {
    return runOrderedFileOperation(this.path, () => {
      let removed = 0
      for (const [grantId, grant] of this.#sessionGrants) {
        if (grant.sessionId !== sessionId) continue
        this.#sessionGrants.delete(grantId)
        removed += 1
      }
      return removed
    })
  }
}

/** Convert a private external-source descriptor to the contract's opaque source. */
export function freeModePermissionSourceFromDescriptor(descriptor) {
  if (descriptor === null || typeof descriptor !== 'object') {
    throw new TypeError('external plugin descriptor is required')
  }
  if (typeof descriptor.sourceId !== 'string' || typeof descriptor.contentFingerprint !== 'string') {
    throw new TypeError('external plugin descriptor is invalid')
  }
  const contentSha256 = descriptor.contentFingerprint.startsWith('sha256:')
    ? descriptor.contentFingerprint.slice('sha256:'.length)
    : descriptor.contentFingerprint
  return Object.freeze({ id: descriptor.sourceId, contentSha256 })
}
