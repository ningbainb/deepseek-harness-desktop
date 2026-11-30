import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { findWorkspace } from '../src/host/file-ops.ts'
import { ResultCache } from '../src/host/result-cache.ts'
import { sha256Hex } from '../src/host/workspace-path.ts'

let root: string
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'nbfast-find-')) })
afterEach(async () => { await rm(root, { recursive: true, force: true }) })

const query = { pattern: 'Needle[0]' }
const scope = () => ({ cache: new ResultCache(), sessionId: 's1', principalId: 'owner' })

it('returns direct evidence for a unique matching line, including a match far past the beginning', async () => {
  const prefix = '界'.repeat(420)
  const content = 'needle0\r\n' + prefix + 'needle[0] needle[0]\r\n'
  await writeFile(join(root, 'source.txt'), content)
  const result = await findWorkspace(root, query)
  expect(result).toMatchObject({ ok: true, hit: { path: 'source.txt', line: 2, revision: sha256Hex(content),
    text: expect.stringContaining('needle[0]'), column: 421, endColumn: 430, truncated: true } })
  expect(result).not.toHaveProperty('refId')
  expect(await findWorkspace(root, { pattern: '^$', literal: false })).toMatchObject({ hit: { line: 3, text: '' } })
  expect(await findWorkspace(root, { ...query, caseSensitive: true })).toMatchObject({
    files: [], filesMatched: 0, totalMatches: 0, nextOffset: null, complete: true,
  })
})

it('pages compact sorted tuples by file, retaining exactly the returned candidates under one reference', async () => {
  const options = scope()
  const names = ['a.txt', 'b.txt', 'c.txt']
  const content = 'before\nneedle[0] private details\nneedle[0] private details\n'
  await Promise.all(names.map(name => writeFile(join(root, name), content)))
  const first = await findWorkspace(root, { ...query, offset: 1, limit: 1 }, options)
  expect(first).toMatchObject({ ok: true, files: [['b.txt', 2, 2]], filesMatched: 3, totalMatches: 6,
    nextOffset: 2, complete: true, refId: expect.any(String) })
  expect(JSON.stringify(first)).not.toContain('private details')
  expect(JSON.stringify(first)).not.toContain(sha256Hex(content))
  if (!('refId' in first && first.refId)) throw new Error('expected a scoped page reference')
  expect(options.cache.page({ ...options, refId: first.refId }).items).toEqual([
    { path: 'b.txt', matchingLines: 2, firstLine: 2, revision: sha256Hex(content) },
  ])
  expect(await findWorkspace(root, { ...query, offset: 3 })).toMatchObject({
    ok: true, files: [], filesMatched: 3, totalMatches: 6, nextOffset: null,
  })
})

it('shortens the returned page to its byte budget and resumes at the first undisclosed file', async () => {
  const options = { ...scope(), maxInlineBytes: 512 }
  const names = Array.from({ length: 10 }, (_, i) => String(i) + '-长名字'.repeat(12) + '.txt')
  await Promise.all(names.map(name => writeFile(join(root, name), 'needle[0]')))
  const pages: string[] = []
  let offset: number | null = 0
  while (offset !== null) {
    const page = await findWorkspace(root, { ...query, offset }, options)
    if (!('files' in page && page.files && typeof page.refId === 'string')) throw new Error('expected a nonempty page')
    expect(Buffer.byteLength(JSON.stringify(page.files))).toBeLessThanOrEqual(512)
    const stored = options.cache.page({ ...options, refId: page.refId })
    expect(stored.items?.map(row => row.path)).toEqual(page.files.map(row => row[0]))
    pages.push(...page.files.map(row => row[0]))
    expect(page.nextOffset === null || page.nextOffset > offset).toBe(true)
    offset = page.nextOffset
  }
  expect(pages).toEqual(names)
})

it('fits 48 short paths on the default first page and accepts a smaller explicit limit', async () => {
  const opts = scope()
  const names = Array.from({ length: 49 }, (_, index) => 'f' + String(index).padStart(2, '0'))
  await Promise.all(names.map(name => writeFile(join(root, name), 'needle[0]')))
  const first = await findWorkspace(root, query, opts)
  expect(first).toMatchObject({ nextOffset: 48, files: names.slice(0, 48).map(name => [name, 1, 1]) })
  const small = await findWorkspace(root, { ...query, limit: 2 }, opts)
  expect(small).toMatchObject({ nextOffset: 2, files: names.slice(0, 2).map(name => [name, 1, 1]) })
})

