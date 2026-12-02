import { constants, type BigIntStats } from 'node:fs'
import { lstat, mkdir, open, opendir, realpath, rmdir, unlink } from 'node:fs/promises'
import { isAbsolute, join, posix, relative } from 'node:path'
import { leaf, MAX_ENTRIES, MAX_INPUT_BYTES, requireDistinctPaths, safePath, type ArtifactEntry } from './paths.ts'

type NodeIdentity = { path: string; stats: BigIntStats }
type ScopeCheck = () => void

function sameNode(left: BigIntStats, right: BigIntStats): boolean {
  return left.dev === right.dev && left.ino === right.ino && left.birthtimeNs === right.birthtimeNs
}

function unchangedFile(left: BigIntStats, right: BigIntStats): boolean {
  return sameNode(left, right) && right.isFile() && right.nlink === 1n && left.size === right.size
    && left.mtimeNs === right.mtimeNs && left.ctimeNs === right.ctimeNs
}

async function canonicalNode(path: string): Promise<NodeIdentity> {
  const stats = await lstat(path, { bigint: true })
  if (stats.isSymbolicLink() || !(stats.isDirectory() || (stats.isFile() && stats.nlink === 1n))) {
    throw new Error('Workspace links and special files are not supported.')
  }
  if (relative(path, await realpath(path)) !== '' || !sameNode(stats, await lstat(path, { bigint: true }))) {
    throw new Error('Workspace path changed or is not canonical.')
  }
  return { path, stats }
}

function enoent(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT'
}

const noFollow = process.platform === 'win32' ? 0 : (constants.O_NOFOLLOW ?? 0)
const nonBlocking = process.platform === 'win32' ? 0 : (constants.O_NONBLOCK ?? 0)

// A file can keep the same identity while another application edits it. On
// failure, remove only the bytes this writer produced, including a short write.
async function matchesOutput(node: NodeIdentity, bytes: Uint8Array, complete: boolean): Promise<boolean> {
  const size = Number(node.stats.size)
  if (size > bytes.length || (complete && size !== bytes.length)) return false
  const file = await open(node.path, constants.O_RDONLY | noFollow | nonBlocking)
  try {
    if (!unchangedFile(node.stats, await file.stat({ bigint: true }))) return false
    const chunk = Buffer.allocUnsafe(Math.min(size, 64 * 1024))
    for (let offset = 0; offset < size;) {
      const { bytesRead } = await file.read(chunk, 0, Math.min(chunk.length, size - offset), offset)
      if (!bytesRead || !chunk.subarray(0, bytesRead).equals(bytes.subarray(offset, offset + bytesRead))) return false
      offset += bytesRead
    }
    return unchangedFile(node.stats, await file.stat({ bigint: true }))
  } finally { await file.close() }
}

export class Workspace {
  private readonly root: NodeIdentity
  private readonly checkScope: ScopeCheck
  private readonly signal: AbortSignal

  private constructor(root: NodeIdentity, checkScope: ScopeCheck, signal: AbortSignal) {
    this.root = root
    this.checkScope = checkScope
    this.signal = signal
  }

  static async capture(rootPath: string, checkScope: ScopeCheck, signal: AbortSignal): Promise<Workspace> {
    signal.throwIfAborted()
    checkScope()
    if (!isAbsolute(rootPath)) throw new Error('Utility operations require an absolute workspace root.')
    const root = await canonicalNode(rootPath)
    if (!root.stats.isDirectory()) throw new Error('Workspace root must be a directory.')
    const workspace = new Workspace(root, checkScope, signal)
    await workspace.check()
    return workspace
  }

  private async checkRoot(): Promise<void> {
    const current = await canonicalNode(this.root.path)
    if (!current.stats.isDirectory() || !sameNode(this.root.stats, current.stats)) throw new Error('Workspace identity changed.')
  }

  async check(): Promise<void> {
    this.signal.throwIfAborted()
    this.checkScope()
    await this.checkRoot()
    this.signal.throwIfAborted()
    this.checkScope()
  }

  private async locate(path: string, tracked?: ReadonlyMap<string, NodeIdentity>): Promise<NodeIdentity> {
    await this.checkRoot()
    if (path === '') return this.root
    const parts = safePath(path).split('/')
    let node = this.root
    for (const [index, part] of parts.entries()) {
      if (!node.stats.isDirectory()) throw new Error('Workspace parent must be a real directory.')
      node = await canonicalNode(join(node.path, part))
      const expected = tracked?.get(parts.slice(0, index + 1).join('/'))
      if (expected && !sameNode(expected.stats, node.stats)) throw new Error('Workspace output directory identity changed.')
    }
    return node
  }

  async readFile(path: string, maximum: number): Promise<Uint8Array<ArrayBuffer>> {
    path = safePath(path)
    await this.check()
    const before = await this.locate(path)
    if (!before.stats.isFile() || before.stats.size > BigInt(maximum)) {
      throw new Error('Input must be a regular workspace file within the size limit.')
    }
    const file = await open(before.path, constants.O_RDONLY | noFollow | nonBlocking)
    try {
      if (!unchangedFile(before.stats, await file.stat({ bigint: true }))
        || !unchangedFile(before.stats, (await this.locate(path)).stats)) throw new Error('Workspace input changed before reading.')
      await this.check()
      const bytes = new Uint8Array(Number(before.stats.size))
      let offset = 0
      while (offset < bytes.byteLength) {
        this.signal.throwIfAborted()
        const { bytesRead } = await file.read(bytes, offset, Math.min(bytes.byteLength - offset, 1024 * 1024), offset)
        if (!bytesRead) break
        offset += bytesRead
      }
      if (offset !== bytes.byteLength || !unchangedFile(before.stats, await file.stat({ bigint: true }))
        || !unchangedFile(before.stats, (await this.locate(path)).stats)) throw new Error('Workspace input changed while reading.')
      await this.check()
      return bytes
    } finally {
      await file.close()
    }
  }

