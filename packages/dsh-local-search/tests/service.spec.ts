import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type { AccessScope } from '@ningbainb/dsh-user-scope'
import type { EmbeddingConfig } from '../src/host/embeddings.ts'
import { expect, test, vi } from 'vitest'
import { PrincipalIndex, databasePath } from '../src/host/index-store.ts'
import { sourceKey } from '../src/host/knowledge-database.ts'
import { WorkerPrincipalIndex } from '../src/host/worker-index.ts'
import { LocalSearchService, SearchAccessError } from '../src/host/service.ts'
import { indexSessionTitle } from '../src/host/sdk-adapter.ts'

test('isolates index and knowledge source catalogs even when two principals share a workspace', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-search-owner-'))
  const workspace = join(root, 'project')
  await mkdir(workspace)
  await writeFile(join(workspace, 'guide.md'), '# Guide\n\n本地量化向量')
  const a = { principalId: 'alpha', source: 'desktop' } as AccessScope
  const b = { principalId: 'bravo', source: 'desktop' } as AccessScope
  const ownership = [{ sessionId: 'session-a', workspaceId: 'workspace', createdByPrincipalId: 'alpha' },
    { sessionId: 'session-b', workspaceId: 'workspace', createdByPrincipalId: 'bravo' }]
  let current = a
  const service = new LocalSearchService(root, {
    desktopScope: () => current, currentScope: () => current,
    canAccess: () => ({ allowed: true, reason: 'allowed' }), snapshot: () => ({ sessions: ownership }), ready: async () => {},
  } as never, { listSessions: async () => [], readSession: vi.fn(), readTitle: vi.fn() } as never,
  { list: () => [{ id: 'workspace', title: 'Project', path: workspace, sessionIds: ['session-a', 'session-b'] }] } as never)
  const agentA = { session: { id: 'session-a', header: {} } } as never
  const agentB = { session: { id: 'session-b', header: {} } } as never
  try {
    await expect(service.changePath(a, 'workspace', 'guide.md', 'add')).resolves.toEqual({ chunks: 1 })
    const matches = await service.searchKnowledge(agentA, '量化向量')
    expect(matches[0]).toMatchObject({ path: 'guide.md', headings: ['Guide'] })
    expect(await service.readKnowledge(agentA, matches[0]!.id)).toMatchObject({ text: '本地量化向量' })
    // Compatibility ligatures expand in the index. The excerpt must still use original offsets.
    const marker = '\uff33\uff31\uff2c'
    await writeFile(join(workspace, 'notes.md'), '\ufb03'.repeat(500) + ' ' + marker + ' example')
    await service.changePath(a, 'workspace', 'notes.md', 'add')
    const notes = await service.searchKnowledge(agentA, 'sql')
    expect(notes[0]?.excerpt).toContain(marker + ' example')
    const combined = 'AcpAgentManager 的工作区迁移'
    await writeFile(join(workspace, 'plan.md'), '工作区 ' + 'other '.repeat(120) + combined)
    await service.changePath(a, 'workspace', 'plan.md', 'add')
    const plans = await service.searchKnowledge(agentA, '工作区 AcpAgentManager', 1)
    expect(plans[0]).toMatchObject({ path: 'plan.md', excerpt: expect.stringContaining(combined) })
    const desktop = await service.searchDesktopKnowledge(a, 'workspace', '工作区 AcpAgentManager', 1)
    expect(desktop[0]).toMatchObject({ path: 'plan.md', excerpt: expect.stringContaining(combined) })
    await expect(service.searchDesktopKnowledge(a, 'unknown', '工作区', 1)).rejects.toBeInstanceOf(SearchAccessError)
    const pending = service.searchDesktopKnowledge(a, 'workspace', '工作区', 1)
    current = b
    await expect(pending).rejects.toBeInstanceOf(SearchAccessError)
    expect(await service.searchDesktopKnowledge(b, 'workspace', '工作区', 1)).toEqual([])
    expect((await service.status(b, 'workspace')).sources).toEqual([])
    expect(await service.searchKnowledge(agentB, '量化向量')).toEqual([])
    await expect(service.readKnowledge(agentB, matches[0]!.id)).rejects.toBeInstanceOf(SearchAccessError)
    await expect(service.searchKnowledge(agentA, '量化向量')).rejects.toBeInstanceOf(SearchAccessError)
  } finally {
    await service.dispose()
    await rm(root, { recursive: true, force: true })
  }
})

