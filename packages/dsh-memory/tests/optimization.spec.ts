import { afterEach, describe, expect, it } from 'vitest'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MemoryService, MemoryStore, createMemoryItem, rankMemories, extractCurrentUserQuery } from '../src/index.ts'
import type { MemorySearchBridge } from '../src/core/service.ts'
import { MAX_MEMORY_L0_SUMMARY_LENGTH, MAX_MEMORY_L1_SUMMARY_LENGTH, summarizeRecall } from '../src/core/recall.ts'
import type { PrincipalId, SessionId, WorkspaceId } from '@ningbainb/dsh-user-scope'

const owner = 'optimization-owner' as PrincipalId
const sessionId = 'session-a' as SessionId
const workspaceId = 'workspace-a' as WorkspaceId
const dirs: string[] = []
afterEach(async () => { await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true }))) })
async function fixture(search?: MemorySearchBridge) {
  const root = await mkdtemp(join(tmpdir(), 'dsh-memory-optimization-')); dirs.push(root)
  const store = new MemoryStore({ rootDir: root })
  const authority = {
    availabilityState: () => 'ready', localPrincipal: () => ({ id: owner }), currentScope: () => undefined,
    snapshot: () => ({ sessions: [{ sessionId, workspaceId, createdByPrincipalId: owner }] }),
    canAccess: (scope: { principalId: string }) => ({ allowed: scope.principalId === owner }),
  }
  let now = 100
  const service = new MemoryService({ userScope: authority, store, now: () => now, search: () => search })
  const context = service.localContext()!
  const session = service.contextFor(context.scope, { sessionId })!
  return { service, context, session, store, tick: (ms = 11_000) => { now += ms } }
}

