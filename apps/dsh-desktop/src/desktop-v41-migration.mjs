import { captureMigrationBackup, readVerifiedMigrationBackup } from './desktop-migration-backup.mjs'
import { readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { writeFileAtomic, writePrivateJson } from './atomic-write-adapter.mjs'
import { readFileIfPresent } from './read-file-if-present.mjs'
import { parse, stringify } from 'yaml'

export const DESKTOP_V41_MIGRATION_VERSION = 'desktop-v4.1.0'
export const DESKTOP_V41_MIGRATION_STATES = Object.freeze(['PREPARING', 'PREPARED', 'COMMITTED', 'ROLLED_BACK'])

const BACKUP_FILES = Object.freeze([
  'settings.yaml',
  'desktop-control-center.json',
  'profiles/desktop/package.json',
  'profiles/desktop/cordis.patch.yml',
  'profiles/desktop/pnpm-lock.yaml',
  'profiles/desktop/.desktop-managed-packages.json',
])

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export function migrateDesktopV41Settings(document) {
  if (!isRecord(document)) return { document, changed: false, e2bRetired: false, officialEndpointMigrated: false }
  let changed = false
  let e2bRetired = false
  let officialEndpointMigrated = false
  const next = { ...document }

  for (const key of Object.keys(next)) {
    if (!/(?:^|[-_])e2b(?:$|[-_])/iu.test(key)) continue
    delete next[key]
    changed = true
    e2bRetired = true
  }

  const deepseek = next['llm-deepseek']
  if (isRecord(deepseek) && deepseek.protocol === undefined && typeof deepseek.baseURL === 'string') {
    const normalized = deepseek.baseURL.trim().replace(/\/+$/u, '')
    if (normalized === 'https://api.deepseek.com') {
      next['llm-deepseek'] = { ...deepseek, protocol: 'chat-completions' }
      changed = true
      officialEndpointMigrated = true
    }
  }
  return { document: next, changed, e2bRetired, officialEndpointMigrated }
}

export class DesktopV41Migration {
  constructor({ dshHome, desktopVersion = '4.1.0' } = {}) {
    if (typeof dshHome !== 'string' || dshHome.length === 0) throw new TypeError('dshHome is required')
    this.dshHome = dshHome
    this.desktopVersion = desktopVersion
    this.markerPath = join(dshHome, 'community', 'migrations', `${DESKTOP_V41_MIGRATION_VERSION}.json`)
    this.operation = undefined
  }

  async readMarker() {
    try {
      const marker = JSON.parse(await readFile(this.markerPath, 'utf8'))
      if (!isRecord(marker) || marker.migration !== DESKTOP_V41_MIGRATION_VERSION || !DESKTOP_V41_MIGRATION_STATES.includes(marker.state)) {
        throw new Error('Desktop 4.1 migration marker is invalid')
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
      if (existing.state === 'PREPARED') await readVerifiedMigrationBackup(this.dshHome, DESKTOP_V41_MIGRATION_VERSION, BACKUP_FILES, existing)
      return Object.freeze({ ...existing })
    }

    const resuming = existing?.state === 'PREPARING'
    const { metadata, contents } = resuming
      ? { metadata: existing, contents: await readVerifiedMigrationBackup(this.dshHome, DESKTOP_V41_MIGRATION_VERSION, BACKUP_FILES, existing) }
      : await captureMigrationBackup(this.dshHome, DESKTOP_V41_MIGRATION_VERSION, BACKUP_FILES)
    const settings = contents.get('settings.yaml')
    const result = migrateDesktopV41Settings(settings === undefined ? undefined : parse(settings.toString('utf8')))
    const marker = resuming ? existing : {
      migration: DESKTOP_V41_MIGRATION_VERSION,
      desktopVersion: this.desktopVersion,
      ...metadata,
      preserved: [
        'sessions', 'workspaces', 'model settings', 'credential references', 'skills', 'plugins',
        'skins', 'pet settings', 'Agent Team', 'value mode',
      ],
      e2bRetired: result.e2bRetired,
      officialEndpointMigrated: result.officialEndpointMigrated,
      preparedAt: new Date().toISOString(),
    }
    if (result.changed) {
      if (!resuming) await writePrivateJson(this.markerPath, { ...marker, state: 'PREPARING' })
      const path = join(this.dshHome, 'settings.yaml')
      const live = await readFileIfPresent(path)
      const updated = Buffer.from(stringify(result.document), 'utf8')
      if (live?.equals(settings)) await writeFileAtomic(path, updated, { mode: 0o600 })
      else if (!live?.equals(updated)) throw new Error('Live settings changed during Desktop 4.1 migration')
    }
    const prepared = { ...marker, state: 'PREPARED' }
    await writePrivateJson(this.markerPath, prepared)
    return Object.freeze(prepared)
  }

  async commitHealthy() {
    const marker = await this.readMarker()
    if (marker?.state === 'COMMITTED') return Object.freeze({ ...marker })
    if (marker?.state !== 'PREPARED') throw new Error('Desktop 4.1 migration is not prepared')
    await readVerifiedMigrationBackup(this.dshHome, DESKTOP_V41_MIGRATION_VERSION, BACKUP_FILES, marker)
    const committed = { ...marker, state: 'COMMITTED', committedAt: new Date().toISOString() }
    await writePrivateJson(this.markerPath, committed)
    return Object.freeze(committed)
  }

  async prepareRollback(expected) {
    const marker = await this.readMarker()
    if (expected && (marker?.state !== 'PREPARED' || marker.sourceFingerprint !== expected.sourceFingerprint)) {
      throw new Error('Desktop migration journal changed before rollback')
    }
    if (marker?.state === 'ROLLED_BACK') return async () => Object.freeze({ ...marker })
    if (marker?.state !== 'PREPARED' || typeof marker.backupId !== 'string') {
      throw new Error('Desktop 4.1 migration is not prepared')
    }
    const contents = await readVerifiedMigrationBackup(this.dshHome, DESKTOP_V41_MIGRATION_VERSION, BACKUP_FILES, marker)
    return async reason => {
      for (const [relativePath, content] of contents) {
        const target = join(this.dshHome, relativePath)
        if (content === undefined) await rm(target, { force: true })
        else await writeFileAtomic(target, content, { mode: 0o600 })
      }
      const rolledBack = {
        ...marker,
        state: 'ROLLED_BACK',
        rollbackReason: String(reason).slice(0, 80),
        rolledBackAt: new Date().toISOString(),
      }
      await writePrivateJson(this.markerPath, rolledBack)
      return Object.freeze(rolledBack)
    }
  }

  async rollback(reason = 'runtime-startup-failed') {
    const restore = await this.prepareRollback()
    return restore(reason)
  }
}
