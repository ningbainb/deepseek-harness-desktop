import { open, type FileHandle } from 'node:fs/promises'
import type { Stats } from 'ssh2'
import { DEFAULTS } from './connection-pool.ts'
import type { SftpRequest, SftpSession } from './sftp-session.ts'

type TransferObserver = (bytes: number, total: number) => void
type FileRange = (buffer: Buffer, position: number) => Promise<number>
const chunkBytes = 32 * 1024

export async function receiveSftpFile(
  { request, abort }: SftpSession, remotePath: string, localPath: string, concurrency: number, progress: TransferObserver,
): Promise<number> {
  return withRemoteFile(request, remotePath, 'r', async remote => {
    const attrs = await request<Stats>((sftp, finish) => sftp.fstat(remote, finish))
      .catch(() => request<Stats>((sftp, finish) => sftp.stat(remotePath, finish)))
    const local = await open(localPath, 'w')
    try {
      return await copyRanges(
        (buffer, position) => request<number>((sftp, finish) => sftp.read(remote, buffer, 0, buffer.length, position, finish)),
        (buffer, position) => writeLocal(local, buffer, position),
        attrs.size, concurrency, progress, abort,
      )
    } finally {
      await local.close()
    }
  })
}

export async function sendSftpFile(
  { request, abort }: SftpSession, localPath: string, remotePath: string, concurrency: number, progress: TransferObserver,
): Promise<number> {
  const local = await open(localPath, 'r')
  try {
    const { size } = await local.stat()
    progress(0, size)
    return await withRemoteFile(request, remotePath, 'w', async remote => {
      const copied = await copyRanges(
        async (buffer, position) => (await local.read(buffer, 0, buffer.length, position)).bytesRead,
        async (buffer, position) => {
          await request<void>((sftp, finish) => sftp.write(remote, buffer, 0, buffer.length, position, finish))
          return buffer.length
        },
        size, concurrency, progress, abort,
      )
      // After the remote CLOSE is acknowledged no local I/O remains pending.
      await local.close()
      return copied
    })
  } finally {
    await local.close().catch(() => {})
  }
}

async function withRemoteFile<T>(
  request: SftpRequest, path: string, mode: 'r' | 'w', use: (handle: Buffer) => Promise<T>,
): Promise<T> {
  const handle = await request<Buffer>((sftp, finish) => sftp.open(path, mode, finish))
  const close = () => request<void>((sftp, finish) => sftp.close(handle, finish))
  let result: T
  try {
    result = await use(handle)
  } catch (error) {
    await close().catch(() => {})
    throw error
  }
  await close()
  return result
}

async function writeLocal(file: FileHandle, buffer: Buffer, position: number): Promise<number> {
  return (await file.write(buffer, 0, buffer.length, position)).bytesWritten
}

async function copyRanges(
  read: FileRange, write: FileRange, size: number, concurrency: number, progress: TransferObserver, abort: SftpSession['abort'],
): Promise<number> {
  if (!Number.isSafeInteger(size) || size < 0) throw new Error('SFTP source did not report a valid file size')
  // Distinct ranges can run in parallel, while each worker owns a bounded buffer.
  const workers = Number.isFinite(concurrency) && concurrency >= 1 ? Math.floor(concurrency) : DEFAULTS.sftpConcurrency
  const slots = Math.min(workers, Math.ceil(size / chunkBytes))
  let offset = 0
  let copied = 0
  let failure: { error: unknown } | undefined
  await Promise.all(Array.from({ length: slots }, async () => {
    try {
      const buffer = Buffer.allocUnsafe(chunkBytes)
      while (!failure && offset < size) {
        const position = offset
        const length = Math.min(size - position, chunkBytes)
        offset += length
        const chunk = buffer.subarray(0, length)
        await completeRange(read, chunk, position, 'SFTP source ended before the reported file size')
        if (failure) break
        await completeRange(write, chunk, position, 'SFTP destination did not write the full range')
        copied += length
        if (!failure) progress(copied, size)
      }
    } catch (error) {
      if (!failure) {
        failure = { error }
        abort(error)
      }
    }
  }))
  // Every worker has drained before the caller closes either file handle.
  if (failure) throw failure.error
  return copied
}

async function completeRange(operation: FileRange, buffer: Buffer, position: number, message: string): Promise<void> {
  for (let offset = 0; offset < buffer.length;) {
    const count = await operation(buffer.subarray(offset), position + offset)
    if (!Number.isSafeInteger(count) || count <= 0 || count > buffer.length - offset) throw new Error(message)
    offset += count
  }
}
