import { constants } from 'node:fs'
import { link, lstat, mkdir, open, realpath, rename, unlink } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { dirname, join, relative } from 'node:path'
import { McpSyncError } from './formats.ts'

export const MAX_FILE_BYTES = 4 * 1024 * 1024

function missing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException)?.code === 'ENOENT'
}

async function fileStat(path: string) {
  try { return await lstat(path, { bigint: true }) }
  catch (error) {
    if (!missing(error)) throw error
  }
}
type FileStat = NonNullable<Awaited<ReturnType<typeof fileStat>>>

function safeRegularFile(stat: FileStat) {
  return stat.isFile() && !stat.isSymbolicLink() && stat.nlink === 1n && stat.size <= BigInt(MAX_FILE_BYTES)
}

function fileVersion(stat: FileStat): string {
  return [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs, stat.mode].join(':')
}

async function verifyDirectory(path: string) {
  const stat = await fileStat(path)
  if (stat && (!stat.isDirectory() || stat.isSymbolicLink() || relative(path, await realpath(path)) !== '')) {
    throw new McpSyncError('unsafe-path')
  }
  return stat
}

export async function containedPath(root: string, components: readonly string[], createParents = false): Promise<string> {
  if (components.length === 0 || components.some(part =>
    !part || part === '.' || part === '..' || /[\\/:\u0000-\u001f\u007f]/u.test(part))) throw new McpSyncError('unsafe-path')
  const stat = await fileStat(root)
  if (!stat?.isDirectory() || stat.isSymbolicLink()) throw new McpSyncError('unsafe-path')
  let parent = await realpath(root)
  for (const component of components.slice(0, -1)) {
    const path = join(parent, component)
    const existing = await verifyDirectory(path)
    if (!existing && createParents) {
      try { await mkdir(path, { mode: 0o700 }) }
      catch (error) {
        if ((error as NodeJS.ErrnoException)?.code !== 'EEXIST') throw error
      }
      if (!await verifyDirectory(path)) throw new McpSyncError('unsafe-path')
    }
    parent = path
  }
  return join(parent, components.at(-1)!)
}

export interface Snapshot {
  path: string
  bytes?: Buffer
  version?: string
  mode?: number
}

export async function readContained(root: string, components: readonly string[]): Promise<Snapshot> {
  const path = await containedPath(root, components)
  const stat = await fileStat(path)
  if (!stat) return { path }
  if (!safeRegularFile(stat)) throw new McpSyncError('unsafe-path')
  const flags = constants.O_RDONLY | (process.platform === 'win32' ? 0 : constants.O_NOFOLLOW | constants.O_NONBLOCK)
  const file = await open(path, flags)
  try {
    const before = await file.stat({ bigint: true })
    if (!safeRegularFile(before) || fileVersion(stat) !== fileVersion(before) || relative(path, await realpath(path)) !== '') {
      throw new McpSyncError('config-changed')
    }
    const data = Buffer.alloc(Number(before.size) + 1)
    let length = 0
    while (length < data.length) {
      const { bytesRead } = await file.read(data, length, data.length - length, length)
      if (bytesRead === 0) break
      length += bytesRead
    }
    const current = await fileStat(path)
    if (BigInt(length) !== before.size || !current || fileVersion(before) !== fileVersion(current)
      || fileVersion(before) !== fileVersion(await file.stat({ bigint: true }))
      || await containedPath(root, components) !== path) throw new McpSyncError('config-changed')
    return { path, bytes: data.subarray(0, length), version: fileVersion(before), mode: Number(before.mode & 0o777n) }
  } finally { await file.close() }
}

async function syncDirectory(path: string): Promise<void> {
  if (process.platform === 'win32') return
  const dir = await open(dirname(path), constants.O_RDONLY | constants.O_DIRECTORY)
  try { await dir.sync() } finally { await dir.close() }
}

export async function replaceContained(
  root: string,
  components: readonly string[],
  expected: Snapshot,
  bytes: Buffer | undefined,
  authorize: () => void = () => {},
): Promise<void> {
  const path = await containedPath(root, components, bytes !== undefined)
  if (path !== expected.path) throw new McpSyncError('config-changed')
  const temp = join(dirname(path), '.dsh-mcp-sync-' + randomUUID() + '.tmp')
  let tempExists = false
  try {
    if (bytes !== undefined) {
      if (bytes.length > MAX_FILE_BYTES) throw new McpSyncError('unsupported-config')
      const file = await open(temp, 'wx', 0o600)
      tempExists = true
      try {
        await file.writeFile(bytes)
        if (expected.mode !== undefined && process.platform !== 'win32') await file.chmod(expected.mode)
        await file.sync()
      } finally { await file.close() }
    }
    const current = await readContained(root, components)
    if (current.path !== expected.path || current.version !== expected.version
      || (current.bytes !== undefined && !current.bytes.equals(expected.bytes!))) throw new McpSyncError('config-changed')
    authorize()
    if (bytes === undefined) await unlink(path)
    else if (expected.bytes === undefined) {
      await link(temp, path)
      // After the no-clobber link succeeds, release its private staging name.
      await unlink(temp)
      tempExists = false
    } else {
      await rename(temp, path)
      tempExists = false
    }
    await syncDirectory(path)
  } finally {
    if (tempExists) {
      await unlink(temp).catch(() => {})
    }
  }
}