describe('memory reliability and visible controls', () => {
  it('recalls the matching decision from a long project record in both tiers and the activity preview', async () => {
    const { service, context, session } = await fixture()
    const decision = '发布时不要改动缓存目录，保留手动恢复入口。'
    const content = '发布记录。'.repeat(90) + decision + '附录。'.repeat(140)
    const saved = await service.save(context, { scope: 'workspace', workspaceId, content, pinned: true })
    const query = '发布 缓存目录 恢复入口'
    const summary = (await service.searchRecall(session, query)).value![0]
    const prompt = JSON.parse(service.prepareRecall(session, query, true))
    expect(summary).toMatchObject({ id: saved.id, tier: 'L1', truncated: true })
    expect(summary.summary).toContain(decision)
    expect(summary.summary.length).toBeLessThanOrEqual(MAX_MEMORY_L1_SUMMARY_LENGTH)
    expect(prompt).toMatchObject({ id: saved.id, tier: 'L0', truncated: true })
    expect(prompt.summary).toContain(decision)
    expect(prompt.summary.length).toBeLessThanOrEqual(MAX_MEMORY_L0_SUMMARY_LENGTH)
    expect(service.latestRecallEvidence(session)[0]?.preview).toBe(prompt.summary)
    await expect(service.readRecall(session, query, saved.id, saved.updatedAt)).resolves.toMatchObject({ value: { content } })
  })

  it.each([false, true])('keeps excerpts verbatim and Unicode-safe across indexed and lexical retrieval (indexed=%s)', indexed => {
    const make = (id: string, content: string) => createMemoryItem({
      id, principalId: owner, scope: 'global', source: 'explicit', createdAt: 10, updatedAt: 10, content,
    })
    const text = '𠮷'.repeat(250) + ' Do not run ＴｅｓｔBuild without review. ' + '𠮷'.repeat(240)
    const items = [make('entry', text), { ...make('denied', text), principalId: 'someone-else' as PrincipalId }]
    const matches = summarizeRecall(items, {
      principalId: owner, query: 'build', now: 11, excluded: [],
      indexed: { revision: 'test', matches: items.map(({ id, updatedAt }) => ({ id, updatedAt, reasons: ['keyword'], score: 1 })) },
    }, indexed)
    expect(matches).toHaveLength(1)
    for (const { summary } of [matches[0].l0, matches[0].l1]) {
      expect(summary).toContain('Do not run ＴｅｓｔBuild without review.')
      expect(summary.startsWith('…') && summary.endsWith('…')).toBe(true)
      expect(summary.isWellFormed()).toBe(true)
      expect(text).toContain(summary.slice(1, -1))
    }
  })

  it.each([false, true])('centers split identifiers, adjacent terms and normalized matches on the original text (indexed=%s)', indexed => {
    const filler = 'a\u0301'.repeat(220)
    const accent = 'Re\u0301sume\u0301'
    const cases = [
      { query: 'résumé', text: filler + '! ' + accent + '! ' + filler, target: accent },
      { query: 'build', text: 'prefix_'.repeat(90) + 'SmokeBuildFlag must stay disabled.', target: 'SmokeBuildFlag must stay disabled.' },
      { query: 'release policy', text: 'release notes and draft policy. '.repeat(22) + 'Do not change the release policy.', target: 'Do not change the release policy.' },
    ]
    for (const { query, text, target } of cases) {
      const item = createMemoryItem({ id: 'record', principalId: owner, scope: 'workspace', workspaceId,
        source: 'explicit', createdAt: 1, updatedAt: 1, content: text })
      const [match] = summarizeRecall([item, { ...item, id: 'other', workspaceId: 'other' as WorkspaceId }], {
        principalId: owner, workspaceId, query, now: 2, excluded: [],
        indexed: { revision: 'test', matches: ['other', item.id].map(id => ({ id, updatedAt: 1, reasons: ['keyword'], score: 1 })) },
      }, indexed)
      for (const { summary, id } of [match.l0, match.l1]) {
        expect(id).toBe(item.id)
        expect(summary).toContain(target)
        if (target === accent) {
          expect(summary.startsWith('…a\u0301')).toBe(true)
          expect(summary.endsWith('a\u0301…')).toBe(true)
        }
      }
    }
  })

  it('computes document frequency per eligible record while weighting content and tag matches independently', () => {
    const template = { principalId: owner, scope: 'global', source: 'explicit', createdAt: 1, updatedAt: 1 } as const
    const both = createMemoryItem({ ...template, id: 'both', content: 'Build release', tags: ['build'] })
    const other = createMemoryItem({ ...template, id: 'other', content: 'other preference' })
    const results = rankMemories([both, other, { ...both, id: 'expired', expiresAt: 1 }], { principalId: owner, query: 'build', now: 1 })
    expect(results).toHaveLength(1)
    expect(results[0]).toMatchObject({ overlap: 3, reason: 'content-and-tag' })
    expect(results[0].score).toBeCloseTo(Math.log(2) * 3 * 2.2 / (3 + 1.2) * 1.15, 12)
  })

  it.each([
    ['typescript编码规范', 'TypeScript'],
    ['typescript编码规范', '编码规范'],
    ['编码规范', 'typescript编码规范'],
  ])('recalls %s for %s without a derived search index', async (content, query) => {
    const { service, context, session } = await fixture()
    const saved = await service.save(context, { scope: 'global', content })
    const result = await service.searchRecall(session, query)
    expect(result.value?.map(item => item.id)).toEqual([saved.id])
    expect(service.prepareRecall(session, query, true)).toContain(content)
  })

  it('recalls a single Han character within the current workspace without a search index', async () => {
    const { service, context, session, store } = await fixture()
    const visible = await service.save(context, { scope: 'workspace', workspaceId, content: '鲸巡检窗口' })
    await service.save(context, { scope: 'workspace', workspaceId: 'workspace-b' as WorkspaceId, content: '鲸故障清单' })
    await service.save(context, { scope: 'workspace', workspaceId, content: '日常巡检窗口' })
    const foreign = createMemoryItem({ ...visible, id: 'foreign-memory', principalId: 'other-owner' as PrincipalId, content: '鲸值班说明' })
    await store.save(foreign.principalId, { version: 1, items: [foreign] })

    await expect(service.searchRecall(session, '鲸')).resolves.toMatchObject({
      ok: true, value: [{ id: visible.id, summary: visible.content }],
    })
    const prompt = service.prepareRecall(session, '鲸', true)
    expect(prompt.split('\n').map(line => JSON.parse(line).id)).toEqual([visible.id])
  })

  it('fits only complete JSON records under pressure and records exactly the included memories', async () => {
    const { service, context, session } = await fixture()
    for (const name of ['one', 'two', 'three', 'four']) {
      await service.save(context, { scope: 'global', content: 'typescript ' + name + ' ' + 'detail '.repeat(14) })
    }
    await service.searchRecall(session, 'typescript')
    const full = service.prepareRecall(session, 'typescript', true)
    const reduced = service.prepareRecall(session, 'typescript', true, 450)
    expect(reduced.length).toBeLessThanOrEqual(450)
    expect(reduced.length).toBeGreaterThan(0)
    expect(full.length).toBeGreaterThan(reduced.length)
    const ids = reduced.split('\n').map(line => JSON.parse(line).id)
    expect(service.latestRecallEvidence(session).map(item => item.id)).toEqual(ids)
    expect(service.prepareRecall(session, 'typescript', true, 1)).toBe('')
    expect(service.latestRecallEvidence(session)).toEqual([])
  })

  it('removes deleted memories from session ignore counts without restoring surviving items', async () => {
    const { service, context, session } = await fixture()
    const first = await service.save(context, { scope: 'global', content: 'typescript project' })
    const second = await service.save(context, { scope: 'global', content: 'typescript preference' })
    service.prepare(session, 'typescript', true)
    service.ignoreForSession(session, first.id)
    service.ignoreForSession(session, second.id)
    await service.remove(context, first.id)
    expect(service.recentActivity(session, true).ignoredCount).toBe(1)
    expect(() => service.ignoreForSession(session, first.id)).toThrow()
    expect(service.prepare(session, 'typescript', true)).toBe('')
    await service.clearSelected(context, [{ id: second.id, updatedAt: second.updatedAt }])
    expect(service.recentActivity(session, true).ignoredCount).toBe(0)
  })

  it('blocks empty direct-user queries, including subagent extraction, at search and prompt boundaries', async () => {
    const { service, context, session } = await fixture()
    await service.save(context, { scope: 'global', content: 'typescript preference' })
    const query = extractCurrentUserQuery({ header: { origin: 'subagent' }, events: [] } as any)
    expect(service.searchCached(session, query)).toEqual([])
    expect(await service.search(session, query)).toEqual({ ok: true, value: [] })
    expect(service.prepare(session, query, true)).toBe('')
    expect(service.recentActivity(session, true).status).toBe('empty-query')
  })

  it('management lists all authorized scopes and expired items without broadening model retrieval', async () => {
    const { service, context, session } = await fixture()
    await service.save(context, { scope: 'global', content: 'global' })
    await service.save(context, { scope: 'workspace', workspaceId, content: 'workspace' })
    await service.save(context, { scope: 'session', sessionId, content: 'session', expiresAt: 50 })
    expect((await service.listManaged(context)).value?.map(item => item.scope).sort()).toEqual(['global', 'session', 'workspace'])
    expect((await service.list(context)).value?.map(item => item.scope)).toEqual(['global'])
    expect((await service.list(session)).value?.map(item => item.scope)).toEqual(['workspace', 'global'])
    expect((await service.listManaged({ ...context, scope: { ...context.scope, source: 'remote' as any } })).ok).toBe(false)
  })

  it('explicit refresh sees another process and a corrupt file clears cached injection', async () => {
    const { service, context, session, store } = await fixture()
    await service.save(context, { scope: 'global', content: 'typescript first' })
    const other = createMemoryItem({ id: 'external', principalId: owner, scope: 'global', content: 'typescript external', source: 'explicit', createdAt: 1, updatedAt: 1 })
    await store.update(owner, current => ({ ...current, items: [...current.items, other] }))
    expect((await service.listManaged(context, true)).value).toHaveLength(2)
    await writeFile(store.filenameForPrincipal(owner), '{broken')
    expect((await service.listManaged(context, true)).ok).toBe(false)
    expect(service.searchCached(session, 'typescript')).toBeUndefined()
    await service.preload(context)
  })

  it('stale caches refresh before participating in prompt construction', async () => {
    const { service, context, session, tick } = await fixture()
    await service.save(context, { scope: 'global', content: 'typescript' })
    tick()
    expect(service.prepare(session, 'typescript', true)).toBe('')
    await service.preload(context)
    expect(service.prepare(session, 'typescript', true)).toContain('typescript')
  })

  it.each(['list', 'search', 'read'] as const)('drops cached recall after a failed %s and recovers when storage returns', async operation => {
    const { service, context, session, store, tick } = await fixture()
    const saved = await service.save(context, { scope: 'global', content: 'release manual' })
    tick(6_000)
    await service.preloadRecall(session, 'release')
    expect(service.prepareRecall(session, 'release', true)).toContain('release manual')
    tick(5_000)
    const filename = store.filenameForPrincipal(owner)
    await writeFile(filename, '{broken')
    const result = operation === 'list' ? await service.list(session)
      : operation === 'search' ? await service.searchRecall(session, 'deployment')
      : await service.readRecall(session, 'release', saved.id, saved.updatedAt)
    expect(result).toEqual({ ok: false, warning: { code: 'store-unavailable' } })
    expect(service.prepareRecall(session, 'release', true)).toBe('')
    expect(await service.searchRecall(session, 'release')).toEqual({ ok: false, warning: { code: 'store-unavailable' } })

    await writeFile(filename, JSON.stringify({ version: 1, items: [{ ...saved, content: 'release automatic', updatedAt: saved.updatedAt + 1 }] }))
    expect(await service.searchRecall(session, 'release')).toMatchObject({ ok: true, value: [{ summary: 'release automatic' }] })
    expect(service.prepareRecall(session, 'release', true)).toContain('release automatic')
  })

  it.each([true, false])('recalls an external edit after a regular list read (previous list loaded: %s)', async previouslyLoaded => {
    const { service, session, store, tick } = await fixture()
    const other = new MemoryStore({ rootDir: store.rootDir })
    const saved = createMemoryItem({ id: 'release', principalId: owner, scope: 'global', content: 'release manual', source: 'explicit', createdAt: 1, updatedAt: 1 })
    await other.save(owner, { version: 1, items: [saved] })
    if (previouslyLoaded) expect(await service.list(session)).toMatchObject({ ok: true, value: [{ content: 'release manual' }] })
    tick(6_000)
    await service.preloadRecall(session, 'release')
    await service.preloadRecall(session, 'automatic')
    expect(service.prepareRecall(session, 'release', true)).toContain('release manual')
    expect(await service.searchRecall(session, 'automatic')).toEqual({ ok: true, value: [] })

    await other.update(owner, () => ({ version: 1, items: [{ ...saved, content: 'release automatic', updatedAt: saved.updatedAt + 1 }] }))
    tick(5_000)
    expect(await service.list(session)).toMatchObject({ ok: true, value: [{ content: 'release automatic' }] })
    expect(await service.searchRecall(session, 'release')).toMatchObject({ ok: true, value: [{ summary: 'release automatic' }] })
    expect(await service.searchRecall(session, 'automatic')).toMatchObject({ ok: true, value: [{ id: saved.id }] })
    expect(service.prepareRecall(session, 'release', true)).toContain('release automatic')
  })

  it('prepares authoritative lexical results while semantic workers remain pending', async () => {
    let complete!: () => void
    const pending = new Promise<void>(resolve => { complete = resolve })
    let warmups = 0
    const { service, context, session } = await fixture({
      registerMemorySource: () => () => {},
      syncMemory: () => pending,
      warmMemoryQuery: () => { warmups++; return pending },
      searchMemory: () => undefined,
    })
    try {
      await service.save(context, { scope: 'global', content: 'Use strict TypeScript' })
      const prepared = await Promise.race([
        (async () => {
          await service.preload(session)
          await service.primeQuery(session, 'typescript')
          return service.prepare(session, 'typescript', true)
        })(),
        new Promise<string>(resolve => setTimeout(() => resolve('semantic worker blocked prompt'), 500)),
      ])
      expect(prepared).toBe('- Use strict TypeScript')
      expect(warmups).toBe(1)
    } finally {
      complete()
    }
  })

  it('rejects stale edits/deletes and clears only the reviewed set', async () => {
    const { service, context } = await fixture()
    const first = await service.save(context, { scope: 'global', content: 'first' })
    const workspace = await service.save(context, { scope: 'workspace', workspaceId, content: 'workspace' })
    const edited = await service.save(context, { ...first, content: 'new', expectedUpdatedAt: first.updatedAt })
    expect(edited.updatedAt).toBeGreaterThan(first.updatedAt)
    await expect(service.save(context, { ...first, content: 'stale', expectedUpdatedAt: first.updatedAt })).rejects.toMatchObject({ code: 'conflict' })
    await expect(service.remove(context, first.id, first.updatedAt)).rejects.toMatchObject({ code: 'conflict' })
    await service.clearSelected(context, [{ id: edited.id, updatedAt: edited.updatedAt }])
    expect((await service.listManaged(context)).value?.map(item => item.id)).toEqual([workspace.id])
  })

  it.each([true, false])('deletes from the live store with the target already cached: %s', async cached => {
    const { service, context, store } = await fixture()
    const other = new MemoryStore({ rootDir: store.rootDir })
    const target = createMemoryItem({ id: 'target', principalId: owner, scope: 'global', content: 'target note', source: 'explicit', createdAt: 1, updatedAt: 1 })
    const keep = { ...target, id: 'keep', content: 'second note' }
    if (cached) await other.save(owner, { version: 1, items: [target] })
    await service.preload(context)
    await other.save(owner, { version: 1, items: [target, keep] })
    expect(await service.remove(context, target.id, target.updatedAt)).toBe(true)
    expect((await other.load(owner)).items).toEqual([keep])
    expect(await service.remove(context, target.id)).toBe(false)
  })

  it('deduplicates suggestions and makes replacement an explicit version-checked action', async () => {
    const { service, context, store } = await fixture()
    const existing = await service.save(context, { scope: 'global', content: 'Prefer JavaScript' })
    const suggestion = service.suggest(context, { scope: 'global', content: 'Prefer TypeScript' })
    expect(service.suggest(context, { scope: 'global', content: ' Prefer TypeScript ' }).id).toBe(suggestion.id)
    expect((await store.load(owner)).items).toHaveLength(1)
    await service.confirm(context, suggestion.id, { id: existing.id, updatedAt: existing.updatedAt })
    const items = (await store.load(owner)).items
    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({ id: existing.id, content: 'Prefer TypeScript', source: 'confirmed-suggestion' })
    await expect(service.save(context, { scope: 'global', content: 'Prefer TypeScript' })).rejects.toMatchObject({ code: 'duplicate' })
  })

  it('accepts only one decision while a suggestion is being confirmed', async () => {
    const { service, context, store } = await fixture()
    const pending = service.suggest(context, { scope: 'global', content: 'Use release notes' })
    const [first, second, cancellation] = await Promise.allSettled([
      service.confirm(context, pending.id),
      service.confirm(context, pending.id),
      Promise.resolve().then(() => service.cancel(context, pending.id)),
    ])
    expect(first.status).toBe('fulfilled')
    expect(second).toMatchObject({ status: 'rejected', reason: { code: 'conflict' } })
    expect(cancellation).toMatchObject({ status: 'rejected', reason: { code: 'conflict' } })
    expect((await store.load(owner)).items).toEqual([expect.objectContaining({ id: pending.id, updatedAt: pending.createdAt })])
    expect(service.listPending(context)).toEqual([])
  })

  it('checks a suggested replacement against the reviewed record in live storage', async () => {
    const { service, context, store } = await fixture()
    await service.preload(context)
    const other = new MemoryStore({ rootDir: store.rootDir })
    const original = createMemoryItem({ id: 'replace', principalId: owner, scope: 'global', content: 'old note', source: 'explicit', createdAt: 1, updatedAt: 1 })
    await other.save(owner, { version: 1, items: [original] })
    const suggestion = service.suggest(context, { scope: 'global', content: 'new note' })
    const saved = await service.confirm(context, suggestion.id, original)
    expect(saved).toMatchObject({ id: original.id, content: 'new note' })
    const pending = service.suggest(context, { scope: 'global', content: 'next note' })
    const moved = { ...saved, scope: 'workspace' as const, workspaceId, updatedAt: saved.updatedAt + 1 }
    await other.save(owner, { version: 1, items: [moved] })
    await expect(service.confirm(context, pending.id, moved)).rejects.toMatchObject({ code: 'invalid-target' })
    expect((await other.load(owner)).items).toEqual([moved])
    expect(service.listPending(context)).toHaveLength(1)
    expect(await service.confirm(context, pending.id)).toMatchObject({ content: 'next note' })
  })

  it('explains prepared context and ignores only the selected session without deleting data', async () => {
    const { service, context, session } = await fixture()
    const item = await service.save(context, { scope: 'global', content: '项目使用严格模式', tags: ['typescript'] })
    expect(service.prepare(session, 'typescript', true)).toContain(item.content)
    expect(service.recentActivity(session, true).items[0]?.reason).toBe('tag')
    service.ignoreForSession(session, item.id)
    expect(service.prepare(session, 'typescript', true)).toBe('')
    expect((await service.search(session, 'typescript')).value).toEqual([])
    expect((await service.listManaged(context)).value).toHaveLength(1)
    service.ignoreForSession(session, null)
    expect(service.prepare(session, 'typescript', true)).toContain(item.content)
    expect(service.prepare(session, 'typescript', false)).toBe('')
    expect(service.recentActivity(session, false).items).toEqual([])
  })

  it('ranks useful tag/phrase matches and avoids unrelated single-character Chinese matches', () => {
    const item = createMemoryItem({ id: 'rank', principalId: owner, scope: 'global', content: '喜欢简短回复', tags: ['typescript'], source: 'explicit', createdAt: 1, updatedAt: 1 })
    expect(rankMemories([item], { principalId: owner, query: 'typescript', now: 2 })[0]?.reason).toBe('tag')
    expect(rankMemories([item], { principalId: owner, query: '请回复', now: 2 })).toHaveLength(1)
    expect(rankMemories([item], { principalId: owner, query: '修复回调', now: 2 })).toEqual([])
    const strong = { ...item, id: 'strong', content: 'typescript react components', tags: [] }
    const weak = { ...item, id: 'weak', scope: 'session' as const, sessionId, content: 'typescript', tags: [] }
    expect(rankMemories([weak, strong], { principalId: owner, sessionId, query: 'typescript react components', now: 2 })[0]?.item.id).toBe('strong')
  })
})
