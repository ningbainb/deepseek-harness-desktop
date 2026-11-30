import { mkdtemp, open, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { searchWorkspace } from '../src/host/file-ops.ts'
import { ResultCache } from '../src/host/result-cache.ts'
import { sha256Hex } from '../src/host/workspace-path.ts'

let root: string
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'nbfast-search-files-')) })
afterEach(async () => { await rm(root, { recursive: true, force: true }) })

const query = { mode: 'grep', view: 'files', pattern: 'Needle[0]', literal: true } as const
const search = (extra: Partial<Parameters<typeof searchWorkspace>[1]> = {}) => searchWorkspace(root, { ...query, ...extra })

it('paginates by file even when the first file alone fills several match pages', async () => {
  const first = '\uFEFFbefore\r\n' + 'needle[0] private details NEEDLE[0]\r\n'.repeat(4001)
  const last = 'unmatched\nneedle[0] source content'
  await Promise.all([
    writeFile(join(root, 'b.txt'), last), writeFile(join(root, 'a.txt'), first),
    writeFile(join(root, 'other.txt'), 'needle0'),
  ])
  const page = await search({ limit: 1, contextLines: 5 })
  expect(page).toMatchObject({ mode: 'grep', view: 'files', totalMatches: 4002, filesMatched: 2,
    nextOffset: 1, spilled: false, complete: true })
  expect(page.items).toEqual([{ path: 'a.txt', matchingLines: 4001, firstLine: 2, revision: sha256Hex(first) }])
  expect(page).not.toHaveProperty('context')
  expect(JSON.stringify(page)).not.toContain('private details')
  expect((await search({ offset: 1, limit: 1 })).items).toEqual([
    { path: 'b.txt', matchingLines: 1, firstLine: 2, revision: sha256Hex(last) },
  ])
  expect(await search({ offset: 2 })).toMatchObject({ totalMatches: 4002, filesMatched: 2, items: [], nextOffset: null })
  expect(await search({ caseSensitive: true })).toMatchObject({ totalMatches: 0, filesMatched: 0, items: [] })
})

it('compares regexes against the same logical lines as grep and respects file selection', async () => {
  await Promise.all([
    writeFile(join(root, 'source.txt'), 'before\r\nmatch\r\nlast\rZ\n'),
    writeFile(join(root, 'skip.txt'), 'match'), writeFile(join(root, '.hidden.txt'), 'match'),
  ])
  for (const pattern of ['^match$', '^$', 'last\\rZ', 'missing']) {
    const args = { mode: 'grep' as const, pattern, include: ['**/*.txt', '!skip.txt'] }
    const matches = await searchWorkspace(root, args)
    const files = await searchWorkspace(root, { ...args, view: 'files' })
    expect(files).toMatchObject({ totalMatches: matches.totalMatches, filesMatched: matches.filesMatched, complete: true })
    if (matches.items?.length) {
      const first = matches.items[0]
      if (!('line' in first)) throw new Error('expected a line result')
      expect(files.items).toMatchObject([{ path: 'source.txt', matchingLines: matches.items.length, firstLine: first.line }])
    }
  }
  expect(await search({ path: '.hidden.txt', pattern: 'match' })).toMatchObject({ filesMatched: 1 })
})

it('reports partial scan coverage without promoting skipped inputs to empty results', async () => {
  await Promise.all([
    writeFile(join(root, 'large.txt'), Buffer.alloc(2 * 1024 * 1024 + 1, 65)),
    writeFile(join(root, 'bad.txt'), Buffer.from([0x61, 0xff])), writeFile(join(root, 'good.txt'), 'needle[0]'),
  ])
  expect(await search()).toMatchObject({ complete: false, skippedCount: 2, totalMatches: 1, filesMatched: 1,
    truncationReasons: expect.arrayContaining(['invalid-utf8', 'file-size-limit']),
    items: [{ path: 'good.txt', firstLine: 1 }] })
  expect(await search({ path: 'absent' })).toMatchObject({ ok: false, error: 'not-found' })
})

it('spills only the requested file page with an independent global continuation and session scope', async () => {
  const paths = Array.from({ length: 30 }, (_, i) => 'src' + String(i).padStart(2, '0') + '.txt')
  await Promise.all(paths.map(path => writeFile(join(root, path), 'needle[0]')))
  const cache = new ResultCache()
  const first = await searchWorkspace(root, { ...query, offset: 3, limit: 12 },
    { cache, sessionId: 'session-1', principalId: 'owner', maxInlineBytes: 512 })
  expect(first).toMatchObject({ ok: true, view: 'files', complete: true, filesMatched: 30,
    totalMatches: 30, spilled: true, refOffset: 3, nextOffset: 15 })
  expect(Buffer.byteLength(JSON.stringify(first.items))).toBeLessThanOrEqual(512)
  if (!('ref' in first && first.ref)) throw new Error('expected a page reference')
  const refId = first.ref.refId
  const scope = { refId, sessionId: 'session-1', principalId: 'owner' }
  const originalPage = cache.page(scope)
  expect(originalPage.items?.map(x => x.path)).toEqual(paths.slice(3, 15))
  expect(originalPage.items?.[0]).toEqual({ path: paths[3], matchingLines: 1, firstLine: 1, revision: sha256Hex('needle[0]') })
  expect(cache.page({ ...scope, sessionId: 'session-2' })).toMatchObject({ok:false, error:'reference-not-found'})
  expect(cache.page({ ...scope, principalId: 'other' })).toMatchObject({ok:false, error:'reference-not-found'})
})

