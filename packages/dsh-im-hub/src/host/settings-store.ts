import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import {
  SETTINGS_FILE,
  defaultSettings,
  normalizeSettings,
  type ImHubSettings,
} from '../core/settings.ts'
import { ConversationQueue } from './core/conversation-queue.ts'

const settingsOperations = new ConversationQueue(Number.POSITIVE_INFINITY)

function withSettingsFile<T>(home: string, operation: (target: string) => Promise<T>): Promise<T> {
  const target = resolve(settingsFilePath(home))
  const key = process.platform === 'win32' ? target.toLowerCase() : target
  return settingsOperations.enqueue(key, () => operation(target))
}

export function resolveDshHome(env: NodeJS.ProcessEnv = process.env): string {
  const fromEnv = String(env.DSH_HOME ?? '').trim()
  return fromEnv === '' ? join(homedir(), '.dsh') : fromEnv
}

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
  return withSettingsFile(home, readStoredSettings)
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
  return withSettingsFile(home, (target) => writeStoredSettings(input, target, platform))
}

async function writeStoredSettings(input: unknown, target: string, platform: NodeJS.Platform) {
  const existing = await readStoredSettings(target)
  const normalized = normalizeSettings(input, existing)
  await mkdir(dirname(target), { recursive: true })
  const suffix = `${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`
  const tmpPath = `${target}.tmp-${suffix}`
  const backupPath = `${target}.backup-${suffix}`
  const content = `${JSON.stringify(normalized.settings, null, 2)}\n`

  await writeFile(tmpPath, content, { encoding: 'utf8', mode: 0o600, flag: 'wx' })
  let backedUp = false
  try {
    try {
      await rename(target, backupPath)
      backedUp = true
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT' && platform !== 'win32') throw error
    }
    await rename(tmpPath, target).catch(async (error) => {
      if (platform !== 'win32' || (error as NodeJS.ErrnoException)?.code !== 'EEXIST') throw error
      if (!backedUp) {
        await rename(target, backupPath)
        backedUp = true
      }
      await rename(tmpPath, target)
    })
    if (backedUp) await rm(backupPath, { force: true })
  } catch (error) {
    await rm(tmpPath, { force: true }).catch(() => {})
    if (backedUp) await rename(backupPath, target).catch(() => {})
    throw error
  }
  return normalized
}
