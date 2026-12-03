import { join } from 'node:path'
import { writeFileAtomic } from './atomic-write-adapter.mjs'
import { DESKTOP_MIGRATION_STATES, DesktopMigrationJournal } from './desktop-migration-journal.mjs'
import { readFileIfPresent } from './read-file-if-present.mjs'
import { parse, stringify } from 'yaml'

export const DESKTOP_V41_MIGRATION_VERSION = 'desktop-v4.1.0'
export const DESKTOP_V41_MIGRATION_STATES = Object.freeze(['PREPARING', ...DESKTOP_MIGRATION_STATES])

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

export class DesktopV41Migration extends DesktopMigrationJournal {
  constructor({ dshHome, desktopVersion = '4.1.0' } = {}) {
    super({
      dshHome, desktopVersion, migrationVersion: DESKTOP_V41_MIGRATION_VERSION,
      backupFiles: BACKUP_FILES, states: DESKTOP_V41_MIGRATION_STATES, name: 'Desktop 4.1', dirMode: 0o700,
    })
  }

  async prepareMarker(existing) {
    const resuming = existing?.state === 'PREPARING'
    const { metadata, contents } = resuming
      ? { metadata: existing, contents: await this.readBackup(existing) }
      : await this.captureBackup()
    const settings = contents.get('settings.yaml')
    const result = migrateDesktopV41Settings(settings === undefined ? undefined : parse(settings.toString('utf8')))
    const marker = resuming ? existing : {
      ...this.newMarker(metadata, [
        'sessions', 'workspaces', 'model settings', 'credential references', 'skills', 'plugins',
        'skins', 'pet settings', 'Agent Team', 'value mode',
      ]),
      e2bRetired: result.e2bRetired,
      officialEndpointMigrated: result.officialEndpointMigrated,
    }
    if (result.changed) {
      if (!resuming) await this.writeMarker({ ...marker, state: 'PREPARING' })
      const path = join(this.dshHome, 'settings.yaml')
      const live = await readFileIfPresent(path)
      const updated = Buffer.from(stringify(result.document), 'utf8')
      if (live?.equals(settings)) await writeFileAtomic(path, updated, { mode: 0o600 })
      else if (!live?.equals(updated)) throw new Error('Live settings changed during Desktop 4.1 migration')
    }
    return marker
  }
}
