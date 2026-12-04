import { constants } from 'node:fs'
import { copyFile, link, lstat, mkdir, mkdtemp, open, realpath, rmdir, unlink, type FileHandle } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { runOrderedFileOperation } from '../ordered-file-operation.mjs'

export async function commitStagedDownload(path: string, receive: (stagingFile: string) => Promise<number>): Promise<number> {
  await mkdir(dirname(path), { recursive: true })
  const directory = await realpath(dirname(path))
  const destination = join(directory, basename(path))
  const overwriting = await lstatIfPresent(destination) !== undefined
  const stagingDirectory = await mkdtemp(join(overwriting ? tmpdir() : directory, '.dsh-sftp-'))
  const stagingFile = join(stagingDirectory, 'download')
  try {
    const bytes = await receive(stagingFile)
    const existing = await runOrderedFileOperation(destination, async target => {
      let byName = await lstatIfPresent(target)
      if (!byName) {
        if (overwriting) throw new Error('SFTP download destination disappeared during the transfer')
        if (await publishNewFile(stagingFile, target)) return undefined
        byName = await lstat(target)
      }
      if (!byName.isFile() && !byName.isSymbolicLink()) throw new Error('SFTP download destination is not a regular file')
      // Let the OS resolve the link, including a missing final target as before.
      const flags = constants.O_RDWR | constants.O_NONBLOCK | (byName.isSymbolicLink() ? constants.O_CREAT : 0)
      return open(target, flags)
    })
    if (existing) {
      try {
        const info = await existing.stat({ bigint: true })
        if (!info.isFile()) throw new Error('SFTP download destination is not a regular file')
        // Distinct hard-link names must serialize writes to the same file.
        const fileIdentity = join(tmpdir(), '.dsh-sftp-inodes', `${info.dev}-${info.ino}`)
        await runOrderedFileOperation(fileIdentity, () => replaceContents(existing, stagingFile))
      } finally {
        await existing.close().catch(() => {})
      }
    }
    return bytes
  } finally {
    await unlink(stagingFile).catch(() => {})
    await rmdir(stagingDirectory).catch(() => {})
  }
}

function lstatIfPresent(path: string) {
  return lstat(path).catch(error => {
    if (error.code !== 'ENOENT') throw error
    return undefined
  })
}

async function publishNewFile(stagingFile: string, target: string): Promise<boolean> {
  try {
    try {
      await link(stagingFile, target)
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code !== 'EPERM' && code !== 'ENOTSUP' && code !== 'EOPNOTSUPP' && code !== 'ENOSYS') throw error
      // Some removable or network file systems do not support hard links.
      await copyFile(stagingFile, target, constants.COPYFILE_EXCL)
    }
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false
    throw error
  }
}

async function replaceContents(destination: FileHandle, stagingFile: string): Promise<void> {
  // Preserve the original file's hard links, owner, and access controls.
  const directory = await mkdtemp(join(tmpdir(), 'dsh-sftp-previous-'))
  const previousFile = join(directory, 'previous')
  let preserveBackup = false
  try {
    const previous = await open(previousFile, 'wx+', 0o600)
    try {
      await copyContents(destination, previous)
      const staging = await open(stagingFile, 'r')
      let failure: Error | undefined
      try {
        await copyContents(staging, destination)
        await destination.sync()
      } catch (error) {
        failure = error instanceof Error ? error : new Error(String(error))
        try {
          await copyContents(previous, destination)
          await destination.sync()
        } catch (restoreError) {
          preserveBackup = true
          failure = new AggregateError([error, restoreError], `SFTP download failed and could not restore the local file. Backup: ${previousFile}`)
        }
      } finally {
        await staging.close().catch(() => {})
      }
      try {
        await destination.close()
      } catch (closeError) {
        preserveBackup = true
        throw new AggregateError(failure ? [failure, closeError] : [closeError], `SFTP download could not close the local file. Backup: ${previousFile}`)
      }
      if (failure) throw failure
    } finally {
      await previous.close()
    }
  } finally {
    if (!preserveBackup) {
      await unlink(previousFile).catch(() => {})
      await rmdir(directory).catch(() => {})
    }
  }
}

async function copyContents(source: FileHandle, destination: FileHandle): Promise<void> {
  const buffer = Buffer.allocUnsafe(64 * 1024)
  let position = 0
  for (;;) {
    const { bytesRead } = await source.read(buffer, 0, buffer.length, position)
    if (bytesRead === 0) break
    let offset = 0
    while (offset < bytesRead) {
      const { bytesWritten } = await destination.write(buffer, offset, bytesRead - offset, position + offset)
      if (bytesWritten === 0) throw new Error('SFTP download could not write the local file')
      offset += bytesWritten
    }
    position += bytesRead
  }
  await destination.truncate(position)
}
