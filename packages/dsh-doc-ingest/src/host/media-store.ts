import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, open, readFile, realpath, readdir, rmdir, unlink, writeFile } from 'node:fs/promises'
import { join, relative } from 'node:path'
import type { MediaProduct, MediaTransformation } from '../core/media-types.ts'
import { MEDIA_FILENAME, MEDIA_FOLDER, validMediaJobId, type MediaOperation, type MediaReceipt } from '../core/media-protocol.ts'

export interface MediaOwner {
  root: string
  workspaceId: string
  principalId: string
  sessionId: string
}

interface FileIdentity {
  name: string
  dev: string
  ino: string
  bytes: number
  hash: string
}

interface SavedMediaJob {
  version: 1
  owner: MediaOwner
  receipt: MediaReceipt
  directoryId: string
  outputs: FileIdentity[]
}

const MAX_JOURNAL_BYTES = 48 * 1024
function hash(bytes: Buffer | Uint8Array) { return createHash('sha256').update(bytes).digest('hex') }

function missing(error: unknown): boolean { return (error as NodeJS.ErrnoException)?.code === 'ENOENT' }

async function canonicalWorkspace(root: string): Promise<void> {
  if (relative(root, await realpath(root)) !== '' || !(await lstat(root)).isDirectory()) {
    throw new Error('The workspace location has changed.')
  }
}

async function directoryIdentity(directory: string): Promise<string> {
  const info = await lstat(directory, { bigint: true })
  if (!info.isDirectory() || info.isSymbolicLink() || relative(directory, await realpath(directory)) !== '') {
    throw new Error('The media output directory has changed.')
  }
  return String(info.dev) + ':' + String(info.ino)
}

async function fileIdentity(path: string, name: string, data: Uint8Array): Promise<FileIdentity> {
  const info = await lstat(path, { bigint: true })
  if (!info.isFile() || info.isSymbolicLink() || info.size !== BigInt(data.byteLength)) throw new Error('The media output file changed during creation.')
  return { name, dev: String(info.dev), ino: String(info.ino), bytes: data.byteLength, hash: hash(data) }
}

async function validOutput(path: string, output: FileIdentity): Promise<boolean> {
  const info = await lstat(path, { bigint: true }).catch(error => missing(error) ? undefined : Promise.reject(error))
  if (info === undefined) return false
  if (!info.isFile() || info.isSymbolicLink() || info.size !== BigInt(output.bytes)
    || String(info.dev) !== output.dev || String(info.ino) !== output.ino) throw new Error('A generated file has been replaced or edited.')
  const file = await open(path, 'r')
  try {
    const before = await file.stat({ bigint: true })
    if (before.dev !== info.dev || before.ino !== info.ino || before.size !== info.size) throw new Error('A generated file changed during undo.')
    const checksum = createHash('sha256')
    const buffer = Buffer.alloc(Math.min(64 * 1024, output.bytes))
    let consumed = 0
    while (consumed < output.bytes) {
      const { bytesRead } = await file.read(buffer, 0, Math.min(buffer.length, output.bytes - consumed), consumed)
      if (bytesRead === 0) break
      checksum.update(buffer.subarray(0, bytesRead))
      consumed += bytesRead
    }
    const after = await file.stat({ bigint: true })
    if (consumed !== output.bytes || checksum.digest('hex') !== output.hash || after.size !== before.size
      || after.mtimeNs !== before.mtimeNs || relative(path, await realpath(path)) !== '') {
      throw new Error('A generated file has been replaced or edited.')
    }
    return true
  } finally {
    await file.close()
  }
}

function sameOwner(left: MediaOwner, right: MediaOwner): boolean {
  return left.principalId === right.principalId && left.sessionId === right.sessionId && left.workspaceId === right.workspaceId
    && relative(left.root, right.root) === ''
}

function newFolder(): string {
  const stamp = new Date().toISOString().slice(0, 19).replaceAll(/[-:]/gu, '').replace('T', '-')
  return 'dsh-media-' + stamp + '-' + randomUUID()
}

export class MediaStore {
  readonly #busy = new Set<string>()
  readonly #journalDirectory: string

