import { randomUUID } from 'node:crypto'
import { mkdir, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { withFileLock, writeFileAtomic, writeJsonAtomic } from './atomic-write-adapter.mjs'
import { captureMigrationBackup, readVerifiedMigrationBackup } from './desktop-migration-backup.mjs'
import { migrationJournalStates } from './desktop-migration-versions.mjs'
import { isPlainRecord } from './plain-record.mjs'
import { readJsonIfPresent } from './read-file-if-present.mjs'

export { DESKTOP_MIGRATION_STATES } from './desktop-migration-versions.mjs'

function assertExpectedMarker(current, expected, operation, allowFingerprintOnly = false) {
  if (!expected) return
  const fingerprintOnly = allowFingerprintOnly && Object.keys(expected).length === 1
    && Object.hasOwn(expected, 'sourceFingerprint')
  const matches = fingerprintOnly
    ? current?.state === 'PREPARED' && current.sourceFingerprint === expected.sourceFingerprint
    : isDeepStrictEqual(current, expected)
  if (!matches) {
    throw new Error(`Desktop migration journal changed before ${operation}`)
  }
}

export class DesktopMigrationJournal {
  #operation
  #states
  #name
  #writeOptions

  constructor({ dshHome, desktopVersion, migrationVersion, backupFiles, states = migrationJournalStates(migrationVersion), name, dirMode }) {
    if (typeof dshHome !== 'string' || dshHome.length === 0) throw new TypeError('dshHome is required')
    this.dshHome = dshHome
    this.desktopVersion = desktopVersion
    this.migrationVersion = migrationVersion
    this.backupFiles = backupFiles
    this.markerPath = join(dshHome, 'community', 'migrations', `${migrationVersion}.json`)
    this.#states = states
    this.#name = name
    this.#writeOptions = { mode: 0o600, dirMode }
  }

  async readMarker() {
    const marker = await readJsonIfPresent(this.markerPath)
    if (marker === undefined) return undefined
    if (!isPlainRecord(marker) || marker.migration !== this.migrationVersion || !this.#states.includes(marker.state)) {
      throw new Error(`${this.#name} migration marker is invalid`)
    }
    return marker
  }

  writeMarker(marker) {
    return writeJsonAtomic(this.markerPath, marker, this.#writeOptions)
  }

  captureBackup() {
    return captureMigrationBackup(this.dshHome, this.migrationVersion, this.backupFiles)
  }

  readBackup(marker) {
    return readVerifiedMigrationBackup(this.dshHome, this.migrationVersion, this.backupFiles, marker)
  }

  newMarker(metadata, preserved) {
    return {
      migration: this.migrationVersion,
      desktopVersion: this.desktopVersion,
      ...metadata,
      preserved,
      attemptId: randomUUID(),
      preparedAt: new Date().toISOString(),
    }
  }

  async #withJournalLock(operation) {
    await mkdir(dirname(this.markerPath), { recursive: true, mode: this.#writeOptions.dirMode })
    return withFileLock(this.markerPath, operation)
  }

  async prepare() {
    if (this.#operation !== undefined) return this.#operation
    this.#operation = this.#withJournalLock(async () => {
      const existing = await this.readMarker()
      if (existing?.state === 'COMMITTED' || existing?.state === 'PREPARED') {
        if (existing.state === 'PREPARED') await this.readBackup(existing)
        return Object.freeze({ ...existing })
      }
      const prepared = { ...await this.prepareMarker(existing), state: 'PREPARED' }
      await this.writeMarker(prepared)
      return Object.freeze(prepared)
    })
    try { return await this.#operation } finally { this.#operation = undefined }
  }

  #checkHealthCommit(marker, expected) {
    if (marker?.state === 'COMMITTED') {
      const { committedAt, ...prepared } = marker
      const original = { ...prepared, state: 'PREPARED' }
      assertExpectedMarker(original, expected, 'health commit')
      return original
    }
    assertExpectedMarker(marker, expected, 'health commit')
    if (marker?.state !== 'PREPARED') throw new Error(`${this.#name} migration is not prepared`)
    return marker
  }

  async prepareHealthCommit(expected) {
    const marker = await this.readMarker()
    const prepared = this.#checkHealthCommit(marker, expected)
    if (marker.state === 'PREPARED') await this.readBackup(marker)
    return () => this.#withJournalLock(async () => {
      const current = await this.readMarker()
      this.#checkHealthCommit(current, prepared)
      if (current.state === 'COMMITTED') return Object.freeze({ ...current })
      const committed = { ...current, state: 'COMMITTED', committedAt: new Date().toISOString() }
      await this.writeMarker(committed)
      return Object.freeze(committed)
    })
  }

  async commitHealthy(expected) {
    const commit = await this.prepareHealthCommit(expected)
    return commit()
  }

  #checkRollback(marker, expected, allowFingerprintOnly = false) {
    if (marker?.state === 'ROLLED_BACK' && expected?.state === 'PREPARED') {
      const { rolledBackAt, rollbackReason, ...prepared } = marker
      const original = { ...prepared, state: 'PREPARED' }
      assertExpectedMarker(original, expected, 'rollback')
      return original
    }
    assertExpectedMarker(marker, expected, 'rollback', allowFingerprintOnly)
    if (marker?.state !== 'PREPARED' && marker?.state !== 'ROLLED_BACK') {
      throw new Error(`${this.#name} migration is not prepared`)
    }
    return marker
  }

  async prepareRollback(expected) {
    const marker = await this.readMarker()
    const prepared = this.#checkRollback(marker, expected, true)
    const contents = marker.state === 'PREPARED' ? await this.readBackup(marker) : undefined
    return async reason => this.#withJournalLock(async () => {
      const current = await this.readMarker()
      this.#checkRollback(current, prepared)
      if (current.state === 'ROLLED_BACK') return Object.freeze({ ...current })
      for (const [relativePath, content] of contents) {
        const target = join(this.dshHome, relativePath)
        if (content === undefined) await rm(target, { force: true })
        else await writeFileAtomic(target, content, { mode: 0o600 })
      }
      const rolledBack = {
        ...current,
        state: 'ROLLED_BACK',
        rollbackReason: String(reason).slice(0, 80),
        rolledBackAt: new Date().toISOString(),
      }
      await this.writeMarker(rolledBack)
      return Object.freeze(rolledBack)
    })
  }

  async rollback(reason = 'runtime-startup-failed') {
    const restore = await this.prepareRollback()
    return restore(reason)
  }
}
