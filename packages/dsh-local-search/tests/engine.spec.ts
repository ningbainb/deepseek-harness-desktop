import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, test, vi } from 'vitest'
import { PrincipalIndex, databasePath } from '../src/host/index-store.ts'
import * as searchCore from '../src/core/search.ts'
import { chunkMarkdown } from '../src/core/chunks.ts'
import { WorkerPrincipalIndex } from '../src/host/worker-index.ts'

test('tokenizes mixed Chinese and code with independent identifier and CJK tokens', () => {
  expect(searchCore.tokenize('AcpAgentManager 本地搜索能力 fast_read-files')).toEqual(expect.arrayContaining([
    'acp', 'agent', 'manager', 'acpagentmanager', '本地', '搜索', '本地搜', '能力', 'fast', 'read', 'files',
  ]))
})

test.each([false, true])('prioritizes a compact Chinese and code passage without losing isolated hits (fallback=%s)', async forceFallback => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-search-compact-'))
  const index = new PrincipalIndex(root, 'alpha', { forceFallback })
  try {
    const now = Date.now()
    const base = { scope: 'session' as const, sessionId: 'one', title: '', updatedAt: now }
    index.replace('sessions', 'one', '1', [
      { ...base, id: 'recent', text: '工作区 ' + 'other '.repeat(45) + 'AcpAgentManager' },
      { ...base, id: 'partial', text: '工作区' },
      { ...base, id: 'related', text: 'AcpAgentManager 项目工作区迁移', updatedAt: 1 },
    ])
    const rows = index.search('工作区 AcpAgentManager', { namespace: 'sessions', now })
    expect(rows[0]?.id).toBe('related')
    expect(rows.map(row => row.id).sort()).toEqual(['partial', 'recent', 'related'])
  } finally {
    index.close()
    await rm(root, { recursive: true, force: true })
  }
})

test('fuses separate channels within the allowed principal, workspace and live generation', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-search-index-'))
  const alpha = new PrincipalIndex(root, 'alpha')
  const bravo = new PrincipalIndex(root, 'bravo')
  const updatedAt = 1600000000
  try {
    alpha.replace('knowledge', 'docs', '1', [
      { id: 'a1', scope: 'workspace', workspaceId: 'project-a', title: '持续集成', tags: ['AcpAgentManager'], text: '管理工作进程', updatedAt },
      { id: 'a2', scope: 'workspace', workspaceId: 'project-b', title: 'Secret', text: 'AcpAgentManager 管理', updatedAt },
      { id: 'a3', scope: 'workspace', workspaceId: 'project-a', title: 'Semantics', text: 'Migrate to another folder', vector: [1, 0], updatedAt },
    ])
    bravo.replace('knowledge', 'docs', '1', [
      { id: 'b', scope: 'workspace', workspaceId: 'project-a', title: 'AcpAgentManager', text: 'Confidential Bravo', updatedAt },
    ])
    const scope = { namespace: 'knowledge' as const, workspaceId: 'project-a', now: updatedAt }
    expect(alpha.search('acp agent manager', scope).map(hit => hit.id)).toEqual(['a1'])
    expect(alpha.search('AcpAgentManager', scope)[0]?.reasons).toContain('tags')
    expect(alpha.search('工作目录迁移', { ...scope, vector: [1, 0] }).map(({ id, reasons }) => ({ id, reasons }))).toEqual([
      { id: 'a3', reasons: ['vector'] },
      { id: 'a1', reasons: ['keyword'] },
    ])
    expect(alpha.search('工作目录迁移', { ...scope, workspaceId: 'project-b', vector: [1, 0] })).toEqual([])
    expect(bravo.search('管理', scope)).toEqual([])
    alpha.replace('knowledge', 'docs', '2', [{ id: 'a1', scope: 'workspace', workspaceId: 'project-a', title: 'New text', text: '只保留更新版本', updatedAt }])
    expect(alpha.search('manager', scope)).toEqual([])
    expect(alpha.get('knowledge', 'a3')).toBeUndefined()
  } finally {
    alpha.close()
    bravo.close()
    await rm(root, { recursive: true, force: true })
  }
})

