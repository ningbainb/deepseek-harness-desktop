import { captureMigrationBackup, readVerifiedMigrationBackup } from './desktop-migration-backup.mjs'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

export const DESKTOP_V42_MIGRATION_VERSION = 'desktop-v4.2.0'

// Only files that Desktop startup may rewrite belong in this transaction.
// Session JSONL, workspace content, credentials, skills and user plugins are
// intentionally not copied or modified by the 4.2 profile upgrade.
export const DESKTOP_V42_BACKUP_FILES = Object.freeze([
  'settings.yaml',
  'desktop-control-center.json',
  'skin-center-active.json',
  'profiles/desktop/package.json',
  'profiles/desktop/cordis.yml',
  'profiles/desktop/cordis.patch.yml',
  'profiles/desktop/pnpm-workspace.yaml',
  'profiles/desktop/pnpm-lock.yaml',
  'profiles/desktop/.desktop-managed-packages.json',
  'profiles/desktop/.dsh-desktop-links.json',
])

async function writeAtomic(path, content) {
  await mkdir(dirname(path), { recursive: true })
  const suffix = `${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`
  const temporary = `${path}.staging-${suffix}`
  const previous = `${path}.previous-${suffix}`
  await writeFile(temporary, content, { mode: 0o600 })
  let moved = false
  try {
    try { await rename(path, previous); moved = true } catch (error) {
      if (error?.code !== 'ENOENT') throw error
    }
    await rename(temporary, path)
    if (moved) await rm(previous, { force: true }).catch(() => {})
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => {})
    if (moved) await rename(previous, path).catch(() => {})
    throw error
  }
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export class DesktopV42Migration {
  constructor({ dshHome, desktopVersion = '4.2.0', migrationVersion = DESKTOP_V42_MIGRATION_VERSION } = {}) {
    if (typeof dshHome !== 'string' || dshHome.length === 0) throw new TypeError('dshHome is required')
    if (![DESKTOP_V42_MIGRATION_VERSION, 'desktop-v5.3.0'].includes(migrationVersion)) throw new TypeError('unsupported Desktop migration version')
    this.migrationVersion = migrationVersion
    this.backupFiles = migrationVersion === 'desktop-v5.3.0'
      ? [...DESKTOP_V42_BACKUP_FILES, 'cordis.patch.yml']
      : DESKTOP_V42_BACKUP_FILES
    this.dshHome = dshHome
    this.desktopVersion = desktopVersion
    this.markerPath = join(dshHome, 'community', 'migrations', `${this.migrationVersion}.json`)
    this.operation = undefined
  }

  async readMarker() {
    try {
      const marker = JSON.parse(await readFile(this.markerPath, 'utf8'))
      if (!isRecord(marker) || marker.migration !== this.migrationVersion
        || !['PREPARED', 'COMMITTED', 'ROLLED_BACK'].includes(marker.state)) {
        throw new Error('Desktop 4.2 migration marker is invalid')
      }
      return marker
    } catch (error) {
      if (error?.code === 'ENOENT') return undefined
      throw error
    }
  }

  async prepare() {
    if (this.operation !== undefined) return this.operation
    this.operation = this.#prepare()
    try { return await this.operation } finally { this.operation = undefined }
  }

  async #prepare() {
    const existing = await this.readMarker()
    if (existing?.state === 'COMMITTED' || existing?.state === 'PREPARED') {
      if (existing.state === 'PREPARED') await readVerifiedMigrationBackup(this.dshHome, this.migrationVersion, this.backupFiles, existing)
      return Object.freeze({ ...existing })
    }

    const { metadata } = await captureMigrationBackup(this.dshHome, this.migrationVersion, this.backupFiles)
    const marker = {
      migration: this.migrationVersion,
      desktopVersion: this.desktopVersion,
      state: 'PREPARED',
      ...metadata,
      preserved: [
        'sessions', 'workspaces', 'model settings', 'credential references', 'skills',
        'user plugins', 'skins', 'pet settings', 'Agent Team', 'value mode',
      ],
      preparedAt: new Date().toISOString(),
    }
    await writeAtomic(this.markerPath, Buffer.from(`${JSON.stringify(marker, null, 2)}\n`, 'utf8'))
    return Object.freeze(marker)
  }

  async commitHealthy() {
    const marker = await this.readMarker()
    if (marker?.state === 'COMMITTED') return Object.freeze({ ...marker })
    if (marker?.state !== 'PREPARED') throw new Error('Desktop 4.2 migration is not prepared')
    await readVerifiedMigrationBackup(this.dshHome, this.migrationVersion, this.backupFiles, marker)
    const committed = { ...marker, state: 'COMMITTED', committedAt: new Date().toISOString() }
    await writeAtomic(this.markerPath, Buffer.from(`${JSON.stringify(committed, null, 2)}\n`, 'utf8'))
    return Object.freeze(committed)
  }

  async prepareRollback(expected) {
    const marker = await this.readMarker()
    if (expected && (marker?.state !== 'PREPARED' || marker.sourceFingerprint !== expected.sourceFingerprint)) {
      throw new Error('Desktop migration journal changed before rollback')
    }
    if (marker?.state === 'ROLLED_BACK') return async () => Object.freeze({ ...marker })
    if (marker?.state !== 'PREPARED') throw new Error('Desktop 4.2 migration is not prepared')
    const contents = await readVerifiedMigrationBackup(this.dshHome, this.migrationVersion, this.backupFiles, marker)
    return async reason => {
      for (const [relativePath, content] of contents) {
        const target = join(this.dshHome, relativePath)
        if (content !== undefined) await writeAtomic(target, content)
        else await rm(target, { force: true })
      }
      const rolledBack = {
        ...marker,
        state: 'ROLLED_BACK',
        rollbackReason: String(reason).slice(0, 80),
        rolledBackAt: new Date().toISOString(),
      }
      await writeAtomic(this.markerPath, Buffer.from(`${JSON.stringify(rolledBack, null, 2)}\n`, 'utf8'))
      return Object.freeze(rolledBack)
    }
  }

  async rollback(reason = 'runtime-startup-failed') {
    const restore = await this.prepareRollback()
    return restore(reason)
  }
}

// Reuse the byte-preserving transaction and its integrity/rollback checks.
export class DesktopV53Migration extends DesktopV42Migration {
  constructor(options = {}) {
    super({ ...options, desktopVersion: options.desktopVersion ?? '5.3.0-rc.1', migrationVersion: 'desktop-v5.3.0' })
  }
}
