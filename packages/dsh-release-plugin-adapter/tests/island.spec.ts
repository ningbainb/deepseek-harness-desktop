import { mkdir, mkdtemp, readFile, rm, rmdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { expect, it, onTestFinished, vi } from 'vitest'
import { IslandStore } from '../src/client/whale-island/store.ts'
import { ASSET_PATH, RECORD_LIMIT, RECORD_PATH, newRecord, parseBackup, serializeBackup } from '../src/core/island.ts'
import { makeIslandAssetRoute, makeIslandRecordRoute } from '../src/host/whale-island.ts'

const app = { 'x-dsh-island': '1' }
async function fixture() {
  const dir = await mkdtemp(join(tmpdir(), 'whale-island-'))
  onTestFinished(() => rm(dir, { recursive: true, force: true }))
  return dir
}

it('serves only allowlisted assets, with scene HTML confined to sandboxed app requests', async () => {
  const dir = await fixture()
  await writeFile(join(dir, 'game.html'), '<main>game</main>')
  await writeFile(join(dir, 'maid.png'), 'preview')
  await writeFile(join(dir, 'private.txt'), 'not a scene')
  const route = makeIslandAssetRoute(pathToFileURL(dir + sep))
  const get = (file: string, headers: HeadersInit = app) =>
    route.fetch(new Request('http://localhost' + ASSET_PATH + '?file=' + encodeURIComponent(file), { headers }))
  const scene = await get('game.html')
  expect(await scene.text()).toBe('<main>game</main>')
  expect(scene.headers.get('content-type')).toBe('text/plain; charset=utf-8')
  expect(scene.headers.get('content-security-policy')).toBe("default-src 'none'; sandbox")
  expect(scene.headers.get('x-content-type-options')).toBe('nosniff')
  expect((await get('game.html', {})).status).toBe(403)
  expect((await get('maid.png', {})).headers.get('content-type')).toBe('image/png')
  expect((await get('maid.png', { ...app, 'sec-fetch-site': 'cross-site' })).status).toBe(403)
  for (const name of ['private.txt', './game.html', '../game.html', 'guide-6.svg']) expect((await get(name)).status).toBe(404)
})

it('imports saves, rejects stale or regressive writes and preserves damaged bytes before replacement', async () => {
  const dir = await fixture()
  const route = makeIslandRecordRoute(dir)
  const url = 'http://localhost' + RECORD_PATH
  const get = () => route.fetch(new Request(url, { headers: app }))
  const previous = () => route.fetch(new Request(url + '?previous=1', { headers: app }))
  const put = (revision: string, record: unknown, replace = false) => route.fetch(new Request(url, {
    method: 'POST', headers: { ...app, 'content-type': 'application/json' }, body: JSON.stringify({ revision, record, replace }),
  }))
  const saved = { ...newRecord(), score: 40, outfit: 'sailor' as const }
  expect(parseBackup({ ...saved, privateField: 'discard' })).toEqual(saved)
  const backup = JSON.parse(serializeBackup(saved))
  expect(parseBackup({ ...backup, version: 2 })).toBeNull()
  expect(await (await get()).json()).toEqual({ revision: 'empty', record: newRecord() })
  expect((await previous()).status).toBe(404)
  expect((await route.fetch(new Request(url + '?previous=1'))).status).toBe(403)
  expect((await route.fetch(new Request(url + '?previous=1', { method: 'POST', headers: app }))).status).toBe(405)
  const [first, stale] = await Promise.all([put('empty', parseBackup(backup), true), put('empty', newRecord(), true)])
  expect(first.status).toBe(200)
  expect(stale.status).toBe(409)
  const { revision } = await first.json()
  expect((await put(revision, newRecord())).status).toBe(409)
  const next = { ...saved, score: 42 }
  expect((await put(revision, next)).status).toBe(200)
  expect((await (await get()).json()).record).toEqual(next)
  const snapshot = await (await get()).json()
  expect((await put(snapshot.revision, saved, true)).status).toBe(200)
  expect(await (await previous()).json()).toEqual(snapshot)
  const imported = await (await get()).json()
  expect(imported.revision).not.toBe(revision)
  expect((await put(revision, next, true)).status).toBe(409)
  expect(await (await put(imported.revision, saved, true)).json()).toEqual(imported)
  expect(await (await previous()).json()).toEqual(snapshot)
  const damaged = '{"version":1,"record":'
  await writeFile(join(dir, 'save.v1.json'), damaged)
  const invalid = await get()
  expect(invalid.status).toBe(422)
  const current = (await invalid.json()).revision
  expect((await put(current, saved)).status).toBe(409)
  expect((await put(current, saved, true)).status).toBe(200)
  expect(await readFile(join(dir, 'before-import.json'), 'utf8')).toBe(damaged)
  expect((await previous()).status).toBe(422)
  expect((await (await get()).json()).record).toEqual(saved)
})

it('keeps the last outfit if a save is still pending, and verifies imports after a lost response', async () => {
  const dir = await fixture()
  const route = makeIslandRecordRoute(dir)
  const store = new IslandStore()
  const pending: Array<Promise<Response>> = []
  const gate = Promise.withResolvers<void>()
  const done = Promise.withResolvers<void>()
  let loseNext = false
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const response = Promise.resolve(route.fetch(new Request('http://localhost' + url, init)))
    if (init.method !== 'POST') return response
    pending.push(response)
    if (pending.length === 1) await gate.promise
    if (loseNext) { loseNext = false; await response; throw new Error('lost acknowledgement') }
    return response
  })
  onTestFinished(() => { gate.resolve(); store.dispose(); vi.unstubAllGlobals() })
  await store.load()
  store.subscribe(() => { if (store.getSnapshot().phase === 'ready') done.resolve() })
  expect(store.wear('raincoat')).toBe(true)
  expect(store.wear('hanfu')).toBe(true)
  expect(pending).toHaveLength(2)
  await route.drain()
  await done.promise
  expect((await pending[1]).status).toBe(200)
  expect(JSON.parse(await readFile(join(dir, 'save.v1.json'), 'utf8')).record.outfit).toBe('hanfu')
  gate.resolve()
  expect(store.getSnapshot().record.outfit).toBe('hanfu')
  loseNext = true
  expect(await store.restore(newRecord())).toBe(true)
  expect(store.getSnapshot().phase).toBe('ready')
  expect(store.getSnapshot().record.outfit).toBe('maid')
  expect((await store.previous(new AbortController().signal))?.outfit).toBe('hanfu')
})