test('keeps exact title and tag matches unique and respects indexed source filters', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-search-exact-'))
  const index = new PrincipalIndex(root, 'alpha')
  const document = { scope: 'global' as const, text: 'Other content', updatedAt: 1 }
  try {
    index.replace('knowledge', 'visible', '1', [
      { ...document, id: 'both', title: 'Finding', tags: ['Finding', '|'] },
      { ...document, id: 'tag-only', title: 'Other', tags: ['Finding'] },
    ])
    index.replace('knowledge', 'hidden', '1', [{ ...document, id: 'hidden', title: 'Finding' }])
    const filter = { namespace: 'knowledge' as const, allowedSources: new Set(['visible']) }
    expect(index.search('Finding', filter).map(row => row.id)).toEqual(['both', 'tag-only'])
    expect(index.search('|', filter).map(row => row.id)).toEqual(['both'])
  } finally {
    index.close()
    await rm(root, { recursive: true, force: true })
  }
})

test('isolates corrupt SQLite and can repopulate from the authoritative source', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-search-recovery-'))
  const before = new PrincipalIndex(root, 'alpha')
  before.replace('sessions', 'first', '1', [{ id: 'r', scope: 'session', sessionId: 'first', title: '', text: 'data', updatedAt: 1 }])
  before.close()
  const file = databasePath(root, 'alpha')
  await writeFile(file, 'not sqlite')
  const rebuilt = new PrincipalIndex(root, 'alpha')
  try {
    expect((await readdir(join(file, '..'))).some(name => name.startsWith('index.v1.sqlite.corrupt.'))).toBe(true)
    expect(rebuilt.status().counts.sessions).toBe(0)
    rebuilt.replace('sessions', 'first', '1', [{ id: 'r', scope: 'session', sessionId: 'first', title: '', text: 'source survives', updatedAt: 1 }])
    expect(rebuilt.search('survives', { namespace: 'sessions' }).map(row => row.id)).toEqual(['r'])
  } finally {
    rebuilt.close()
    await rm(root, { recursive: true, force: true })
  }
})

test('chunks Markdown around headings and keeps breadcrumb and adjacent context', () => {
  const body = Array.from({ length: 1200 }, (_, index) => `word${index}`).join(' ')
  const chunks = chunkMarkdown(`# Guide\n\n## Install\n\n${body}\n\n## Update\n\nLaunch again.`)
  expect(chunks[0]?.headings).toEqual(['Guide', 'Install'])
  expect(chunks[1]?.headings).toEqual(['Guide', 'Install'])
  expect(chunks[1]?.text.match(/word\d+/u)?.[0]).toBeDefined()
  expect(chunks[0]?.text).toContain(chunks[1]?.text.match(/word\d+/u)?.[0])
  expect(chunks.at(-1)?.headings).toEqual(['Guide', 'Update'])
})

const payrollChunk = {
  id: 'setup', scope: 'workspace' as const, workspaceId: 'hr', title: 'Setup',
  headings: ['Payroll', 'Setup'], text: 'Choose monthly or weekly.', updatedAt: 1,
}

test.each([false, true])('matches Latin accents in history keywords (fallback=%s)', async forceFallback => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-search-accents-'))
  const index = new PrincipalIndex(root, 'alpha', { forceFallback })
  try {
    index.replace('sessions', 'one', '1', [
      { id: 'note', scope: 'session', sessionId: 'one', title: '', text: 'Meet at the café near the station.', updatedAt: 1 },
      { id: 'other', scope: 'session', sessionId: 'one', title: '', text: 'Book a table.', updatedAt: 2 },
    ])
    for (const query of ['cafe', 'CAFÉ', 'statión']) {
      expect(index.search(query, { namespace: 'sessions' }).map(row => row.id)).toEqual(['note'])
    }
  } finally {
    index.close()
    await rm(root, { recursive: true, force: true })
  }
})