test('rejects and reconciles derived chunks after the authoritative source is removed', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-search-orphan-'))
  const workspace = join(root, 'project')
  const scope = { principalId: 'alpha', source: 'desktop' } as AccessScope
  const agent = { session: { id: 'session', header: {} } } as never
  const openService = (embedding?: EmbeddingConfig) => new LocalSearchService(root, {
    desktopScope: () => scope, currentScope: () => scope,
    canAccess: () => ({ allowed: true, reason: 'allowed' }), ready: async () => {},
    snapshot: () => ({ sessions: [{ sessionId: 'session', workspaceId: 'workspace', createdByPrincipalId: 'alpha' }] }),
  } as never, { listSessions: async () => [], readSession: vi.fn(), readTitle: vi.fn() } as never,
  { list: () => [{ id: 'workspace', title: 'Project', path: workspace, sessionIds: ['session'] }] } as never, embedding)
  let service = openService({ mode: 'api', baseUrl: 'https://embedding.example/v1', model: 'fixture' })
  vi.stubGlobal('fetch', async (_url: URL, init: RequestInit) => {
    const { input } = JSON.parse(String(init.body)) as { input: string[] }
    return Response.json({ data: input.map((_, index) => ({ index, embedding: [1, 2] })) })
  })
  try {
    await mkdir(workspace)
    await writeFile(join(workspace, 'retired.md'), '# Retired\n\nvolatileIndexFixture')
    await writeFile(join(workspace, 'current.md'), '# Current\n\nvolatileIndexFixture')
    await service.changePath(scope, 'workspace', 'retired.md', 'add')
    await service.changePath(scope, 'workspace', 'current.md', 'add')
    expect((await service.status(scope, 'workspace')).status.vectorCount).toBe(2)
    const before = await service.searchKnowledge(agent, 'volatileIndexFixture')
    expect(before.map(hit => hit.path).sort()).toEqual(['current.md', 'retired.md'])
    const orphan = before.find(hit => hit.path === 'retired.md')!
    const catalog = new WorkerPrincipalIndex(root, scope.principalId)
    // Simulate interruption immediately after the catalog removal is committed.
    try { await catalog.changeKnowledge('remove', { kind: 'path', workspaceId: 'workspace', path: 'retired.md' }) }
    finally { await catalog.close() }
    expect((await service.searchKnowledge(agent, 'volatileIndexFixture', 1)).map(hit => hit.path)).toEqual(['current.md'])
    const spy = vi.spyOn(globalThis, 'fetch')
    const desktop = await service.searchDesktopKnowledge(scope, 'workspace', 'volatileIndexFixture', 8)
    expect(desktop.map(hit => hit.path)).toEqual(['current.md'])
    expect(spy).not.toHaveBeenCalled()
    spy.mockRestore()
    await expect(service.readKnowledge(agent, orphan.id)).rejects.toBeInstanceOf(SearchAccessError)
    await service.dispose()
    service = openService()
    expect((await service.searchKnowledge(agent, 'volatileIndexFixture')).map(hit => hit.path)).toEqual(['current.md'])
    await expect(service.readKnowledge(agent, orphan.id)).rejects.toBeInstanceOf(SearchAccessError)
    const derived = new PrincipalIndex(root, scope.principalId)
    try {
      expect(derived.get('knowledge', orphan.id)).toBeUndefined()
      expect(derived.sources('knowledge')).toHaveLength(1)
      expect(derived.status().vectorCount).toBe(0)
    } finally {
      derived.close()
    }
  } finally {
    vi.unstubAllGlobals()
    await service.dispose()
    await rm(root, { recursive: true, force: true })
  }
})

