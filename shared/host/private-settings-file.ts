import { randomUUID } from 'node:crypto'
import { lstat, mkdir, open, readFile, rename, rm } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'

const pending = new Map<string, Promise<void>>()
const windowsReplaceErrors = new Set(['EEXIST', 'EPERM', 'EACCES', 'EBUSY'])

/** These settings APIs preserve a literal DSH_HOME override, including relative and tilde paths. */
export function resolveSettingsHome(env: NodeJS.ProcessEnv = process.env): string {
  const configured = String(env.DSH_HOME ?? '').trim()
  return configured || join(homedir(), '.dsh')
}

/** Include the caller's read/normalize step in the same process-local lane as its write. */
export function withSettingsFile<T>(filename: string, operation: (target: string) => Promise<T>): Promise<T> {
  const target = resolve(filename)
  const key = process.platform === 'win32' ? target.toLowerCase() : target
  const result = (pending.get(key) ?? Promise.resolve()).then(() => operation(target))
  const tail = result.then(() => {}, () => {})
  pending.set(key, tail)
  return result.finally(() => {
    if (pending.get(key) === tail) pending.delete(key)
  })
}

/** Read behind pending saves. Path, filesystem, parsing and schema failures use the plugin's defaults. */
export async function readPrivateSettingsOrDefault<T>(
  filename: () => string,
  normalize: (input: unknown) => { settings: T },
  defaults: () => T,
): Promise<T> {
  try {
    return await withSettingsFile(filename(), async target => {
      const raw = await readFile(target, 'utf8')
      return normalize(JSON.parse(raw)).settings
    })
  } catch {
    return defaults()
  }
}

export function updatePrivateSettings<T extends { settings: unknown }>(
  filename: string,
  platform: NodeJS.Platform,
  prepare: (target: string) => T | Promise<T>,
): Promise<T> {
  return withSettingsFile(filename, async target => {
    const update = await prepare(target)
    await replacePrivateJson(target, update.settings, platform)
    return update
  })
}

/** Replace a settings file; a Windows filesystem can require moving the previous file aside. */
export async function replacePrivateJson(
  target: string, value: unknown, platform: NodeJS.Platform, move = rename, { backupOnWindows = true } = {},
): Promise<void> {
  const content = JSON.stringify(value, null, 2) + '\n'
  const suffix = randomUUID()
  const temporary = target + '.tmp-' + suffix
  const backup = target + '.backup-' + suffix
  await mkdir(dirname(target), { recursive: true })
  const file = await open(temporary, 'wx', 0o600)
  try {
    try {
      await file.writeFile(content, 'utf8')
      if (!backupOnWindows) await file.sync()
    } finally {
      await file.close()
    }
    try {
      await move(temporary, target)
      return
    } catch (error) {
      if (!backupOnWindows || platform !== 'win32' || !windowsReplaceErrors.has((error as NodeJS.ErrnoException).code ?? '')) throw error
      const existing = await lstat(target).catch((statError: NodeJS.ErrnoException) => {
        if (statError.code === 'ENOENT') throw error
        throw statError
      })
      if (!existing.isFile() && !existing.isSymbolicLink()) throw error
    }
    await move(target, backup)
    try {
      await move(temporary, target)
      await rm(backup)
    } catch (replacementError) {
      try {
        await move(backup, target)
      } catch (recoveryError) {
        throw new AggregateError([replacementError, recoveryError], 'Could not restore settings from ' + backup)
      }
      throw replacementError
    }
  } finally {
    await rm(temporary, { force: true })
  }
}