it('preserves incomplete coverage, cache failures and search validation as explicit outcomes', async () => {
  const options = scope()
  await Promise.all([writeFile(join(root, 'ok.txt'), 'needle[0]'), writeFile(join(root, 'bad.txt'), Buffer.from([0xff]))])
  const result = await findWorkspace(root, query, options)
  expect(result).toMatchObject({ complete: false, truncationReasons: ['invalid-utf8'], files: [['ok.txt', 1, 1]],
    filesMatched: 1, totalMatches: 1, refId: expect.any(String) })
  expect(result).not.toHaveProperty('hit')
  expect(await findWorkspace(root, query)).toMatchObject({ ok: false, error: 'search-reference-unavailable' })
  expect(await findWorkspace(root, query, { ...options, maxInlineBytes: 1 })).toMatchObject({ ok: false, error: 'row-exceeds-max-bytes' })
  expect(await findWorkspace(root, { pattern: 'a'.repeat(1001) })).toMatchObject({ ok: false, error: 'pattern-too-long' })
  expect(await findWorkspace(root, { pattern: 12 as unknown as string, literal: false })).toMatchObject({ ok: false, error: 'pattern-required' })
  expect(await findWorkspace(root, { ...query, offset: -1 })).toMatchObject({ ok: false, error: 'invalid-search-page' })
  expect(await findWorkspace(root, { pattern: '[', literal: false })).toMatchObject({ ok: false, error: 'invalid-regex' })
  expect(await findWorkspace(root, { ...query, include: ['ok.txt'] })).toMatchObject({ hit: { path: 'ok.txt' } })
  await expect(findWorkspace(root, query, { signal: AbortSignal.abort() })).rejects.toThrow()
})

it('applies nested Git ignore rules, protected names and literal file selection before disclosing evidence', async () => {
  const dir = join(root, 'src')
  await mkdir(dir)
  await Promise.all([
    writeFile(join(root, '.gitignore'), '*.log\n'),
    writeFile(join(dir, '.gitignore'), '!keep.log\nskip.txt\n'),
    ...['keep.log', 'hide.log', 'skip.txt', 'secrets.json', '.hidden', '[id].ts']
      .map(name => writeFile(join(dir, name), 'needle[0]')),
  ])
  const base = await findWorkspace(root, query, scope())
  expect(base).toMatchObject({ files: [['src/[id].ts', 1, 1], ['src/keep.log', 1, 1]], complete: true })
  expect(await findWorkspace(root, { ...query, includeHidden: true }, scope())).toMatchObject({
    files: [['src/.hidden', 1, 1], ['src/[id].ts', 1, 1], ['src/keep.log', 1, 1]],
  })
  for (const name of ['hide.log', 'skip.txt']) {
    expect(await findWorkspace(root, { ...query, path: 'src/' + name })).toMatchObject({ ok: false, error: 'ignored-path' })
  }
  expect(await findWorkspace(root, { ...query, path: 'src/secrets.json' })).toMatchObject({ ok: false, error: 'protected-path' })
  for (const name of ['.hidden', '[id].ts']) {
    expect(await findWorkspace(root, { ...query, path: 'src/' + name })).toMatchObject({ hit: { path: 'src/' + name } })
  }
})

it('rejects directory links explicitly and does not descend into them during discovery', async () => {
  await mkdir(join(root, 'actual'))
  await writeFile(join(root, 'actual', 'target.ts'), 'needle[0]')
  await symlink(join(root, 'actual'), join(root, 'alias'), process.platform === 'win32' ? 'junction' : 'dir')
  expect(await findWorkspace(root, query)).toMatchObject({ ok: true, hit: { path: 'actual/target.ts' } })
  for (const path of ['alias', 'alias/target.ts']) {
    expect(await findWorkspace(root, { ...query, path })).toMatchObject({ ok: false, error: 'not-found' })
  }
})

it('reports partial coverage if repository ignore rules cannot be read within their safety bound', async () => {
  const dir = join(root, 'nested')
  await mkdir(dir)
  await Promise.all([writeFile(join(root, 'visible'), 'needle[0]'), writeFile(join(dir, 'cannot-disclose'), 'needle[0]'),
    writeFile(join(dir, '.gitignore'), 'x'.repeat(65537))])
  const result = await findWorkspace(root, query, scope())
  expect(result).toMatchObject({ ok: true, complete: false, files: [['visible', 1, 1]],
    truncationReasons: ['unreadable-ignore'] })
})
