import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { link, lstat, mkdtemp, mkdir, readFile, readdir, rm, unlink, writeFile } from 'node:fs/promises'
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
  it('reopens a complete play published just before the restore process exits', async () => {
    const child = spawnSync(process.execPath, ['--experimental-transform-types', '--input-type=module', '--eval', `
      import fs from 'node:fs/promises'
      import { syncBuiltinESMExports } from 'node:module'
      const [moduleUrl, root, input] = process.argv.slice(1)
      const records = JSON.parse(input)
      const publish = fs.link
      fs.link = async (...args) => { await publish(...args); process.exit(73) }
      syncBuiltinESMExports()
      const { NingbaiusePlayStore } = await import(moduleUrl)
      await new NingbaiusePlayStore(root).restoreSync(records[0].scope, records, () => true)
    `, new URL('../src/ningbaiuse-play-store.ts', import.meta.url).href, root, JSON.stringify([{ scope, id, play }])],
    { encoding: 'utf8', timeout: 10_000 })
    expect(child.status, child.stderr).toBe(73)
    expect((await lstat(file)).nlink).toBe(2)
    const unrelated = join(folder, randomUUID() + '.tmp')
    await writeFile(unrelated, 'unrelated')
    const reopened = new NingbaiusePlayStore(root)
    const record = [{ scope, id, play }]
    expect(await reopened.read(scope, id)).toEqual(play)
    expect(await reopened.restoreSync(scope, record, available)).toEqual({ added: 0, skipped: 1 })
    expect(await reopened.exportSync(scope)).toEqual(record)
    expect(await readFile(unrelated, 'utf8')).toBe('unrelated')
  })

  it('retains ordinary replay reads but excludes hard links outside the owner folder from sync', async () => {
    await store.write(scope, id, play, available)
    await link(file, join(root, randomUUID() + '.tmp'))
    expect(await store.read(scope, id)).toEqual(play)
    const record = [{ scope, id, play }]
    await expect(store.exportSync(scope)).rejects.toThrow()
    await expect(store.restoreSync(scope, record, available)).rejects.toThrow()
    await link(file, join(folder, randomUUID() + '.tmp'))
    await expect(store.exportSync(scope)).rejects.toThrow()
    await expect(store.restoreSync(scope, record, available)).rejects.toThrow()
  })

  it('keeps the locally updated locator when restoring the same play ID after a queued write', async () => {
    const updated = { ...play, locators: { [group]: { [control]: '1'.repeat(64) } } }
    const pending = store.write(scope, id, updated, available)
    const restore = store.restoreSync(scope, [{ scope, id, play }], available)
    await pending
    expect(await restore).toEqual({ added: 0, skipped: 1 })
    expect(await store.exportSync(scope)).toEqual([{ scope, id, play: updated }])
  })

})