it('can continue a byte-bounded overview when there is no session cache', async () => {
  const paths = Array.from({length: 20}, (_, i) => String(i).padStart(2, '0') + '.txt')
  await Promise.all(paths.map(path => writeFile(join(root, path), 'needle[0]')))
  const result: string[] = []
  let offset: number | null = 0
  while (offset !== null) {
    const page = await searchWorkspace(root, { ...query, offset }, { maxInlineBytes: 512 })
    if (!('view' in page && page.view === 'files' && page.ok)) throw new Error('expected file overview')
    expect(page.spilled).toBe(false)
    expect(Buffer.byteLength(JSON.stringify(page.items))).toBeLessThanOrEqual(512)
    result.push(...page.items.map(item => item.path))
    expect(page.nextOffset === null || page.nextOffset > offset).toBe(true)
    offset = page.nextOffset
  }
  expect(result).toEqual(paths)
})

it('bounds glob pages, keeping all paths reachable with and without a session reference', async () => {
  const paths = Array.from({length: 52}, (_, i) => String(i).padStart(2, '0') + '-nested-component'.repeat(6) + '.ts')
  await Promise.all(paths.map(path => writeFile(join(root, path), '')))
  const query = { mode: 'glob' as const, offset: 1, limit: 48 }
  const budget = 4096
  const cache = new ResultCache()
  const onPageSpill = vi.fn()
  const page = await searchWorkspace(root, query, { cache, sessionId: 's', maxInlineBytes: budget, onPageSpill })
  expect(page).toMatchObject({ok: true, spilled: true, refOffset: 1, nextOffset: 49, filesMatched: paths.length})
  expect(Buffer.byteLength(JSON.stringify(page.items))).toBeLessThanOrEqual(budget)
  expect(onPageSpill).toHaveBeenCalledExactlyOnceWith(Buffer.byteLength(JSON.stringify(paths.slice(1, 49).map(path => ({path})))))
  if (!('ref' in page && page.ref)) throw new Error('missing glob page reference')
  expect(cache.page({refId:page.ref.refId, sessionId:'s', limit:48, maxBytes:16384}).items?.map(row => row.path))
    .toEqual(paths.slice(1, 49))
  expect(cache.page({refId:page.ref.refId, sessionId:'other'})).toMatchObject({ok:false})
  const all: string[] = []
  let offset: number | null = 0
  while (offset !== null) {
    const part = await searchWorkspace(root, { ...query, offset }, { maxInlineBytes: budget })
    if (!('nextOffset' in part) || !part.items.length) throw new Error('missing glob continuation')
    expect(Buffer.byteLength(JSON.stringify(part.items))).toBeLessThanOrEqual(budget)
    all.push(...part.items.map(row => row.path))
    expect(part.nextOffset === null || part.nextOffset > offset).toBe(true)
    offset = part.nextOffset
  }
  expect(all).toEqual(paths)
})

it('reports invalid view choices and supports cancellation before scanning', async () => {
  expect(await search({ mode: 'glob' })).toMatchObject({ ok: false, error: 'view-requires-grep' })
  expect(await search({ view: 'unknown' as 'matches' })).toMatchObject({ ok: false, error: 'invalid-search-view' })
  expect(await search({ literal: false, pattern: '[' })).toMatchObject({ ok: false, error: 'invalid-regex' })
  await expect(searchWorkspace(root, query, { signal: AbortSignal.abort() })).rejects.toThrow()
})

it.each(['files', 'matches'] as const)('stops the %s search when cancelled during an awaited read', async view => {
  await Promise.all(['a', 'b'].map(path => writeFile(join(root, path), 'needle[0]')))
  const controller = new AbortController()
  const handle = await open(join(root, 'a'), 'r')
  const proto = Object.getPrototypeOf(handle)
  await handle.close()
  const read = proto.read
  const interrupted = vi.spyOn(proto, 'read').mockImplementationOnce(function (this: unknown, ...args) {
    controller.abort()
    return read.apply(this, args)
  })
  try {
    await expect(searchWorkspace(root, { ...query, view }, { signal: controller.signal })).rejects.toThrow()
    expect(interrupted).toHaveBeenCalledTimes(1)
  } finally {
    interrupted.mockRestore()
  }
})