it('requires a current recovery token and a completed byte-for-byte backup for oversized saves', async () => {
  const dir = await fixture()
  const save = join(dir, 'save.v1.json')
  const backup = join(dir, 'before-import.json')
  const route = makeIslandRecordRoute(dir)
  const url = 'http://localhost' + RECORD_PATH
  const get = () => route.fetch(new Request(url, { headers: app }))
  const replace = (revision: string) => route.fetch(new Request(url, {
    method: 'POST', headers: { ...app, 'content-type': 'application/json' },
    body: JSON.stringify({ revision, replace: true, record: newRecord() }),
  }))
  const damaged = Buffer.alloc(RECORD_LIMIT + 2, 0xff)
  await writeFile(save, damaged.subarray(1))
  const stale = await (await get()).json()
  await writeFile(save, damaged)
  expect((await replace(stale.revision)).status).toBe(409)
  const response = await get()
  expect(response.status).toBe(422)
  const issue = await response.json()
  expect(issue).toEqual({ error: 'invalid', revision: expect.stringMatching(/^[a-f0-9]{64}$/) })
  await mkdir(backup)
  expect((await replace(issue.revision)).status).toBe(503)
  expect(await readFile(save)).toEqual(damaged)
  await rmdir(backup)
  expect((await replace(issue.revision)).status).toBe(200)
  expect(await readFile(backup)).toEqual(damaged)
  expect((await (await get()).json()).record).toEqual(newRecord())
})

it('treats a dropped overlapping save as unsaved instead of conflict while preserving real conflict detection', async () => {
  const dir = await fixture()
  const route = makeIslandRecordRoute(dir)
  const store = new IslandStore()
  const firstPost = Promise.withResolvers<Response>()
  let posts = 0
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    if (init.method === 'POST') {
      posts += 1
      if (posts === 1) {
        const res = await route.fetch(new Request('http://localhost' + url, init))
        firstPost.resolve(res.clone())
        return res
      }
      if (posts === 2) {
        await firstPost.promise
        await new Promise(resolve => setTimeout(resolve, 10))
        throw new Error('dropped before reaching host')
      }
    }
    return route.fetch(new Request('http://localhost' + url, init))
  })
  onTestFinished(() => { store.dispose(); vi.unstubAllGlobals() })
  await store.load()
  const unsaved = Promise.withResolvers<void>()
  store.subscribe(() => {
    if (store.getSnapshot().phase === 'unsaved') unsaved.resolve()
  })
  expect(store.wear('raincoat')).toBe(true)
  expect(store.wear('hanfu')).toBe(true)
  await unsaved.promise
  expect(store.getSnapshot().phase).toBe('unsaved')
  expect(JSON.parse(await readFile(join(dir, 'save.v1.json'), 'utf8')).record.outfit).toBe('raincoat')
  const ready = Promise.withResolvers<void>()
  store.subscribe(() => {
    if (store.getSnapshot().phase === 'ready') ready.resolve()
  })
  store.retry()
  await ready.promise
  expect(store.getSnapshot().phase).toBe('ready')
  expect(JSON.parse(await readFile(join(dir, 'save.v1.json'), 'utf8')).record.outfit).toBe('hanfu')

  // An external write still triggers conflict.
  const current = await (await route.fetch(new Request('http://localhost' + RECORD_PATH, { headers: app }))).json()
  const ext = await route.fetch(new Request('http://localhost' + RECORD_PATH, {
    method: 'POST', headers: { ...app, 'content-type': 'application/json' },
    body: JSON.stringify({ revision: current.revision, record: { ...current.record, outfit: 'maid' } }),
  }))
  expect(ext.status).toBe(200)
  const conflicted = Promise.withResolvers<void>()
  store.subscribe(() => { if (store.getSnapshot().phase === 'conflict') conflicted.resolve() })
  expect(store.wear('raincoat')).toBe(true)
  await conflicted.promise
  expect(store.getSnapshot().phase).toBe('conflict')
})
