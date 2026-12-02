import { mkdtemp, mkdir, readFile, readdir, rm, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { identifyPlay, NingbaiusePlayStore, playDigest, type Play } from '../src/ningbaiuse-play-store.ts'

const scope = 'a'.repeat(64)
const group = 'b'.repeat(64)
const control = 'c'.repeat(64)
const play: Play = {
  version: 1, driver: 'playwright', surface: 'd'.repeat(64), status: 'e'.repeat(64),
  steps: [{ group, control, action: 'click' }], locators: { [group]: { [control]: 'f'.repeat(64) } },
}
const id = identifyPlay(scope, play)
const available = () => true

describe('play backup and restore against a changing local store', () => {
  let root: string
  let folder: string
  let file: string
  let store: NingbaiusePlayStore
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'dsh-play-backup-'))
    folder = join(root, playDigest(scope, 'storage'))
    file = join(folder, id + '.dshplay')
    store = new NingbaiusePlayStore(root)
  })
  afterEach(async () => { vi.restoreAllMocks(); await rm(root, { recursive: true, force: true }) })

  it('distinguishes a new owner from a file disappearing after enumeration', async () => {
    expect(await store.exportSync(scope)).toEqual([])
    await store.write(scope, id, play, available)
    const read = store.read.bind(store)
    vi.spyOn(store, 'read').mockImplementationOnce(async (...args) => {
      await unlink(file)
      return read(...args)
    })
    await expect(store.exportSync(scope)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('preserves a damaged existing file and reports incomplete restore until it is repaired', async () => {
    await mkdir(folder)
    await writeFile(file, 'interrupted local save')
    const restore = () => store.restoreSync(scope, [{ scope, id, play }], available)
    await expect(restore()).rejects.toThrow()
    expect(await readFile(file, 'utf8')).toBe('interrupted local save')
    expect(await readdir(folder)).toEqual([id + '.dshplay'])
    await unlink(file)
    expect(await restore()).toEqual({ added: 1, skipped: 0 })
    expect(await restore()).toEqual({ added: 0, skipped: 1 })
    expect(await store.exportSync(scope)).toEqual([{ scope, id, play }])
  })
})