test('rechecks session ownership after reading the title and before sending indexed text', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-search-revoked-'))
  const scope = { principalId: 'alpha', source: 'desktop' } as AccessScope
  let sessionAllowed = true
  let titleReads = 0
  const service = new LocalSearchService(root, {
    desktopScope: () => scope,
    canAccess: (_scope: AccessScope, resource: { kind: string }) => ({ allowed: resource.kind !== 'session' || sessionAllowed }),
    ready: async () => {}, snapshot: () => ({ sessions: [{ sessionId: 'session', createdByPrincipalId: 'alpha' }] }),
  } as never, {
    readSession: async () => ({ session: {}, events: [{ type: 'user/message', seq: 1, time: 1,
      data: { source: { kind: 'user' }, content: [{ type: 'text', text: 'unpublished history' }] } },
    { type: 'session/title', seq: 2, time: 2, get data() {
      titleReads++
      sessionAllowed = false
      return { title: 'Original title', messageSeqs: [], source: { kind: 'user' } }
    } }] }),
  } as never, { list: () => [] } as never,
  { mode: 'api', baseUrl: 'https://embedding.example/v1', model: 'fixture' })
  const requests = vi.fn()
  vi.stubGlobal('fetch', requests)
  try {
    await service.updateSession(scope, 'session' as never)
    expect(titleReads).toBeGreaterThan(0)
    expect(requests).not.toHaveBeenCalled()
    expect((await service.status(scope)).status.counts.sessions).toBe(0)
  } finally {
    vi.unstubAllGlobals()
    await service.dispose()
    await rm(root, { recursive: true, force: true })
  }
})

test('indexes the latest title from the same log, including renames after the first index', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-search-title-'))
  const scope = { principalId: 'alpha', source: 'desktop' } as AccessScope
  const title = (value: string, seq: number) => ({ type: 'session/title', seq, time: seq,
    data: { title: value, messageSeqs: [], source: { kind: 'user' } } })
  const events = [{ type: 'user/message', seq: 0, time: 1,
    data: { source: { kind: 'user' }, content: [{ type: 'text', text: 'The sample contains a durable marker.' }] } },
  title('Initial caption', 1)]
  const query = { listSessions: async () => [{ header: { id: 'one' } }],
    readSession: vi.fn(async () => ({ session: { id: 'one' }, events })), readTitle: vi.fn() }
  const service = new LocalSearchService(root, {
    desktopScope: () => scope, ready: async () => {}, canAccess: () => ({ allowed: true }),
    snapshot: () => ({ sessions: [{ sessionId: 'one', createdByPrincipalId: 'alpha' }] }),
  } as never, query as never, { list: () => [] } as never)
  try {
    await service.updateSession(scope, 'one' as never)
    const lookup = async () => {
      const request = { query: 'durable marker' }
      await service.searchSessions(scope, request)
      await vi.waitFor(async () => expect((await service.status(scope)).indexing).toBe(false))
      return (await service.searchSessions(scope, request)).hits[0]?.title
    }
    expect(await lookup()).toBe('Initial caption')
    events.push(title('Second caption', 2), title('Renamed by owner', 3))
    await service.updateSession(scope, 'one' as never)
    expect(await lookup()).toBe('Renamed by owner')
    expect(query.readTitle).not.toHaveBeenCalled()
  } finally {
    await service.dispose()
    await rm(root, { recursive: true, force: true })
  }
})

