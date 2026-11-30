import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  SETTINGS_FILE,
  defaultSettings,
  normalizeSettings,
  type ImHubSettings,
} from '../core/settings.ts'
import { resolveSettingsHome as resolveDshHome, updatePrivateSettings, withSettingsFile } from './private-settings-file.ts'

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

export function loadSettings(home: string): Promise<ImHubSettings> {
  return withSettingsFile(settingsFilePath(home), readStoredSettings)
}

async function readStoredSettings(target: string): Promise<ImHubSettings> {
  let raw: string
  try {
    raw = await readFile(target, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return defaultSettings()
    throw error
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    // A JSON parse error may include the connector secret next to the invalid byte.
    throw new Error('Invalid IM Hub settings file')
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Invalid IM Hub settings file')
  }
  return normalizeSettings(parsed).settings
}

export async function writeSettingsAtomic(
  input: unknown,
  home: string = resolveDshHome(),
  platform: NodeJS.Platform = process.platform,
): Promise<{ settings: ImHubSettings; problems: string[] }> {
  return updatePrivateSettings(settingsFilePath(home), platform, async target =>
    normalizeSettings(input, await readStoredSettings(target)))
}
