import { link, lstat, mkdtemp, open, readFile, realpath, rmdir, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { commitStagedDownload } from '../src/engine/staged-download.ts'

const failure = vi.hoisted(() => ({
  onMissing: undefined as ((path: string) => Promise<void>) | undefined,
  onOpen: undefined as ((path: string, handle: Awaited<ReturnType<typeof open>>) => void) | undefined,
}))

vi.mock('node:fs/promises', async importOriginal => {
  const fs = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...fs,
    async lstat(path: string) {
      try {
        return await fs.lstat(path)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') await failure.onMissing?.(path)
        throw error
      }
    },
    async open(...args: Parameters<typeof open>) {
      const handle = await fs.open(...args)
      failure.onOpen?.(String(args[0]), handle)
      return handle
    },
  }
})

let directory: string
let destination: string
let alias: string

beforeEach(async () => {
  directory = await realpath(await mkdtemp(join(tmpdir(), 'dsh-ssh-staged-test-')))
  destination = join(directory, 'destination')
  alias = join(directory, 'alias')
})

afterEach(async () => {
  failure.onMissing = undefined
  failure.onOpen = undefined
  await unlink(alias).catch(() => {})
  await unlink(destination).catch(() => {})
  await rmdir(directory)
})

async function receive(stagingFile: string): Promise<number> {
  await writeFile(stagingFile, 'received')
  return 8
}

it('updates the same file if a different writer creates the destination just before publication', async () => {
  let missing = 0
  failure.onMissing = async path => {
    if (path !== destination || ++missing !== 2) return
    await writeFile(destination, 'created during download')
    await link(destination, alias)
  }
  await expect(commitStagedDownload(destination, receive)).resolves.toBe(8)
  expect((await lstat(destination)).ino).toBe((await lstat(alias)).ino)
  expect(await readFile(alias, 'utf8')).toBe('received')
})

it('restores the prior contents when the new file cannot be synchronized', async () => {
  await writeFile(destination, 'previous contents')
  failure.onOpen = (path, handle) => {
    if (path !== destination) return
    const sync = handle.sync.bind(handle)
    handle.sync = vi.fn(sync).mockRejectedValueOnce(new Error('simulated disk sync failure'))
  }
  await expect(commitStagedDownload(destination, receive)).rejects.toThrow('simulated disk sync failure')
  expect(await readFile(destination, 'utf8')).toBe('previous contents')
})
