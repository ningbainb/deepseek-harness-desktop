/**
 * SFTP transfers: upload (file or recursive tree), single-file download, and
 * remote directory listing. Every channel is opened once per operation and
 * released exactly once so sshd's MaxSessions cap is never exhausted.
 */

import { existsSync, lstatSync, readdirSync, statSync } from 'node:fs'
import { stat } from 'node:fs/promises'
import { dirname, join, relative, resolve as resolvePath } from 'node:path'
import type { FileEntryWithStats, Stats } from 'ssh2'
import { reportTransferProgress, type RemoteDirEntry, type TransferProgress } from '../protocol.ts'
import { withClient, type PoolEngine } from './connection-pool.ts'
import { receiveSftpFile, sendSftpFile } from './sftp-copy.ts'
import { withSftp, type SftpRequest, type SftpSession } from './sftp-session.ts'
import { commitStagedDownload } from './staged-download.ts'

const MAX_WALK_DEPTH = 64

/** Walk a local directory, collecting relative paths of every regular file without following symlinks. */
export function walkLocalDir(root: string): string[] {
  const files: string[] = []
  const visited = new Set<string>()
  const rootStat = lstatSync(root)
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) return files
  visited.add(`${rootStat.dev}:${rootStat.ino}`)
  const visit = (dir: string, depth: number): void => {
    if (depth > MAX_WALK_DEPTH) return
    for (const name of readdirSync(dir)) {
      const full = join(dir, name)
      const stat = lstatSync(full)
      if (stat.isSymbolicLink()) continue
      if (stat.isDirectory()) {
        const key = `${stat.dev}:${stat.ino}`
        if (visited.has(key)) continue
        visited.add(key)
        visit(full, depth + 1)
      } else if (stat.isFile()) {
        files.push(relative(root, full).split(/[\\/]/).join('/'))
      }
    }
  }
  visit(root, 0)
  return files
}

/** Upload one local file (or directory tree) to a remote path. */
export async function upload(
  engine: PoolEngine,
  alias: string,
  localPath: string,
  remotePath: string,
  recursive: boolean,
  onProgress?: (progress: TransferProgress) => void,
): Promise<{ bytes: number; files: number }> {
  // Remote paths must be absolute: directory creation and upload must agree
  // on one resolution (relative paths previously created dirs at the root).
  if (!remotePath.startsWith('/')) {
    throw new Error('remotePath must be an absolute path (got \'' + remotePath + '\')')
  }
  const local = resolvePath(localPath)
  if (!existsSync(local)) throw new Error('local path not found: \'' + localPath + '\'')
  return withClient(engine, alias, (client) => withSftp(client, async session => {
    const { request } = session
    const stat = statSync(local)
    let files: string[]
    if (stat.isDirectory()) {
      if (!recursive) throw new Error('\'' + localPath + '\' is a directory — enable recursive upload')
      files = walkLocalDir(local)
      await ensureRemoteDir(request, remotePath)
    } else {
      files = ['']
      await ensureRemoteDir(request, dirname(remotePath))
    }
    let bytes = 0
    for (const rel of files) {
      const src = rel === '' ? local : join(local, rel)
      // Remote paths always use forward slashes; normalize any OS separators.
      const remoteRel = rel.split(/[\\/]/).join('/')
      const dst = rel === '' ? remotePath : remotePath.replace(/\/$/, '') + '/' + remoteRel
      bytes += await uploadFile(session, src, dst, engine.opts.sftpConcurrency, onProgress)
    }
    return { bytes, files: files.length }
  }))
}

/** Download one remote file to a local path. */
export async function download(
  engine: PoolEngine,
  alias: string,
  remotePath: string,
  localPath: string,
  onProgress?: (progress: TransferProgress) => void,
): Promise<{ bytes: number }> {
  return withClient(engine, alias, (client) => withSftp(client, async session => {
    const { request } = session
    const progress = transferMeter(remotePath, onProgress)
    try {
      const remote = await request<Stats>((sftp, finish) => sftp.stat(remotePath, finish))
      if (remote.isDirectory()) {
        throw new Error('\'' + remotePath + '\' is a directory — directory download is not supported yet (download individual files)')
      }
      const bytes = await commitStagedDownload(resolvePath(localPath), async stagedFile => {
        const received = await receiveSftpFile(session, remotePath, stagedFile, engine.opts.sftpConcurrency, progress.step)
        const bytes = (await stat(stagedFile)).size
        // A path that became empty between STAT and OPEN must not erase an existing download.
        if (bytes !== received || (received === 0 && remote.size !== 0)) {
          throw new Error('SFTP download length did not match the remote transfer')
        }
        return bytes
      })
      progress.done(bytes)
      return { bytes }
    } catch (error) {
      progress.failed(error)
      throw error
    }
  }))
}

/** List a remote directory (file browser). */
export async function ls(engine: PoolEngine, alias: string, path: string): Promise<RemoteDirEntry[]> {
  return withClient(engine, alias, (client) => withSftp(client, async ({ request }) => {
    const list = await request<FileEntryWithStats[]>((sftp, finish) => sftp.readdir(path, finish))
    return list.map(item => ({
      name: item.filename,
      type: item.attrs.isDirectory() ? 'dir' : item.attrs.isFile() ? 'file' : 'other',
      size: item.attrs.size,
      mtimeMs: item.attrs.mtime * 1000,
      mode: item.attrs.mode,
    }))
  }))
}

/** Create a remote directory chain (stat-then-mkdir per segment). */
async function ensureRemoteDir(request: SftpRequest, remote: string): Promise<void> {
  let directory = ''
  for (const segment of remote.split('/').filter(Boolean)) {
    directory += '/' + segment
    try {
      await request<Stats>((sftp, finish) => sftp.stat(directory, finish))
    } catch {
      await request<void>((sftp, finish) => sftp.mkdir(directory, finish))
    }
  }
}

function transferMeter(file: string, onProgress?: (progress: TransferProgress) => void) {
  let lastBytes = 0
  let lastReported = performance.now()
  let settled = false
  const emit = (frame: Omit<TransferProgress, 'file'>): void => reportTransferProgress(onProgress, { file, ...frame })
  return {
    step(transferred: number, total: number) {
      if (settled) return
      if (!onProgress) return
      if (transferred === 0) {
        emit({ phase: 'transferring', transferred: 0, total, percent: 0 })
        return
      }
      const now = performance.now()
      const elapsedMs = now - lastReported
      if (elapsedMs < 100 && transferred < total) return
      emit({ phase: 'transferring', transferred, total,
        percent: total > 0 ? Math.round(transferred / total * 1000) / 10 : 0,
        speedBps: elapsedMs > 0 ? Math.round((transferred - lastBytes) * 1000 / elapsedMs) : undefined })
      lastBytes = transferred
      lastReported = now
    },
    done(bytes: number) {
      settled = true
      emit({ phase: 'done', transferred: bytes, total: bytes, percent: 100 })
    },
    failed(error: unknown) {
      settled = true
      emit({ phase: 'error', transferred: 0, total: 0, percent: 0, error: String(error) })
    },
  }
}

async function uploadFile(session: SftpSession, src: string, dst: string, concurrency: number, onProgress?: (progress: TransferProgress) => void): Promise<number> {
  const progress = transferMeter(dst, onProgress)
  try {
    const bytes = await sendSftpFile(session, src, dst, concurrency, progress.step)
    progress.done(bytes)
    return bytes
  } catch (error) {
    progress.failed(error)
    throw error
  }
}
