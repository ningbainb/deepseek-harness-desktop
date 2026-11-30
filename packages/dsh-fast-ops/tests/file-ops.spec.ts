import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { open, type FileHandle } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  diffPreview,
  editFilesBatch,
  parseDelimitedTable,
  readFilesBatch,
  readTableFile,
  replaceAcrossFiles,
  searchWorkspace,
  statFile,
} from '../src/host/file-ops.ts'
import { ResultCache } from '../src/host/result-cache.ts'
import { resolveSafeWorkspacePath } from '../src/host/workspace-path.ts'

describe('dsh-fast-ops file-ops', () => {
  const dirs: string[] = []

  function makeWorkspace() {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-fast-ops-ws-'))
    dirs.push(dir)
    mkdirSync(join(dir, 'src'), { recursive: true })
    mkdirSync(join(dir, 'node_modules', 'pkg'), { recursive: true })
    writeFileSync(join(dir, 'src', 'a.ts'), 'const alpha = 1\nconst beta = 2\nconst gamma = 3\n', 'utf8')
    writeFileSync(join(dir, 'src', 'b.ts'), 'export function hello() {\n  return "world"\n}\n', 'utf8')
    writeFileSync(join(dir, 'node_modules', 'pkg', 'ignored.ts'), 'const alpha = 999\n', 'utf8')
    return dir
  }

  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
  })

  it('reads multiple ranges from one version and starts a fresh snapshot for the next batch', async () => {
    const root = makeWorkspace()
    const requests = [{ path: 'src/a.ts', limit: 1 }, { path: 'src/./a.ts', offset: 2, limit: 1 }]
    const { items } = await readFilesBatch(root, requests)
    expect(items[0].revision).toBe(items[1].revision)
    expect(items.map(row => row.content)).toEqual(['const alpha = 1', 'const beta = 2'])
    writeFileSync(join(root, 'src/a.ts'), 'revised')
    const after = await readFilesBatch(root, requests)
    expect(after.items[0].content).toBe('revised')
    expect(after.items[0].revision).not.toBe(items[0].revision)
  })

  it('preserves mixed newlines and UTF-8 when reading ranges far into a file', async () => {
    const root = makeWorkspace()
    writeFileSync(join(root, 'mixed.txt'), 'prefix\n'.repeat(255) + '中文\r\n\r\nA\rB\nfin\r')
    const { items } = await readFilesBatch(root, [
      { path: 'mixed.txt', offset: 258, limit: 2 },
      { path: 'mixed.txt', offset: 256, limit: 3 },
      { path: 'mixed.txt', offset: 257, limit: 1 },
      { path: 'mixed.txt', offset: 300, limit: 1 },
    ])
    expect(items.map(item => item.content)).toEqual(['A\rB\nfin\r', '中文\n\nA\rB', '', ''])
    expect(items.every(item => item.totalLines === 259 && item.revision === items[0].revision)).toBe(true)
    expect(items.map(item => item.truncated)).toEqual([false, true, true, false])
  })

  it('blocks workspace path traversal and performs partial-safe batch reads with cache spill', async () => {
    const ws = makeWorkspace()
    expect(resolveSafeWorkspacePath(ws, '../escape.txt')).toEqual({ ok: false, error: 'path-outside-workspace' })

    const res = await readFilesBatch(ws, [
      { path: 'src/a.ts', offset: 2, limit: 2 },
      { path: 'src/missing.ts' },
    ])
    expect(res.spilled).toBe(false)
    expect(res.items[0].content).toBe('const beta = 2\nconst gamma = 3')
    expect(res.items[0].revision).toMatch(/^[a-f0-9]{64}$/u)
    expect(res.items[1].error).toBe('not-found')

    const cache = new ResultCache()
    const spilled = await readFilesBatch(ws, [{ path: 'src/a.ts' }, { path: 'src/b.ts' }], {
      sessionId: 'sess-1',
      maxInlineBytes: 10,
      cache,
    })
    expect(spilled.spilled).toBe(true)
    expect(spilled.ref?.refId).toContain('ref://sess-1/fast_read_files/')
  })

  it('reports an oversized batch without returning a dead spill reference', async () => {
    const ws = makeWorkspace()
    writeFileSync(join(ws, 'large.txt'), 'x'.repeat(1024 * 1024))
    const result = await readFilesBatch(ws, Array.from({ length: 16 }, () => ({ path: 'large.txt' })), {
      sessionId: 's', maxInlineBytes: 8192, cache: new ResultCache(),
    })
    expect(result).toMatchObject({ error: 'result-exceeds-cache-capacity', spilled: false })
    expect(result.ref).toBeUndefined()
    expect(result.items.every(item => item.content === undefined)).toBe(true)
  })

  it('allows one writer to consume a SHA-256 revision across overlapping workspace roots', async () => {
    const ws = makeWorkspace()
    const absolute = join(ws, 'src', 'a.ts')
    const { items: [snapshot] } = await readFilesBatch(ws, [{ path: 'src/a.ts' }])
    const settled = await Promise.allSettled(Array.from({ length: 8 }, (_, index) =>
      editFilesBatch(index % 2 ? join(ws, 'src') : ws, {
        path: index % 2 ? 'a.ts' : 'src/a.ts',
        expectedRevision: snapshot.revision!,
        edits: [{ oldText: 'alpha = 1', newText: 'alpha = ' + (index + 10) }],
      })))
    const results = settled.map(result => {
      if (result.status === 'rejected') throw result.reason
      return result.value
    })
    const successful = results.filter(result => result.ok)
    expect(successful).toHaveLength(1)
    const latest = (await readFilesBatch(ws, [{ path: 'src/a.ts' }])).items[0]
    expect(successful[0].revision).toBe(latest.revision)
    expect(readFileSync(absolute, 'utf8')).toBe(latest.content)
    for (const rejected of results.filter(result => !result.ok)) {
      expect(rejected).toMatchObject({ error: 'revision-mismatch', currentRevision: latest.revision })
    }
  })

  it.each(['changed', 'removed'] as const)('keeps a file %s by the editor after temporary content was written', async action => {
    const ws = makeWorkspace()
    const target = join(ws, 'src', 'a.ts')
    const { items: [snapshot] } = await readFilesBatch(ws, [{ path: 'src/a.ts' }])
    const probe = await open(target)
    const prototype: Pick<FileHandle, 'writeFile'> = Object.getPrototypeOf(probe)
    await probe.close()
    const originalWrite = prototype.writeFile
    const staging = vi.spyOn(prototype, 'writeFile').mockImplementation(async function (this: FileHandle, ...args) {
      await originalWrite.call(this, ...args)
      if (action === 'changed') writeFileSync(target, 'new text from the editor')
      else rmSync(target)
    })
    try {
      const result = await editFilesBatch(ws, {
        path: 'src/a.ts', expectedRevision: snapshot.revision!,
        edits: [{ oldText: 'alpha', newText: 'updated' }],
      })
      expect(staging).toHaveBeenCalledOnce()
      if (action === 'changed') {
        const latest = (await readFilesBatch(ws, [{ path: 'src/a.ts' }])).items[0]
        expect(result).toMatchObject({ ok: false, error: 'revision-mismatch', currentRevision: latest.revision })
        expect(latest.content).toBe('new text from the editor')
      } else {
        expect(result).toMatchObject({ ok: false, error: 'not-found' })
        expect(readdirSync(join(ws, 'src'))).not.toContain('a.ts')
      }
      expect(readdirSync(join(ws, 'src')).filter(name => name.endsWith('.tmp'))).toEqual([])
    } finally { staging.mockRestore() }
  })

  it('runs glob and grep while ignoring node_modules', async () => {
    const ws = makeWorkspace()
    const globRes = await searchWorkspace(ws, { mode: 'glob', include: ['**/*.ts'] })
    expect(globRes.items.map(i => i.path)).toEqual(['src/a.ts', 'src/b.ts'])

    const grepRes = await searchWorkspace(ws, { mode: 'grep', pattern: 'alpha' })
    expect(grepRes.totalMatches).toBe(1)
    expect(grepRes.items[0]).toMatchObject({ path: 'src/a.ts', line: 1 })
    expect(grepRes).not.toHaveProperty('context')
  })

  it('merges nearby context for only the requested match page and returns the matching file revision', async () => {
    const ws = makeWorkspace()
    writeFileSync(join(ws, 'src', 'a.ts'), ['first', 'match one', 'middle', 'match two', 'last', '', 'match three'].join('\n'))
    const result = await searchWorkspace(ws, { mode: 'grep', pattern: 'match', limit: 2, contextLines: 1 })
    expect(result).toMatchObject({
      totalMatches: 3, nextOffset: 2,
      context: [{
        path: 'src/a.ts', startLine: 1, endLine: 5, matchLines: [2, 4],
        lines: ['first', 'match one', 'middle', 'match two', 'last'],
      }],
    })
    expect('context' in result && result.context?.[0]?.revision).toBe(
      (await readFilesBatch(ws, [{ path: 'src/a.ts' }])).items[0].revision,
    )
  })

  it('pages large context through a session-scoped reference without changing the match offset', async () => {
    const ws = makeWorkspace()
    writeFileSync(join(ws, 'src', 'a.ts'), 'before ' + 'x'.repeat(400) + '\nmatch\n' + 'after ' + 'y'.repeat(400))
    const cache = new ResultCache()
    const result = await searchWorkspace(ws, { mode: 'grep', pattern: 'match', contextLines: 1 },
      { cache, sessionId: 'source', maxInlineBytes: 180 })
    expect(result).toMatchObject({ items: [{ path: 'src/a.ts', line: 2, text: 'match' }], nextOffset: null, spilled: true })
    const refId = 'contextRef' in result ? result.contextRef?.refId : undefined
    expect(refId).toBeDefined()
    if (!refId) throw new Error('expected a context reference')
    expect(cache.page({ sessionId: 'other', refId }).ok).toBe(false)
    expect(cache.page({ sessionId: 'source', refId })).toMatchObject({ items: [{ matchLines: [2], truncated: true }] })
  })

  it('publishes both grep references together or keeps existing cache entries', async () => {
    const ws = makeWorkspace()
    for (const slots of [1, 2]) {
      const cache = new ResultCache({ getMaxRefs: () => slots })
      const retained = cache.put({ sessionId: 'other', producerTool: 'read', items: [{ keep: true }], ttlMs: 0 })
      const search = await searchWorkspace(ws, { mode: 'grep', pattern: 'alpha', contextLines: 1 },
        { cache, sessionId: 's', maxInlineBytes: 8 })
      if (slots === 1) {
        expect(search).toMatchObject({ ok: false, error: 'result-exceeds-cache-capacity' })
        expect(cache.page({ sessionId: 'other', refId: retained.refId }).items).toEqual([{ keep: true }])
        expect(cache.stats().totalRefs).toBe(1)
      } else {
        if (!('ref' in search && search.ref && 'contextRef' in search && search.contextRef)) throw new Error('missing search references')
        expect(cache.page({ sessionId: 's', refId: search.ref.refId }).items?.[0]).toMatchObject({ path: 'src/a.ts', line: 1 })
        expect(cache.page({ sessionId: 's', refId: search.contextRef.refId }).items?.[0]).toMatchObject({ matchLines: [1] })
      }
    }
  })

  it('enforces SHA-256 CAS and supports dryRun preview on editFilesBatch, replace, diff, stat, and CSV', async () => {
    const ws = makeWorkspace()
    const st = await statFile(ws, 'src/a.ts')
    expect(st.ok).toBe(true)
    const rev = (st as { revision: string }).revision

    // Stale revision fails cleanly.
    const badCas = await editFilesBatch(ws, {
      path: 'src/a.ts',
      expectedRevision: '0'.repeat(64),
      edits: [{ oldText: 'alpha = 1', newText: 'alpha = 10' }],
    })
    expect(badCas).toMatchObject({ ok: false, error: 'revision-mismatch' })

    // Dry run returns diff without modifying file.
    const preview = await editFilesBatch(ws, {
      path: 'src/a.ts',
      expectedRevision: rev,
      dryRun: true,
      edits: [
        { oldText: 'alpha = 1', newText: 'alpha = 10' },
        { oldText: 'gamma = 3', newText: 'gamma = 30' },
      ],
    })
    expect(preview.ok).toBe(true)
    expect((preview as { diff: string }).diff).toContain('- const alpha = 1')
    expect(readFileSync(join(ws, 'src', 'a.ts'), 'utf8')).toContain('alpha = 1')

    // Real write succeeds atomically.
    const applied = await editFilesBatch(ws, {
      path: 'src/a.ts',
      expectedRevision: rev,
      edits: [
        { oldText: 'alpha = 1', newText: 'alpha = 10' },
        { oldText: 'gamma = 3', newText: 'gamma = 30' },
      ],
    })
    expect(applied.ok).toBe(true)
    expect(readFileSync(join(ws, 'src', 'a.ts'), 'utf8')).toContain('alpha = 10')
    expect(readFileSync(join(ws, 'src', 'a.ts'), 'utf8')).toContain('gamma = 30')

    // diffPreview & replaceAcrossFiles
    const dp = await diffPreview(ws, 'src/b.ts', 'export function hi() {}\n')
    expect(dp.ok).toBe(true)
    expect((dp as { diff: string }).diff).toContain('+ export function hi() {}')

    const repDry = await replaceAcrossFiles(ws, { oldText: 'world', newText: 'dsh' })
    expect(repDry).toMatchObject({ ok: true, dryRun: true, totalReplacements: 1 })
    expect(readFileSync(join(ws, 'src', 'b.ts'), 'utf8')).toContain('"world"')

    // RFC-4180 CSV parser & readTableFile
    writeFileSync(join(ws, 'data.csv'), 'name,note,score\n"Alice, Jr.","line1\nline2",98\nBob,ok,85\n', 'utf8')
    expect(parseDelimitedTable('a,"b,c"\n', ',')).toEqual([['a', 'b,c']])
    const table = await readTableFile(ws, { path: 'data.csv', columns: ['name', 'score'] })
    expect(table).toMatchObject({
      ok: true,
      totalRows: 2,
      rows: [
        { name: 'Alice, Jr.', score: '98' },
        { name: 'Bob', score: '85' },
      ],
    })
  })
})
