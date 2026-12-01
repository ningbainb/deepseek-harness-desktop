import { lstat, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  SETTINGS_FILE,
  defaultSettings,
  normalizeSettings,
  type ImHubSettings,
} from '../core/settings.ts'
import { replacePrivateJson, resolveSettingsHome as resolveDshHome, withSettingsFile } from './private-settings-file.ts'
import {
  isDesktopCredentialEnvelope,
  openDesktopCredentialEnvelope,
  type DesktopCredentialStorage,
} from './desktop-credential-storage.ts'

export { resolveDshHome }

export function settingsFilePath(home: string = resolveDshHome()): string {
  return join(home, SETTINGS_FILE)
}

export async function readSettings(home: string = resolveDshHome()): Promise<ImHubSettings> {
  try {
    return await loadSettings(home)
  } catch {
    return defaultSettings()
  }
}

export function loadSettings(home: string, storage?: DesktopCredentialStorage): Promise<ImHubSettings> {
  return withSettingsFile(settingsFilePath(home), async target => {
    const { settings, legacy } = await readStoredSettings(target, storage)
    if (storage && legacy !== undefined) await writeStoredSettings(target, legacy, process.platform, storage)
    return settings
  })
}

async function readStoredSettings(target: string, storage?: DesktopCredentialStorage): Promise<{
  settings: ImHubSettings
  legacy?: unknown
}> {
  let raw: string
  try {
    if (storage && !(await lstat(target)).isFile()) throw new Error('Desktop IM Hub settings path must be a regular file')
    raw = await readFile(target, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { settings: defaultSettings() }
    throw error
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    // A JSON parse error may include the connector secret next to the invalid byte.
    throw new Error('Invalid IM Hub settings file')
  }
  const encrypted = isDesktopCredentialEnvelope(parsed)
  if (encrypted) parsed = openDesktopCredentialEnvelope(storage, 'im-hub', parsed)
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Invalid IM Hub settings file')
  }
  if (storage && 'version' in parsed && parsed.version !== 1) throw new Error('Unsupported IM Hub settings file version')
  return { settings: normalizeSettings(parsed).settings, legacy: encrypted ? undefined : parsed }
}

async function writeStoredSettings(target: string, value: unknown, platform: NodeJS.Platform, storage?: DesktopCredentialStorage): Promise<void> {
  const document = storage ? storage.seal('im-hub', value) : value
  await replacePrivateJson(target, document, platform, undefined, { backupOnWindows: storage === undefined })
}

export async function writeSettingsAtomic(
  input: unknown,
  home: string = resolveDshHome(),
  platform: NodeJS.Platform = process.platform,
  storage?: DesktopCredentialStorage,
): Promise<{ settings: ImHubSettings; problems: string[] }> {
  return withSettingsFile(settingsFilePath(home), async target => {
    const { settings } = await readStoredSettings(target, storage)
    const updated = normalizeSettings(input, settings)
    await writeStoredSettings(target, updated.settings, platform, storage)
    return updated
  })
}
