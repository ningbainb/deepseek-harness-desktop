import { lstat, mkdir } from 'node:fs/promises'
import { dirname } from 'node:path'
import { withFileLock } from '@deepseek-ai/dsh-atomic-write'
import { runOrderedFileOperation } from '../ordered-file-operation.mjs'

export function updateAcpFile<T>(path: string, update: (path: string) => Promise<T>, options: {
  dirMode?: number
  existingOnly?: boolean
} = {}): Promise<T | undefined> {
  return runOrderedFileOperation(path, async target => {
    if (options.existingOnly) {
      try { await lstat(target) } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
        throw error
      }
    } else {
      await mkdir(dirname(target), { recursive: true, mode: options.dirMode })
    }
    return withFileLock(target, () => update(target))
  })
}
