import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { readFilesBatch, searchWorkspace } from '../src/host/file-ops.ts'
import { ResultCache } from '../src/host/result-cache.ts'
import { sha256Hex } from '../src/host/workspace-path.ts'

let root: string
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'nbfast-revision-range-')) })
afterEach(async () => { await rm(root, { recursive: true, force: true }) })

it('checks each range against the exact current file bytes, including changes outside the range', async () => {
  const path = 'item.txt'
  const original = 'first\r\n第二行\r\nlast'
  const expectedRevision = sha256Hex(original)
  await writeFile(join(root, path), original)
  const range = { path, offset: 2, limit: 1, expectedRevision }
  expect((await readFilesBatch(root, [range])).items[0]).toMatchObject({
    content: '第二行', startLine: 2, endLine: 2, revision: expectedRevision,
  })

  const updated = 'other\r\n第二行\r\nlast'
  const currentRevision = sha256Hex(updated)
  await writeFile(join(root, path), updated)
  const { items } = await readFilesBatch(root, [range, { ...range, expectedRevision: currentRevision }, { path, limit: 1 }])
  expect(items[0]).toEqual({ path, error: 'revision-mismatch', currentRevision })
  expect(items[1]).toMatchObject({ content: '第二行', revision: currentRevision })
  expect(items[2]).toMatchObject({ content: 'other', revision: currentRevision })
})

it('rejects malformed revision pins per item and retains missing-file and scope errors', async () => {
  const path = 'text.txt'
  const expectedRevision = sha256Hex('content')
  await writeFile(join(root, path), 'content')
  const { items } = await readFilesBatch(root, [
    { path, expectedRevision: '' }, { path, expectedRevision: expectedRevision.toUpperCase() },
    { path, expectedRevision: 'g'.repeat(64) }, { path, expectedRevision },
    { path: 'missing', expectedRevision }, { path: '../outside', expectedRevision },
  ])
  expect(items.slice(0, 3)).toEqual(Array.from({ length: 3 }, () => ({ path, error: 'invalid-expected-revision' })))
  expect(items[3]).toMatchObject({ path, content: 'content' })
  expect(items[4]).toEqual({ path: 'missing', error: 'not-found' })
  expect(items[5]).toEqual({ path: '../outside', error: 'path-outside-workspace' })
})

it.each([
  [Buffer.from([0, 38]), 'binary-file'], [Buffer.from([0xc3, 0x28]), 'invalid-utf8'],
] as const)('compares byte revisions when a previously searchable file changes encoding', async (bytes, error) => {
  const path = 'changed.txt'
  const currentRevision = sha256Hex(bytes)
  await writeFile(join(root, path), bytes)
  const { items } = await readFilesBatch(root, [
    { path, expectedRevision: sha256Hex('original text') }, { path }, { path, expectedRevision: currentRevision },
  ])
  expect(items).toEqual([{ path, error: 'revision-mismatch', currentRevision }, { path, error }, { path, error }])
})

it('keeps a stale range content-free even when its successful neighbor is spilled', async () => {
  const path = 'shortened.txt'
  const text = 'x'.repeat(1800)
  await writeFile(join(root, path), text)
  const cache = new ResultCache()
  const { ref } = await readFilesBatch(root, [
    { path, expectedRevision: sha256Hex('first\nsecond'), offset: 2 }, { path },
  ], { cache, sessionId: 'owner', ttlMs: 60_000, maxInlineBytes: 128 })
  if (!ref) throw new Error('expected a spilled batch')
  const loaded = cache.page({ sessionId: 'owner', refId: ref.refId })
  expect(loaded.items?.[0]).toEqual({ path, error: 'revision-mismatch', currentRevision: sha256Hex(text) })
  expect(loaded.items?.[1]).toMatchObject({ content: text })
})

it('checks an explicit search file before revealing any current matches, excerpts or references', async () => {
  const path = 'item.txt'
  const original = 'first\nneedle\nlast'
  const expectedRevision = sha256Hex(original)
  await writeFile(join(root, path), original)
  const args = { mode: 'grep' as const, pattern: 'needle', path, contextLines: 1, expectedRevision }
  expect(await searchWorkspace(root, args)).toMatchObject({
    ok: true, items: [{ path, line: 2, text: 'needle' }],
    context: [{ revision: expectedRevision, matchLines: [2] }],
  })
  const updated = 'modified\nneedle\nlast'
  await writeFile(join(root, path), updated)
  const cache = new ResultCache()
  for (const pattern of ['needle', 'absent']) {
    expect(await searchWorkspace(root, { ...args, pattern }, { cache, sessionId: 'owner', maxInlineBytes: 1 }))
      .toEqual({ ok: false, error: 'revision-mismatch', path, currentRevision: sha256Hex(updated), items: [] })
  }
  expect(cache.stats().totalRefs).toBe(0)
})

it('rejects pins on file overviews, directories, glob queries and files excluded by the caller', async () => {
  const path = 'item.txt'
  const expectedRevision = sha256Hex('needle')
  await writeFile(join(root, path), 'needle')
  const args = { mode: 'grep' as const, path, pattern: 'needle', expectedRevision }
  for (const changes of [{ mode: 'glob' as const }, { view: 'files' as const }, { path: '.' }, { path: undefined }]) {
    expect(await searchWorkspace(root, { ...args, ...changes })).toMatchObject({
      ok: false, error: 'revision-requires-single-file', items: [],
    })
  }
  expect(await searchWorkspace(root, { ...args, include: ['other.txt'] })).toMatchObject({
    ok: false, error: 'revision-path-excluded', items: [],
  })
  expect(await searchWorkspace(root, { ...args, expectedRevision: 'old' })).toMatchObject({
    ok: false, error: 'invalid-expected-revision', items: [],
  })
  expect(await searchWorkspace(root, { ...args, path: 'gone.txt' })).toMatchObject({ ok: false, error: 'not-found' })
})

it('returns an explicit error when a single-file follow-up cannot be searched as text', async () => {
  const path = 'item.txt'
  const args = { mode: 'grep' as const, path, pattern: 'needle', expectedRevision: sha256Hex('old text') }
  await writeFile(join(root, path), Buffer.from([0, 10]))
  expect(await searchWorkspace(root, args)).toMatchObject({ ok: false, error: 'binary-file', items: [] })
  await writeFile(join(root, path), Buffer.from([0xff]))
  expect(await searchWorkspace(root, args)).toMatchObject({ ok: false, error: 'invalid-utf8', items: [] })
})
