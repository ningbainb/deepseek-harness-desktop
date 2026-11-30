import { mkdtemp, open, realpath, rename, rm, symlink, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { followSearch } from '../src/host/search-follow.ts'
import { ResultCache } from '../src/host/result-cache.ts'
import { sha256Hex } from '../src/host/workspace-path.ts'

const scope = { sessionId: 'session', principalId: 'user' }
const roots: string[] = []
const sample = 'header\r\nneedle\r\nmore \u4e2d\nneedle again\n'

async function workspace(content = sample) {
  const path = await realpath(await mkdtemp(join(tmpdir(), 'nbfast-follow-')))
  roots.push(path)
  await writeFile(join(path, 'source.txt'), content)
  return path
}

function save(cache: ResultCache, rootDir: string, content = sample) {
  return cache.tryPutFind({ ...scope, ttlMs: 1000, rootDir, pattern: 'needle', caseSensitive: true, literal: true,
    items: [{ path: 'source.txt', firstLine: 2, matchingLines: 2, revision: sha256Hex(content) }],
  })!.refId
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map(path => rm(path, { recursive: true, force: true })))
})

describe('fast_follow', () => {
  it('opens only the chosen revision and exact line by default, preserving mixed line endings in a wider selection', async () => {
    const root = await workspace()
    const cache = new ResultCache()
    const request = { refId: save(cache, root), index: 0 }
    const options = { ...scope, cache }
    expect(await followSearch(root, request, options)).toEqual({
      ok: true, path: 'source.txt', revision: sha256Hex(sample), startLine: 2, endLine: 2, content: 'needle',
    })
    expect(await followSearch(root, { ...request, line: 3, before: 1, after: 1 }, options)).toMatchObject({
      startLine: 2, endLine: 4, content: 'needle\r\nmore \u4e2d\nneedle again',
    })
    expect(cache.page({ ...scope, refId: request.refId }).items).toEqual([
      { path: 'source.txt', firstLine: 2, matchingLines: 2, revision: sha256Hex(sample) },
    ])
    await writeFile(join(root, 'source.txt'), 'replacement')
    const changed = await followSearch(root, request, options)
    expect(changed).toMatchObject({ ok: false, error: 'revision-mismatch' })
    expect(changed).not.toHaveProperty('content')
  })

  it('refuses another principal, session, workspace, producer, expired reference or released reference', async () => {
    const root = await workspace()
    const other = await workspace() // Same bytes and path in another root.
    let now = 1000
    const cache = new ResultCache({ now: () => now })
    const request = { refId: save(cache, root), index: 0 }
    const options = { ...scope, cache }
    for (const owner of [{ sessionId: 'other' }, { principalId: 'other' }, { principalId: undefined }]) {
      expect(await followSearch(root, request, { ...options, ...owner })).toMatchObject({ ok: false, error: 'reference-not-found' })
    }
    expect(await followSearch(other, request, options)).toMatchObject({ ok: false, error: 'workspace-mismatch' })
    const unrelated = cache.put({ ...scope, producerTool: 'fast_find', ttlMs: 0,
      items: [{ path: 'source.txt', firstLine: 2, revision: sha256Hex(sample) }],
    })
    expect(await followSearch(root, { ...request, refId: unrelated.refId }, options)).toMatchObject({ ok: false, error: 'find-reference-required' })
    const released = save(cache, root)
    expect(cache.release(scope.sessionId, released, scope.principalId)).toBe(true)
    expect(await followSearch(root, { ...request, refId: released }, options)).toMatchObject({ ok: false, error: 'reference-not-found' })
    now += 1001
    expect(await followSearch(root, request, options)).toMatchObject({ ok: false, error: 'reference-not-found' })
  })

  it('rejects invalid indices and line selections without silently reading a different line', async () => {
    const root = await workspace()
    const cache = new ResultCache()
    const request = { refId: save(cache, root), index: 0 }
    const options = { ...scope, cache }
    for (const index of [-1, 0.5, 1]) {
      expect(await followSearch(root, { ...request, index }, options)).toMatchObject({ ok: false, error: 'invalid-row-index' })
    }
    for (const args of [{ line: 0 }, { line: NaN }, { before: -1 }, { after: 21 }, { before: 0.5 }]) {
      expect(await followSearch(root, { ...request, ...args }, options)).toMatchObject({ ok: false })
    }
    expect(await followSearch(root, { ...request, line: 6, before: 2 }, options)).toMatchObject({
      ok: false, error: 'line-out-of-range', totalLines: 5,
    })
    expect(await followSearch(root, { ...request, line: 5 }, options)).toMatchObject({ ok: true, content: '' })
  })

  it('refuses a workspace alias after it is redirected to another directory with identical bytes', async () => {
    const first = await workspace()
    const second = await workspace()
    const parent = await workspace()
    const alias = join(parent, 'active')
    await symlink(first, alias, 'junction')
    const cache = new ResultCache()
    const request = { refId: save(cache, await realpath(alias)), index: 0 }
    const options = { ...scope, cache }
    expect(await followSearch(alias, request, options)).toMatchObject({ ok: true })
    await unlink(alias)
    await symlink(second, alias, 'junction')
    expect(await followSearch(alias, request, options)).toMatchObject({ ok: false, error: 'workspace-mismatch' })
  })

  it('rechecks current ignore rules and treats bracketed path components literally', async () => {
    const root = await workspace()
    const path = '[id].ts'
    await rename(join(root, 'source.txt'), join(root, path))
    const cache = new ResultCache()
    const ref = cache.tryPutFind({ ...scope, rootDir: root, pattern: 'needle', literal: true, caseSensitive: false,
      items: [{ path, revision: sha256Hex(sample), firstLine: 2, matchingLines: 2 }] })!
    const request = { refId: ref.refId, index: 0 }
    const options = { ...scope, cache }
    expect(await followSearch(root, request, options)).toMatchObject({ ok: true, path, content: 'needle' })
    await writeFile(join(root, '.gitignore'), '*.ts\n')
    for (const view of ['lines', 'matches'] as const) {
      expect(await followSearch(root, { ...request, view }, options)).toMatchObject({ ok: false, error: 'ignored-path' })
    }
  })

  it('pages original hits and follows a new literal query only within the chosen pinned file', async () => {
    const source = 'Header\nA+B first\nnoise\nA+B second\nneedle.*\nneedleXY'
    const root = await workspace(source)
    const cache = new ResultCache()
    const ref = cache.tryPutFind({ ...scope, rootDir: root, pattern: 'A\\+B', literal: false, caseSensitive: true,
      items: [{ path: 'source.txt', firstLine: 2, matchingLines: 2, revision: sha256Hex(source) }] })!
    const request = { refId: ref.refId, index: 0, view: 'matches' as const, limit: 1 }
    const options = { ...scope, cache }
    expect(await followSearch(root, request, options)).toMatchObject({
      ok: true, path: 'source.txt', items: [{ line: 2, column: 1, text: 'A+B first' }], nextOffset: 1,
    })
    expect(await followSearch(root, { ...request, offset: 1 }, options)).toMatchObject({
      items: [{ line: 4, text: 'A+B second' }], nextOffset: null,
    })
    expect(await followSearch(root, { ...request, pattern: 'needle.*' }, options)).toMatchObject({
      items: [{ line: 5, text: 'needle.*' }], nextOffset: null,
    })
    for (const args of [{ line: 1 }, { limit: 21 }, { offset: -1 }, { pattern: '' }, { pattern: 'x'.repeat(1001) }]) {
      expect(await followSearch(root, { ...request, ...args }, options)).toMatchObject({ ok: false })
    }
    await writeFile(join(root, 'source.txt'), 'untrusted change')
    expect(await followSearch(root, { ...request, offset: 1 }, options)).toMatchObject({ ok: false, error: 'revision-mismatch' })
  })

  it('spills an oversized exact line to an owner-scoped field that can be reassembled losslessly', async () => {
    const big = 'needle ' + '\u4e2d\u6587'.repeat(18000)
    const source = 'header\r\n' + big + '\r\n'
    const root = await workspace(source)
    const cache = new ResultCache()
    const result = await followSearch(root, { refId: save(cache, root, source), index: 0 }, { ...scope, cache, maxInlineBytes: 4096 })
    expect(result).toMatchObject({ ok: true, startLine: 2, endLine: 2, field: 'content', rowIndex: 0 })
    expect(result).not.toHaveProperty('content')
    if (!('refId' in result) || typeof result.refId !== 'string') throw Error('Missing content reference')
    const field = { ...scope, refId: result.refId, field: 'content', rowIndex: 0 }
    expect(cache.readField({ ...field, sessionId: 'other' }).ok).toBe(false)
    let read = ''
    let start: number | null = 0
    while (start !== null) {
      const page = cache.readField({ ...field, start, maxBytes: 65536 })
      if (!page.ok) throw Error(page.error)
      read += page.text
      start = page.nextStart
    }
    expect(read).toBe(big)
  })

  it('rejects a previously small selected file that now exceeds the search snapshot limit', async () => {
    const root = await workspace()
    const cache = new ResultCache()
    const request = { refId: save(cache, root), index: 0 }
    await writeFile(join(root, 'source.txt'), Buffer.alloc(2 * 1024 * 1024 + 1, 65))
    expect(await followSearch(root, request, { ...scope, cache })).toMatchObject({ ok: false, error: 'file-size-limit' })
  })

  it('rejects a same-content file exchanged after the read descriptor opens', async () => {
    const root = await workspace()
    const cache = new ResultCache()
    const request = { refId: save(cache, root), index: 0 }
    const path = join(root, 'source.txt')
    const handle = await open(path)
    const prototype = Object.getPrototypeOf(handle)
    await handle.close()
    const original = prototype.stat
    const intercept = vi.spyOn(prototype, 'stat').mockImplementationOnce(async function (this: unknown, ...args) {
      const info = await original.apply(this, args)
      await rename(path, join(root, 'previous.txt'))
      await writeFile(path, sample)
      return info
    })
    try {
      expect(await followSearch(root, request, { ...scope, cache })).toMatchObject({ ok: false, error: 'file-changed' })
    } finally { intercept.mockRestore() }
  })

  it('resumes at the first undisclosed matching line on both sides of a 2000-match search window', async () => {
    const source = Array.from({ length: 2010 }, (_, i) => 'needle ' + (i + 1)).join('\n')
    const root = await workspace(source)
    const cache = new ResultCache()
    const request = { refId: save(cache, root, source), index: 0, view: 'matches' as const }
    const options = { ...scope, cache }
    expect(await followSearch(root, request, options)).toMatchObject({ nextOffset: 5 })
    expect(await followSearch(root, { ...request, offset: 1999 }, options)).toMatchObject({
      items: Array.from({ length: 5 }, (_, i) => ({ line: 2000 + i })), nextOffset: 2004,
    })
    expect(await followSearch(root, { ...request, offset: 2000, limit: 20 }, options)).toMatchObject({
      items: Array.from({ length: 10 }, (_, i) => ({ line: 2001 + i })), nextOffset: null,
    })
  })
})
