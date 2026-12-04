/**
 * SFTP transfers: upload (file or recursive tree), single-file download, and
 * remote directory listing. Every channel is opened once per operation and
 * released exactly once so sshd's MaxSessions cap is never exhausted.
 */

import { existsSync, readdirSync, statSync } from 'node:fs'
import { stat } from 'node:fs/promises'
import { dirname, join, relative, resolve as resolvePath } from 'node:path'
import type { Client, SFTPWrapper } from 'ssh2'
import { reportTransferProgress, type RemoteDirEntry, type TransferProgress } from '../protocol.ts'
import { withClient, type PoolEngine } from './connection-pool.ts'
import { commitStagedDownload } from './staged-download.ts'

/** Walk a local directory, collecting relative paths of every file. */
export function walkLocalDir(root: string): string[] {
  const files: string[] = []
  const visit = (dir: string): void => {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name)
      const stat = statSync(full)
      if (stat.isDirectory()) visit(full)
      else if (stat.isFile()) files.push(relative(root, full).split(/[\\/]/).join('/'))
    }
  }
  visit(root)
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
  // Remote paths must be absolute: the mkdir chain and fastPut must agree
  // on one resolution (relative paths previously created dirs at the root).
  if (!remotePath.startsWith('/')) {
    throw new Error('remotePath must be an absolute path (got \'' + remotePath + '\')')
  }
  const local = resolvePath(localPath)
  if (!existsSync(local)) throw new Error('local path not found: \'' + localPath + '\'')
  return withClient(engine, alias, (client) => withSftp(client, async (sftp) => {
    const stat = statSync(local)
    let files: string[]
    if (stat.isDirectory()) {
      if (!recursive) throw new Error('\'' + localPath + '\' is a directory — enable recursive upload')
      files = walkLocalDir(local)
      await ensureRemoteDir(sftp, remotePath)
    } else {
      files = ['']
      await ensureRemoteDir(sftp, dirname(remotePath))
    }
    let bytes = 0
    for (const rel of files) {
      const src = rel === '' ? local : join(local, rel)
      // Remote paths always use forward slashes; normalize any OS separators.
      const remoteRel = rel.split(/[\\/]/).join('/')
      const dst = rel === '' ? remotePath : remotePath.replace(/\/$/, '') + '/' + remoteRel
      bytes += await uploadFile(sftp, src, dst, engine.opts.sftpConcurrency, onProgress)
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
  return withClient(engine, alias, (client) => withSftp(client, async (sftp) => {
    const remote = await new Promise<{ isDirectory: () => boolean; size: number }>((resolve, reject) => {
      sftp.stat(remotePath, (error, stats) => error == null ? resolve(stats) : reject(error))
    })
    if (remote.isDirectory()) {
      throw new Error('\'' + remotePath + '\' is a directory — directory download is not supported yet (download individual files)')
    }
    const progress = transferMeter(remotePath, onProgress)
    try {
      const bytes = await commitStagedDownload(resolvePath(localPath), async stagedFile => {
        await transfer(finish => sftp.fastGet(remotePath, stagedFile, { concurrency: engine.opts.sftpConcurrency, step: progress.step }, finish))
        const bytes = (await stat(stagedFile)).size
        const observed = progress.latest()
        const expected = observed?.total ?? remote.size
        if (bytes !== expected || (observed && bytes !== observed.transferred)) {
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
  return withClient(engine, alias, (client) => withSftp(client, async (sftp) => {
    return await new Promise((resolve, reject) => {
      sftp.readdir(path, (error, list) => {
        if (error !== undefined) {
          reject(error)
          return
        }
        const entries: RemoteDirEntry[] = list.map(item => ({
          name: item.filename,
          type: item.attrs.isDirectory() ? 'dir' : item.attrs.isFile() ? 'file' : 'other',
          size: item.attrs.size,
          mtimeMs: item.attrs.mtime * 1000,
          mode: item.attrs.mode,
        }))
        resolve(entries)
      })
    })
  }))
}

/**
 * Open one SFTP channel, run the operation, and release the channel exactly
 * once when the operation settles (success or error). ssh2 keeps each
 * subsystem channel open until end(); without this, every transfer leaks a
 * channel until sshd's MaxSessions cap makes all later opens fail.
 */
async function withSftp<T>(client: Client, run: (sftp: SFTPWrapper) => Promise<T>): Promise<T> {
  const sftp = await sftpChannel(client)
  let ended = false
  const endOnce = (): void => {
    if (ended) return
    ended = true
    try { sftp.end() } catch { /* channel already closed */ }
  }
  // The channel can also close underneath us (peer reset, timeout); the
  // guard makes the finally below a no-op instead of ending it twice.
  sftp.once('close', endOnce)
  try {
    return await run(sftp)
  } finally {
    endOnce()
  }
}

function sftpChannel(client: Client): Promise<SFTPWrapper> {
  return new Promise((resolve, reject) => {
    client.sftp((error, sftp) => error !== undefined ? reject(error) : resolve(sftp))
  })
}

/** Create a remote directory chain (stat-then-mkdir per segment). */
function ensureRemoteDir(sftp: SFTPWrapper, remote: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const segments = remote.replace(/^\/+/, '').split('/').filter(segment => segment !== '')
    const walk = (index: number): void => {
      if (index >= segments.length) {
        resolve()
        return
      }
      const current = '/' + segments.slice(0, index + 1).join('/')
      sftp.stat(current, (statError) => {
        if (statError === undefined) {
          walk(index + 1)
          return
        }
        // Statting a missing path fails; mkdir it (idempotent because the
        // stat check runs first — some sftp servers throw on EEXIST).
        sftp.mkdir(current, (mkdirError) => {
          if (mkdirError !== undefined) {
            reject(mkdirError)
            return
          }
          walk(index + 1)
        })
      })
    }
    walk(0)
  })
}

function transfer(start: (finish: (error?: Error | null) => void) => void): Promise<void> {
  return new Promise((resolve, reject) => start(error => error == null ? resolve() : reject(error)))
}

function transferMeter(file: string, onProgress?: (progress: TransferProgress) => void) {
  let sample: { transferred: number; total: number } | undefined
  let lastBytes = 0
  let lastReported = performance.now()
  const emit = (frame: Omit<TransferProgress, 'file'>): void => reportTransferProgress(onProgress, { file, ...frame })
  return {
    latest: () => sample,
    start(total: number) { emit({ phase: 'transferring', transferred: 0, total, percent: 0 }) },
    step(transferred: number, _chunk: number, total: number) {
      sample = { transferred, total }
      if (!onProgress) return
      const now = performance.now()
      const elapsedMs = now - lastReported
      if (elapsedMs < 100 && transferred < total) return
      emit({ phase: 'transferring', transferred, total,
        percent: total > 0 ? Math.round(transferred / total * 1000) / 10 : 0,
        speedBps: elapsedMs > 0 ? Math.round((transferred - lastBytes) * 1000 / elapsedMs) : undefined })
      lastBytes = transferred
      lastReported = now
    },
    done(bytes: number) { emit({ phase: 'done', transferred: bytes, total: bytes, percent: 100 }) },
    failed(error: unknown) { emit({ phase: 'error', transferred: 0, total: 0, percent: 0, error: String(error) }) },
  }
}

async function uploadFile(sftp: SFTPWrapper, src: string, dst: string, concurrency: number, onProgress?: (progress: TransferProgress) => void): Promise<number> {
  const progress = transferMeter(dst, onProgress)
  const initialBytes = (await stat(src)).size
  progress.start(initialBytes)
  try {
    await transfer(finish => sftp.fastPut(src, dst, { concurrency, step: progress.step }, finish))
    const bytes = progress.latest()?.transferred ?? 0
    progress.done(bytes)
    return bytes
  } catch (error) {
    progress.failed(error)
    throw error
  }
}