test.each([false, true])('finds a single Han character inside indexed words (fallback=%s)', async forceFallback => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-search-han-'))
  const index = new PrincipalIndex(root, 'alpha', { forceFallback })
  try {
    index.replace('knowledge', 'guide', '1', [
      { ...payrollChunk, text: '财务报表' }, { ...payrollChunk, id: 'other' },
    ])
    index.replace('knowledge', 'hidden', '1', [{ ...payrollChunk, id: 'hidden', text: '财务报表' }])
    for (const query of ['财', '务', '表']) {
      expect(index.search(query, { namespace: 'knowledge', allowedSources: new Set(['guide']) })
        .map(row => row.id)).toEqual(['setup'])
    }
  } finally {
    index.close()
    await rm(root, { recursive: true, force: true })
  }
})

test.each([false, true])('finds an ancestor heading without changing the chunk title or body (fallback=%s)', async forceFallback => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-search-headings-'))
  const index = new PrincipalIndex(root, 'alpha', { forceFallback })
  try {
    index.replace('knowledge', 'guide', '1', [
      payrollChunk, { ...payrollChunk, id: 'other', headings: ['Onboarding', 'Setup'] },
    ])
    expect(index.search('payroll', { namespace: 'knowledge' })).toMatchObject([
      { id: 'setup', title: 'Setup', text: 'Choose monthly or weekly.', reasons: ['keyword'] },
    ])
  } finally {
    index.close()
    await rm(root, { recursive: true, force: true })
  }
})

