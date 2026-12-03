import { DesktopMigrationJournal } from './desktop-migration-journal.mjs'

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

export class DesktopV42Migration extends DesktopMigrationJournal {
  constructor({ dshHome, desktopVersion = '4.2.0', migrationVersion = DESKTOP_V42_MIGRATION_VERSION } = {}) {
    if (typeof dshHome !== 'string' || dshHome.length === 0) throw new TypeError('dshHome is required')
    if (![DESKTOP_V42_MIGRATION_VERSION, 'desktop-v5.3.0'].includes(migrationVersion)) throw new TypeError('unsupported Desktop migration version')
    const backupFiles = migrationVersion === 'desktop-v5.3.0'
      ? [...DESKTOP_V42_BACKUP_FILES, 'cordis.patch.yml']
      : DESKTOP_V42_BACKUP_FILES
    super({ dshHome, desktopVersion, migrationVersion, backupFiles, name: 'Desktop 4.2' })
  }

  async prepareMarker() {
    const { metadata } = await this.captureBackup()
    return this.newMarker(metadata, [
      'sessions', 'workspaces', 'model settings', 'credential references', 'skills',
      'user plugins', 'skins', 'pet settings', 'Agent Team', 'value mode',
    ])
  }
}

// Reuse the byte-preserving transaction and its integrity/rollback checks.
export class DesktopV53Migration extends DesktopV42Migration {
  constructor(options = {}) {
    super({ ...options, desktopVersion: options.desktopVersion ?? '5.3.0-rc.1', migrationVersion: 'desktop-v5.3.0' })
  }
}
