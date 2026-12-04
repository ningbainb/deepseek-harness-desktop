import { SKIN_CENTER_ACTIVE_FILENAME } from './desktop-profile-patch-contract.mjs'

export const DESKTOP_V41_MIGRATION_VERSION = 'desktop-v4.1.0'
export const DESKTOP_V42_MIGRATION_VERSION = 'desktop-v4.2.0'
export const DESKTOP_V53_MIGRATION_VERSION = 'desktop-v5.3.0'
export const DESKTOP_MIGRATION_STATES = Object.freeze(['PREPARED', 'COMMITTED', 'ROLLED_BACK'])
export const DESKTOP_V41_MIGRATION_STATES = Object.freeze(['PREPARING', ...DESKTOP_MIGRATION_STATES])

export const DESKTOP_V41_BACKUP_FILES = Object.freeze([
  'settings.yaml',
  'desktop-control-center.json',
  'profiles/desktop/package.json',
  'profiles/desktop/cordis.patch.yml',
  'profiles/desktop/pnpm-lock.yaml',
  'profiles/desktop/.desktop-managed-packages.json',
])

// Only files Desktop startup may rewrite belong in these transactions.
export const DESKTOP_V42_BACKUP_FILES = Object.freeze([
  'settings.yaml',
  'desktop-control-center.json',
  SKIN_CENTER_ACTIVE_FILENAME,
  'profiles/desktop/package.json',
  'profiles/desktop/cordis.yml',
  'profiles/desktop/cordis.patch.yml',
  'profiles/desktop/pnpm-workspace.yaml',
  'profiles/desktop/pnpm-lock.yaml',
  'profiles/desktop/.desktop-managed-packages.json',
  'profiles/desktop/.dsh-desktop-links.json',
])

const backupFiles = new Map([
  [DESKTOP_V41_MIGRATION_VERSION, DESKTOP_V41_BACKUP_FILES],
  [DESKTOP_V42_MIGRATION_VERSION, DESKTOP_V42_BACKUP_FILES],
  [DESKTOP_V53_MIGRATION_VERSION, Object.freeze([...DESKTOP_V42_BACKUP_FILES, 'cordis.patch.yml'])],
])

export function migrationBackupFiles(version) {
  return backupFiles.get(version)
}

export function migrationJournalStates(version) {
  return version === DESKTOP_V41_MIGRATION_VERSION ? DESKTOP_V41_MIGRATION_STATES : DESKTOP_MIGRATION_STATES
}