  async readArchiveInputs(paths: readonly string[]): Promise<ArtifactEntry[]> {
    const files: ArtifactEntry[] = []
    let remaining = MAX_INPUT_BYTES
    const visit = async (path: string): Promise<void> => {
      await this.check()
      if (files.length >= MAX_ENTRIES) throw new Error('ZIP input exceeds 128 entries.')
      const before = await this.locate(path)
      if (!before.stats.isDirectory()) {
        const bytes = await this.readFile(path, remaining)
        remaining -= bytes.byteLength
        files.push({ path, bytes })
        return
      }
      files.push({ path })
      const directory = await opendir(before.path)
      for await (const child of directory) {
        this.signal.throwIfAborted()
        if (!sameNode(before.stats, (await this.locate(path)).stats)) throw new Error('ZIP input directory identity changed.')
        await visit(safePath(`${path}/${leaf(child.name)}`))
      }
      if (!sameNode(before.stats, (await this.locate(path)).stats)) throw new Error('ZIP input directory identity changed.')
    }
    for (const input of paths) await visit(safePath(input))
    requireDistinctPaths(files.map(({ path, bytes }) => ({ path, directory: !bytes })))
    return files
  }

  async requireNewDestination(destination: string): Promise<void> {
    const path = safePath(destination)
    const parent = posix.dirname(path)
    await this.check()
    const directory = await this.locate(parent === '.' ? '' : parent)
    if (!directory.stats.isDirectory()) throw new Error('The output parent must be a real directory.')
    try { await lstat(join(directory.path, posix.basename(path))) } catch (error) {
      if (enoent(error)) return
      throw error
    }
    throw new Error('Choose a new output directory. The destination already exists.')
  }

  /** Claim a new directory and every file with exclusive creation. Clean up only our own entries on failure. */
  async writeNewTree(destination: string, entries: readonly ArtifactEntry[]): Promise<void> {
    destination = safePath(destination)
    requireDistinctPaths(entries.map(({ path, bytes }) => ({ path, directory: !bytes })))
    for (const { path } of entries) safePath(`${destination}/${path}`)
    const owned = new Map<string, NodeIdentity>()
    const outputs = new Map<string, { bytes: Uint8Array; complete: boolean }>()
    const parentOf = (path: string) => path.includes('/') ? posix.dirname(path) : ''
    const parentPath = parentOf(destination)
    const parent = await this.locate(parentPath)
    const tracked = new Map([[parentPath, parent]])
    const createDir = async (path: string): Promise<void> => {
      await this.check()
      const parent = await this.locate(parentOf(path), tracked)
      const target = join(parent.path, posix.basename(path))
      this.signal.throwIfAborted()
      this.checkScope()
      await mkdir(target, { mode: 0o700 })
      const node = await canonicalNode(target)
      owned.set(path, node)
      tracked.set(path, node)
      await this.locate(path, tracked)
    }
    const ensureDir = async (path: string): Promise<void> => {
      if (owned.has(path)) return
      await ensureDir(parentOf(path))
      await createDir(path)
    }
    try {
      await createDir(destination)
      for (const entry of entries) {
        const path = safePath(`${destination}/${entry.path}`)
        if (!entry.bytes) { await ensureDir(path); continue }
        const ancestor = parentOf(path)
        await ensureDir(ancestor)
        await this.check()
        const parent = await this.locate(ancestor, tracked)
        const target = join(parent.path, posix.basename(path))
        this.signal.throwIfAborted()
        this.checkScope()
        const file = await open(target, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | noFollow, 0o600)
        try {
          const stats = await file.stat({ bigint: true })
          owned.set(path, { path: target, stats })
          const output = { bytes: entry.bytes, complete: false }
          outputs.set(path, output)
          if (!sameNode(stats, (await this.locate(path, tracked)).stats)) throw new Error('Workspace output changed before writing.')
          await this.check()
          await file.writeFile(entry.bytes, { signal: this.signal })
          output.complete = true
          if (!sameNode(stats, (await this.locate(path, tracked)).stats)) throw new Error('Workspace output changed while writing.')
        } finally {
          await file.close()
        }
      }
      await this.locate(destination, tracked)
      await this.check()
    } catch (error) {
      let incomplete = false
      for (const [path, node] of [...owned].reverse()) {
        try {
          const current = await this.locate(path, tracked)
          if (!sameNode(node.stats, current.stats)) continue
          const output = outputs.get(path)
          if (output && (!await matchesOutput(current, output.bytes, output.complete)
            || !unchangedFile(current.stats, (await this.locate(path, tracked)).stats))) {
            incomplete = true
            continue
          }
          await (node.stats.isDirectory() ? rmdir(node.path) : unlink(node.path))
        } catch (cleanupError) {
          if (!enoent(cleanupError)) incomplete = true
        }
      }
      if (incomplete) throw new Error('Utility output could not be fully cleaned up.', { cause: error })
      throw error
    }
  }
}