test('overlapping chunks of one message do not repeat a history result or consume its limit', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-search-overlap-'))
  const scope = { principalId: 'alpha', source: 'desktop' } as AccessScope
  // Both chunks contain the full excerpt around this match. The older message
  // has the same excerpt but a different sequence number.
  const tail = 'a'.repeat(99) + ' needle ' + 'b'.repeat(500)
  const events = [tail, 'a'.repeat(8000) + tail].map((text, seq) => ({
    type: 'user/message', seq, time: seq ? Date.now() : 1,
    data: { source: { kind: 'user' }, content: [{ type: 'text', text }] },
  }))
  const service = new LocalSearchService(root, {
    desktopScope: () => scope, ready: async () => {}, canAccess: () => ({ allowed: true }),
    snapshot: () => ({ sessions: [{ sessionId: 'one', createdByPrincipalId: 'alpha' }] }),
  } as never, {
    listSessions: async () => [{ header: { id: 'one' } }],
    readSession: async () => ({ session: { id: 'one' }, events }),
  } as never, { list: () => [] } as never)
  try {
    await service.updateSession(scope, 'one' as never)
    const { hits } = await service.searchSessions(scope, { query: 'needle', limit: 2 })
    expect(hits.map(hit => hit.seq)).toEqual([1, 0])
    expect(hits[0]?.excerpt).toBe(hits[1]?.excerpt)
  } finally {
    await service.dispose()
    await rm(root, { recursive: true, force: true })
  }
})

test('missing and unreadable optional titles keep the empty display fallback', () => {
  expect(indexSessionTitle([])).toBe('')
  expect(indexSessionTitle([{ type: 'session/title', data: { title: 'Damaged metadata' } }] as never)).toBe('')
})

test('returns the original accented passage for a history keyword match', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-search-accent-excerpt-'))
  const scope = { principalId: 'alpha', source: 'desktop' } as AccessScope
  const passage = 'cafe\u0301 invoices'
  const events = [{ type: 'user/message', seq: 7, time: 1,
    data: { source: { kind: 'user' }, content: [{ type: 'text',
      text: 'resume details ' + 're\u0301sume\u0301 '.repeat(200) + passage + ' and résumé details',
    }] } }]
  const service = new LocalSearchService(root, {
    desktopScope: () => scope, canAccess: () => ({ allowed: true }),
    snapshot: () => ({ sessions: [{ sessionId: 'one', createdByPrincipalId: 'alpha' }] }),
  } as never, {
    listSessions: async () => [{ header: { id: 'one' } }],
    readSession: async () => ({ session: { id: 'one' }, events }),
  } as never, { list: () => [] } as never)
  try {
    await service.updateSession(scope, 'one' as never)
    for (const query of ['cafe', 'cafè elsewhere']) {
      const { hits } = await service.searchSessions(scope, { query })
      expect(hits[0]).toMatchObject({ seq: 7, excerpt: expect.stringContaining(passage) })
    }
    const compact = await service.searchSessions(scope, { query: 'resume cafe' })
    expect(compact.hits[0]?.excerpt).toContain(passage)
    const exact = await service.searchSessions(scope, { query: 'résumé details' })
    expect(exact.hits[0]?.excerpt).toContain('résumé details')
  } finally {
    await service.dispose()
    await rm(root, { recursive: true, force: true })
  }
})

test('imports legacy knowledge into independent SQLite authority and keeps the original source bytes', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-search-legacy-'))
  const directory = dirname(databasePath(root, 'alpha'))
  const filename = join(directory, 'knowledge.v1.json')
  const original = { kind: 'document' as const, path: 'sample.docx', workspaceId: 'workspace',
    markdown: '# Local fixture\n\nOwner-owned text.', updatedAt: 12 }
  const key = sourceKey(original)
  const bytes = JSON.stringify([original])
  await mkdir(directory, { recursive: true })
  await writeFile(filename, bytes, { mode: 0o600 })
  const first = new WorkerPrincipalIndex(root, 'alpha')
  try {
    expect(await first.listKnowledge('workspace')).toEqual([
      { kind: 'document', path: original.path, workspaceId: original.workspaceId, contentRevision: expect.any(String) },
    ])
    expect(await first.knowledgeSource(key)).toEqual(original)
    await first.changeKnowledge('remove', original)
  } finally { await first.close() }
  const reopened = new WorkerPrincipalIndex(root, 'alpha')
  try {
    expect(await reopened.listKnowledge()).toEqual([])
    expect(await readFile(filename, 'utf8')).toBe(bytes)
  } finally {
    await reopened.close()
    await rm(root, { recursive: true, force: true })
  }
})
