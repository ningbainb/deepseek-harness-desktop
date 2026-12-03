import { DesktopMigrationJournal } from './desktop-migration-journal.mjs'
import { DESKTOP_V42_MIGRATION_VERSION, DESKTOP_V53_MIGRATION_VERSION, migrationBackupFiles } from './desktop-migration-versions.mjs'

export { DESKTOP_V42_BACKUP_FILES, DESKTOP_V42_MIGRATION_VERSION } from './desktop-migration-versions.mjs'

export class DesktopV42Migration extends DesktopMigrationJournal {
  constructor({ dshHome, desktopVersion = '4.2.0', migrationVersion = DESKTOP_V42_MIGRATION_VERSION } = {}) {
    if (typeof dshHome !== 'string' || dshHome.length === 0) throw new TypeError('dshHome is required')
    if (![DESKTOP_V42_MIGRATION_VERSION, DESKTOP_V53_MIGRATION_VERSION].includes(migrationVersion)) throw new TypeError('unsupported Desktop migration version')
    const backupFiles = migrationBackupFiles(migrationVersion)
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
    super({ ...options, desktopVersion: options.desktopVersion ?? '5.3.0-rc.1', migrationVersion: DESKTOP_V53_MIGRATION_VERSION })
  }
}