test('finds ancestor headings in an existing on-disk index after upgrade', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-search-upgrade-headings-'))
  try {
    const seed = new PrincipalIndex(root, 'alpha')
    try { seed.replace('knowledge', 'guide', '1', [payrollChunk]) } finally { seed.close() }
    const db = new DatabaseSync(databasePath(root, 'alpha'))
    try {
      // The original index stored only the leaf heading in its FTS title column.
      db.exec("UPDATE content_fts SET title = 'setup'; PRAGMA user_version = 0")
    } finally { db.close() }
    const index = new PrincipalIndex(root, 'alpha')
    try {
      expect(index.search('payroll', { namespace: 'knowledge' }).map(hit => hit.id)).toEqual(['setup'])
      expect(index.revision('knowledge', 'guide')).toBe('1')
    } finally { index.close() }
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('retains BM25 and quantized vector ranking without native SQLite', () => {
  const index = new PrincipalIndex('.', 'test-fallback', { forceFallback: true })
  try {
    index.replace('knowledge', 'fallback', '1', [
      { id: 'lexical', scope: 'workspace', workspaceId: 'test', title: 'ModuleBoundary', text: '验证模块边界', updatedAt: 1 },
      { id: 'vector', scope: 'workspace', workspaceId: 'test', title: '', text: 'enclosed operations', vector: [0.95, 0.1], updatedAt: 1 },
    ])
    const filter = { namespace: 'knowledge' as const, workspaceId: 'test' }
    expect(index.status()).toMatchObject({ engine: 'typescript', vector: 'int8', vectorCount: 1 })
    expect(index.search('module boundary', filter)[0]?.id).toBe('lexical')
    expect(index.search('本地工具', { ...filter, vector: [1, 0] })[0]?.reasons).toEqual(['vector'])
  } finally {
    index.close()
  }
})

test('scores each eligible fallback vector before quantizing the next one', () => {
  const index = new PrincipalIndex('.', 'vector-stream', { forceFallback: true })
  const quantize = vi.spyOn(searchCore, 'quantize')
  const similarity = vi.spyOn(searchCore, 'vectorSimilarity')
  const base = { scope: 'global' as const, title: '', text: '', updatedAt: 1 }
  const query = [1, 0], first = [0.5, 1], second = [1, 0.5]
  try {
    index.replace('knowledge', 'docs', '1', [
      { ...base, id: 'first', vector: first },
      { ...base, id: 'expired', expiresAt: 1, vector: [1, 1] },
      { ...base, id: 'second', vector: second },
    ])
    const hits = index.search('unmatched', { namespace: 'knowledge', now: 2, vector: query })
    expect(hits.map(hit => hit.id)).toEqual(['second', 'first'])
    expect(quantize.mock.calls.map(([values]) => values)).toEqual([query, first, second])
    expect(similarity).toHaveBeenCalledTimes(2)
    expect(similarity.mock.invocationCallOrder[0]).toBeLessThan(quantize.mock.invocationCallOrder[2]!)
  } finally {
    similarity.mockRestore()
    quantize.mockRestore()
    index.close()
  }
})

test('retains the first equally ranked vector at the top-50 cutoff', () => {
  const index = new PrincipalIndex('.', 'vector-cutoff', { forceFallback: true })
  const base = { scope: 'global' as const, title: '', text: '', updatedAt: 1, vector: [1, 0] }
  const recentIds = Array.from({ length: 48 }, (_, n) => 'recent-' + String(n).padStart(2, '0'))
  const composed = 'caf\u00e9', decomposed = 'cafe\u0301'
  try {
    for (const [first, second] of [[composed, decomposed], [decomposed, composed]] as const) {
      index.replace('knowledge', 'docs', first, [
        { ...base, id: 'low-similarity', vector: [1, 1], pinned: true },
        { ...base, id: 'z' }, { ...base, id: first }, { ...base, id: second },
        ...recentIds.toReversed().map(id => ({ ...base, id, updatedAt: 2 })),
        { ...base, id: 'pinned', pinned: true },
        { ...base, id: 'orthogonal', vector: [0, 1] },
        { ...base, id: 'other-dimension', vector: [1, 0, 0] },
      ])
      expect(index.search('unmatched', { namespace: 'knowledge', vector: [1, 0], now: 1, limit: 50 })
        .map(hit => hit.id)).toEqual(['pinned', ...recentIds, first])
    }
  } finally { index.close() }
})

test('backfills a true dimension-specific vec0 table and filters before the nearest-neighbor cutoff', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-search-vec0-'))
  const first = new PrincipalIndex(root, 'alpha', { nativeVector: false })
  const document = { scope: 'workspace' as const, title: '', text: 'fixture', updatedAt: 1 }
  first.replace('knowledge', 'disallowed', '1', Array.from({ length: 80 }, (_, n) => ({
    ...document, id: 'other-' + n, workspaceId: 'other-workspace', vector: [1, 0],
  })))
  first.replace('knowledge', 'allowed', '2', [{
    ...document, id: 'expected', workspaceId: 'authorized-workspace', vector: [0.9, 0.2],
  }])
  first.close()

  const index = new WorkerPrincipalIndex(root, 'alpha')
  try {
    const filter = { namespace: 'knowledge' as const, workspaceId: 'authorized-workspace',
      allowedSources: new Set(['allowed']), vector: [1, 0] }
    expect((await index.search('unmatched label', filter)).map(hit => hit.id)).toEqual(['expected'])
    expect((await index.status()).vector).toBe('sqlite-vec')
    await index.remove('knowledge', 'allowed')
    expect(await index.search('unmatched label', filter)).toEqual([])
  } finally { await index.close() }

  const db = new DatabaseSync(databasePath(root, 'alpha'), { readOnly: true })
  try {
    const row = db.prepare("SELECT sql FROM sqlite_schema WHERE name = 'document_vectors_v2_2'").get()
    expect(row?.sql).toMatch(/USING vec0\(embedding int8\[2\] distance_metric=cosine\)/iu)
  } finally {
    db.close()
    await rm(root, { recursive: true, force: true })
  }
})
