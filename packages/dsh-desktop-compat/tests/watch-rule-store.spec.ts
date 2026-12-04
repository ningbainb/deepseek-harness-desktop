import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { WatchRuleStore } from '../src/watch-rule-store.ts'

const coarse = vi.hoisted(() => ({ path: '' }))
vi.mock('node:fs/promises', async importOriginal => {
  const fs = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...fs,
    async lstat(path: string, options?: { bigint: true }) {
      const stats = await fs.lstat(path, options)
      if (path === coarse.path && typeof stats.size === 'bigint') {
        Object.assign(stats, { mtimeNs: 0n, ctimeNs: 0n })
      }
      return stats
    },
  }
})

interface Rule { id: string; owner: string }

const roots: string[] = []
afterEach(async () => {
  coarse.path = ''
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'dsh-watch-store-'))
  roots.push(root)
  const file = join(root, 'rules.json')
  const store = new WatchRuleStore<Rule>(file, {
    decode: value => value,
    encode: rules => rules,
    isRule: (value): value is Rule => typeof (value as Rule)?.id === 'string' && typeof (value as Rule)?.owner === 'string',
    maxRules: 5, maxBytes: 100, invalidState: 'Invalid watch rules.',
  })
  const write = (rules: Rule[]) => writeFile(file, JSON.stringify(rules))
  return { store, file, write }
}

it('uses current rule contents when an edit preserves file size and timestamps', async () => {
  const { store, file, write } = await fixture()
  coarse.path = file
  await write([{ id: 'one', owner: 'bob' }])
  await expect(store.read()).resolves.toEqual([{ id: 'one', owner: 'bob' }])
  await write([{ id: 'one', owner: 'sam' }])
  await store.update(current => ({ next: [...current, { id: 'two', owner: 'lee' }], result: undefined }))
  await expect(store.read()).resolves.toEqual([{ id: 'one', owner: 'sam' }, { id: 'two', owner: 'lee' }])

  await write([{ id: 'one', owner: 'bob' }, { id: 'two', owner: 'lee' }])
  await expect(store.read()).resolves.toEqual([{ id: 'one', owner: 'bob' }, { id: 'two', owner: 'lee' }])
})

it('preserves a replacement published while an async update is validating', async () => {
  const { store, file, write } = await fixture()
  await write([{ id: 'one', owner: 'bob' }])
  const newer = [{ id: 'one', owner: 'sam' }]

  await expect(store.update(async current => {
    await write(newer)
    return { next: [...current, { id: 'two', owner: 'lee' }], result: undefined }
  })).rejects.toThrow('Watch rules changed')
  expect(JSON.parse(await readFile(file, 'utf8'))).toEqual(newer)
  await expect(store.read()).resolves.toEqual(newer)
})

it('rechecks cancellation after selecting an edit and before publishing it', async () => {
  const { store, write } = await fixture()
  const original = [{ id: 'one', owner: 'bob' }]
  await write(original)
  const controller = new AbortController()

  await expect(store.update(() => {
    queueMicrotask(() => controller.abort())
    return {
      next: [], result: undefined,
      beforePublish: () => controller.signal.throwIfAborted(),
    }
  })).rejects.toMatchObject({ name: 'AbortError' })
  await expect(store.read()).resolves.toEqual(original)
})