  constructor(home: string) { this.#journalDirectory = join(home, 'media-jobs') }

  async #manifestPath(id: string, create = false): Promise<string> {
    if (!validMediaJobId(id)) throw new Error('Invalid media action.')
    if (create) await mkdir(this.#journalDirectory, { recursive: true, mode: 0o700 })
    const directory = await realpath(this.#journalDirectory)
    const info = await lstat(this.#journalDirectory)
    if (!info.isDirectory() || info.isSymbolicLink() || relative(this.#journalDirectory, directory) !== '') {
      throw new Error('The private media journal location is unavailable.')
    }
    return join(directory, id + '.json')
  }

  async #load(owner: MediaOwner, id: string): Promise<SavedMediaJob> {
    const path = await this.#manifestPath(id)
    const info = await lstat(path)
    if (!info.isFile() || info.isSymbolicLink() || info.size > MAX_JOURNAL_BYTES) throw new Error('Media result is unavailable.')
    const value = JSON.parse(await readFile(path, 'utf8')) as SavedMediaJob
    if (value.version !== 1 || value.receipt?.id !== id || !MEDIA_FOLDER.test(value.receipt.folder) || !sameOwner(owner, value.owner)
      || !Array.isArray(value.outputs) || value.outputs.some(output => !MEDIA_FILENAME.test(output.name) || !/^[0-9a-f]{64}$/u.test(output.hash)
        || !Number.isSafeInteger(output.bytes) || output.bytes < 1 || output.bytes > 64 * 1024 * 1024)) {
      throw new Error('Media result is unavailable.')
    }
    return value
  }

  async status(owner: MediaOwner, id: string): Promise<MediaReceipt> {
    const { receipt, directoryId } = await this.#load(owner, id)
    await canonicalWorkspace(owner.root)
    const output = join(owner.root, receipt.folder)
    const identity = await directoryIdentity(output).catch(error => missing(error) ? undefined : Promise.reject(error))
    if (identity === undefined) return { ...receipt, undone: true }
    if (identity !== directoryId) throw new Error('The media output directory has changed.')
    return receipt
  }

  async save(owner: MediaOwner, id: string, operation: MediaOperation, result: MediaTransformation, requireWrite: () => void): Promise<MediaReceipt> {
    if (this.#busy.has(id)) throw new Error('The media job is already running.')
    this.#busy.add(id)
    try {
      const journal = await this.#manifestPath(id, true)
      await canonicalWorkspace(owner.root)
      const folder = newFolder()
      const directory = join(owner.root, folder)
      requireWrite()
      await mkdir(directory, { mode: 0o700 })
      const identity = await directoryIdentity(directory)
      const outputs: FileIdentity[] = []
      const written = new Set<string>()
      try {
        for (const product of result.products) {
          requireWrite()
          await this.#saveProduct(product, directory, identity, written, outputs)
        }
        requireWrite()
        const receipt: MediaReceipt = { id, operation, folder, before: result.before,
          after: result.products.map(({ filename, measure }) => ({ filename, measure })) }
        await writeFile(journal, JSON.stringify({ version: 1, owner, receipt, directoryId: identity, outputs } satisfies SavedMediaJob),
          { flag: 'wx', mode: 0o600 })
        return receipt
      } catch (error) {
        if (await directoryIdentity(directory).catch(() => '') === identity) {
          for (const output of outputs) {
            const path = join(directory, output.name)
            await validOutput(path, output).then(async valid => { if (valid) await unlink(path) }).catch(() => {})
          }
          await rmdir(directory).catch(() => {})
        }
        throw error
      }
    } finally {
      this.#busy.delete(id)
    }
  }

  async #saveProduct(product: MediaProduct, directory: string, identity: string, written: Set<string>, outputs: FileIdentity[]): Promise<void> {
    if (!MEDIA_FILENAME.test(product.filename) || written.has(product.filename) || await directoryIdentity(directory) !== identity) {
      throw new Error('The media output path is invalid or has changed.')
    }
    const path = join(directory, product.filename)
    const file = await open(path, 'wx', 0o600)
    try {
      await file.writeFile(product.data)
      await file.sync()
    } catch (error) {
      const opened = await file.stat({ bigint: true }).catch(() => undefined)
      await file.close()
      const current = await lstat(path, { bigint: true }).catch(() => undefined)
      if (opened && current?.dev === opened.dev && current.ino === opened.ino
        && await directoryIdentity(directory).catch(() => '') === identity) await unlink(path).catch(() => {})
      throw error
    } finally {
      await file.close()
    }
    if (await directoryIdentity(directory) !== identity) throw new Error('The media output directory has changed.')
    written.add(product.filename)
    outputs.push(await fileIdentity(path, product.filename, product.data))
  }

  async undo(owner: MediaOwner, id: string, requireWrite: () => void): Promise<void> {
    if (this.#busy.has(id)) throw new Error('The media job is already running.')
    this.#busy.add(id)
    try {
      const job = await this.#load(owner, id)
      await canonicalWorkspace(owner.root)
      const directory = join(owner.root, job.receipt.folder)
      const identity = await directoryIdentity(directory).catch(error => missing(error) ? undefined : Promise.reject(error))
      if (identity === undefined) return
      if (identity !== job.directoryId) throw new Error('The media output directory has changed.')
      const expected = new Set(job.outputs.map(output => output.name))
      const actual = await readdir(directory)
      if (actual.some(name => !expected.has(name))) throw new Error('The media output folder contains other files.')
      for (const output of job.outputs) await validOutput(join(directory, output.name), output)
      for (const output of job.outputs) {
        requireWrite()
        if (await directoryIdentity(directory) !== identity) throw new Error('The media output directory has changed.')
        const path = join(directory, output.name)
        if (await validOutput(path, output)) await unlink(path)
      }
      requireWrite()
      await rmdir(directory)
    } finally {
      this.#busy.delete(id)
    }
  }
}