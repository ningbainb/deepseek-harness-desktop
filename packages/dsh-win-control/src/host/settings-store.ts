import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  SETTINGS_FILE,
  defaultSettings,
  normalizeSettings,
  type WinControlSettings,
} from '../core/settings.ts'
import { resolveSettingsHome as resolveDshHome, updatePrivateSettings, withSettingsFile } from './private-settings-file.ts'

export { resolveDshHome }

export function settingsFilePath(home: string = resolveDshHome()): string {
  return join(home, SETTINGS_FILE)
}

export async function readSettings(home: string = resolveDshHome()): Promise<WinControlSettings> {
  try {
    return await withSettingsFile(settingsFilePath(home), async target => {
      const raw = await readFile(target, 'utf8')
      return normalizeSettings(JSON.parse(raw)).settings
    })
  } catch {
    return defaultSettings()
  }
}

export async function writeSettingsAtomic(
  input: unknown,
  home: string = resolveDshHome(),
  platform: NodeJS.Platform = process.platform,
): Promise<{ settings: WinControlSettings; problems: string[] }> {
  return updatePrivateSettings(settingsFilePath(home), platform, () => normalizeSettings(input))
}
