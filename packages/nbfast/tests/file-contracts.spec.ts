import { mkdtemp, open, readFile, rm, symlink, writeFile, mkdir, type FileHandle } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { editFilesBatch, parseDelimitedTable, readFilesBatch, readTableFile, replaceAcrossFiles, searchWorkspace } from '../src/host/file-ops.ts'
import { ResultCache } from '../src/host/result-cache.ts'
import { sha256Hex } from '../src/host/workspace-path.ts'

let root: string
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'nbfast-file-contracts-')) })
afterEach(async () => { await rm(root, { recursive: true, force: true }) })

it('reports already published replacements if writing a later file runs out of space', async () => {
  for (const name of ['a.txt', 'b.txt', 'c.txt']) await writeFile(join(root, name), 'item')
  const handle = await open(join(root, 'b.txt'))
  const prototype: FileHandle = Object.getPrototypeOf(handle)
  await handle.close()
  const write = prototype.writeFile
  let attempts = 0
  const hook = vi.spyOn(prototype, 'writeFile').mockImplementation(async function (this: FileHandle, ...args) {
    if (++attempts === 2) throw Object.assign(new Error('disk full'), { code: 'ENOSPC' })
    return Reflect.apply(write, this, args)
  })
  try {
    expect(await replaceAcrossFiles(root, { oldText: 'item', newText: 'checked item', dryRun: false })).toMatchObject({
      ok: false, error: 'write-failed', code: 'ENOSPC', complete: false, path: 'b.txt', filesChanged: 1, totalReplacements: 1,
      files: [{ path: 'a.txt', replacements: 1 }],
    })
    expect(await Promise.all(['a.txt', 'b.txt', 'c.txt'].map(name => readFile(join(root, name), 'utf8'))))
      .toEqual(['checked item', 'item', 'item'])
  } finally { hook.mockRestore() }
})

it('returns per-range continuation lines and keeps an invalid UTF-8 neighbor out of text edits', async () => {
  const invalid = Buffer.from([0x6f, 0x6c, 0x64, 0xff])
  await writeFile(join(root, 'legacy.txt'), invalid)
  await writeFile(join(root, 'ok.txt'), 'first\r\nsecond')
  const requests = [{ path: 'ok.txt', limit: 1 }, { path: 'ok.txt', offset: 2 }, { path: 'legacy.txt' }]
  const { items } = await readFilesBatch(root, requests)
  expect(items).toMatchObject([{ content: 'first', nextOffset: 2 }, { content: 'second', nextOffset: null }, { error: 'invalid-utf8' }])
  const edit = await editFilesBatch(root, { path: 'legacy.txt', expectedRevision: sha256Hex(invalid), edits: [{ oldText: 'old', newText: 'new' }] })
  expect(edit).toMatchObject({ ok: false, error: 'invalid-utf8' })
  const replace = await replaceAcrossFiles(root, { oldText: 'old', newText: 'new', dryRun: false })
  expect(replace).toMatchObject({ filesChanged: 0, complete: false, skippedPaths: [{ path: 'legacy.txt', reason: 'invalid-utf8' }] })
  expect(await readFile(join(root, 'legacy.txt'))).toEqual(invalid)
})

it('searches and replaces a single file and diagnoses missing scan roots', async () => {
  await writeFile(join(root, 'a.txt'), 'needle')
  await writeFile(join(root, 'b.txt'), 'needle')
  const query = { mode: 'grep' as const, pattern: 'needle' }
  expect(await searchWorkspace(root, { ...query, path: 'a.txt' })).toMatchObject({
    items: [{ path: 'a.txt', line: 1 }], totalMatches: 1, complete: true,
  })
  expect(await searchWorkspace(root, { ...query, path: 'absent' })).toMatchObject({ ok: false, error: 'not-found' })
  expect(await replaceAcrossFiles(root, { path: 'a.txt', oldText: 'needle', newText: 'done', dryRun: false })).toMatchObject({
    ok: true, filesChanged: 1, complete: true,
  })
  expect(await readFile(join(root, 'a.txt'), 'utf8')).toBe('done')
  expect(await readFile(join(root, 'b.txt'), 'utf8')).toBe('needle')
})

it('can read mixed or Windows line endings verbatim for a subsequent exact multi-line edit', async () => {
  const original = '\uFEFFunchanged\r\nfirst\r\nsecond\nthird\r\nlast\r\n'
  await writeFile(join(root, 'mixed.txt'), original)
  const range = { path: 'mixed.txt', offset: 2, limit: 3 }
  const { items: [normal, exact] } = await readFilesBatch(root, [range, { ...range, preserveLineEndings: true }])
  expect(normal.content).toBe('first\nsecond\nthird')
  expect(exact.content).toBe('first\r\nsecond\nthird')
  expect(await editFilesBatch(root, { path: range.path, expectedRevision: exact.revision!,
    edits: [{ oldText: exact.content!, newText: 'updated' }] })).toMatchObject({ ok: true, appliedEdits: 1 })
  expect(await readFile(join(root, range.path), 'utf8')).toBe('\uFEFFunchanged\r\nupdated\r\nlast\r\n')
})

it('continues grep after 2000 matches with bounded references and global offsets', async () => {
  await writeFile(join(root, 'matches.txt'), Array.from({ length: 2004 }, (_, i) => 'hit ' + (i + 1)).join('\n'))
  const args = { mode: 'grep' as const, pattern: 'hit', offset: 1998, limit: 10, contextLines: 1 }
  const first = await searchWorkspace(root, args)
  expect(first).toMatchObject({ complete: false, truncationReasons: ['match-limit'], nextOffset: 2000, totalMatches: 2000,
    items: [{ line: 1999 }, { line: 2000 }] })
  const cache = new ResultCache()
  const rest = await searchWorkspace(root, { ...args, offset: 2000 }, { cache, sessionId: 's', maxInlineBytes: 40 })
  expect(rest).toMatchObject({ complete: true, totalMatches: 2004, refOffset: 2000, nextOffset: null, items: [{ line: 2001 }, { line: 2002 }, { line: 2003 }, { line: 2004 }] })
  if (!('ref' in rest && rest.ref)) throw new Error('missing page reference')
  expect(cache.page({ sessionId: 's', refId: rest.ref.refId }).items?.map(item => item.line)).toEqual([2001, 2002, 2003, 2004])
  const exactly = await searchWorkspace(root, { ...args, pattern: '^(?!hit 200[1-4]$)hit' })
  expect(exactly).toMatchObject({ complete: true, nextOffset: null, totalMatches: 2000 })
})

it('flags omitted oversized files and preserves eligible search and replacement results', async () => {
  await writeFile(join(root, 'a-large.txt'), Buffer.alloc(2 * 1024 * 1024 + 1, 65))
  await writeFile(join(root, 'b-ok.txt'), 'match')
  const partial = { complete: false, skippedPaths: [{ path: 'a-large.txt', reason: 'file-size-limit' }] }
  expect(await searchWorkspace(root, { mode: 'grep', pattern: 'match' })).toMatchObject({ ...partial, totalMatches: 1 })
  expect(await replaceAcrossFiles(root, { oldText: 'match', newText: 'new' })).toMatchObject({ ...partial, totalReplacements: 1 })
})

it('preserves directory aliases inside the workspace when selected as the scan root', async () => {
  await mkdir(join(root, 'src'))
  await writeFile(join(root, 'src', 'a.txt'), 'value')
  await symlink(join(root, 'src'), join(root, 'alias'), process.platform === 'win32' ? 'junction' : 'dir')
  expect(await searchWorkspace(root, { mode: 'glob', path: 'alias' })).toMatchObject({ items: [{ path: 'alias/a.txt' }] })
})

it.each(['', 'needle and more'])('reports a file resized during a scan without using a partial snapshot', async (replacement) => {
  const path = join(root, 'resizing.txt')
  await writeFile(path, 'needle')
  const probe = await open(path)
  const prototype: FileHandle = Object.getPrototypeOf(probe)
  await probe.close()
  const read = prototype.read
  const hook = vi.spyOn(prototype, 'read').mockImplementationOnce(async function (this: FileHandle, ...args) {
    await writeFile(path, replacement)
    return Reflect.apply(read, this, args)
  })
  try {
    expect(await searchWorkspace(root, { mode: 'grep', pattern: 'needle' })).toMatchObject({
      complete: false, totalMatches: 0, skippedPaths: [{ path: 'resizing.txt', reason: 'file-changed' }],
    })
  } finally { hook.mockRestore() }
})

it('recognizes UTF-8 BOM and a final quoted empty CSV record with or without projection', async () => {
  await writeFile(join(root, 'quoted.csv'), '\uFEFF"literal,name",value\r\nfirst,yes\r\n""')
  expect(parseDelimitedTable('header\n""', ',')).toEqual([['header'], ['']])
  const result = await readTableFile(root, { path: 'quoted.csv', columns: ['literal,name'] })
  expect(result).toMatchObject({ headers: ['literal,name'], totalRows: 2, rows: [{ 'literal,name': 'first' }, { 'literal,name': '' }] })
})

it('retains a small cached table preview without repeating an oversized field inline', async () => {
  const big = 'x'.repeat(70000)
  await writeFile(join(root, 'large.csv'), 'field\nshort\n' + big)
  const cache = new ResultCache()
  const result = await readTableFile(root, { path: 'large.csv' }, { cache, sessionId: 's', maxInlineBytes: 512 })
  expect(result).toMatchObject({ rows: [{ field: 'short' }], totalRows: 2, spilled: true })
  expect(cache.readField({ sessionId: 's', refId: result.ref!.refId, rowIndex: 1, field: 'field' })).toMatchObject({ ok: true, complete: false })
})

it('stops projecting a spilled table when the cache rejects it and retains previous references', async () => {
  const path = 'oversized.tsv'
  const row = 'x'.repeat(1024 * 1024) + '\tignored\n'
  await writeFile(join(root, path), 'data\tother\n' + row.repeat(24))
  const cache = new ResultCache()
  const existing = cache.put({ sessionId: 's', producerTool: 'test', ttlMs: 0, items: [{ previous: true }] })
  let visited = 0
  const tryPut = cache.tryPutRows.bind(cache)
  vi.spyOn(cache, 'tryPutRows').mockImplementation(input => tryPut({
    ...input, items: (function* () {
      for (const record of input.items) { visited++; yield record }
    })(),
  }))
  expect(await readTableFile(root, { path, columns: ['data'], limit: 1 }, { cache, sessionId: 's', maxInlineBytes: 512 }))
    .toMatchObject({ ok: false, error: 'result-exceeds-cache-capacity', totalRows: 24 })
  expect(visited).toBe(16)
  expect(cache.page({ sessionId: 's', refId: existing.refId }).items).toEqual([{ previous: true }])
})
