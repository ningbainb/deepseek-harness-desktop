import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it, vi } from 'vitest'
import { scopeTarget } from '@deepseek-ai/dsh-scope'
import type { ToolDefinition, ToolExecution } from '@deepseek-ai/dsh-tools'
import type { AccessScope, PrincipalId } from '@ningbainb/dsh-user-scope'
import {
  apply, createMemoryItem, MAX_MEMORY_INJECTION_ITEMS, MAX_MEMORY_L0_INJECTION_LENGTH,
  MAX_MEMORY_L0_SUMMARY_LENGTH, MAX_MEMORY_L1_SUMMARY_LENGTH, MemoryNotFoundError, MemoryService, MemoryStore,
  type MemoryConfig, type MemoryItemInput, type MemoryRecallSummary, type MemorySyncService,
} from '../src/index.ts'

const pathMock = vi.hoisted(() => ({ root: '' }))
vi.mock('@deepseek-ai/dsh-home-paths', () => ({ dshHomePath: () => {
  if (!pathMock.root) throw new Error('Expected temporary memory directory')
  return pathMock.root
} }))

const ownerA = 'owner-a' as PrincipalId
const ownerB = 'owner-b' as PrincipalId
const sessions = [
  { id: 'session-a', workspaceId: 'workspace-a', owner: ownerA, header: { origin: 'manual' } },
  { id: 'session-b', workspaceId: 'workspace-b', owner: ownerA, header: { origin: 'manual' } },
  { id: 'session-c', workspaceId: 'workspace-a', owner: ownerB, header: { origin: 'manual' } },
] as const

function item(id: string, content: string, target: Partial<MemoryItemInput> = {}) {
  return createMemoryItem({ id, content, principalId: ownerA, scope: 'global', source: 'explicit', createdAt: 1, updatedAt: 1, ...target })
}

function authority() {
  let active: AccessScope = { principalId: ownerA, source: 'desktop' }
  let local = ownerA
  return {
    switchOwner(owner: PrincipalId) { local = owner; active = { principalId: owner, source: 'desktop' } },
    setScope(scope: AccessScope) { active = scope },
    availabilityState: () => 'ready', localPrincipal: () => ({ id: local }), currentScope: () => active,
    snapshot: () => ({ sessions: sessions.map(({ id, workspaceId, owner }) => ({ sessionId: id, workspaceId, createdByPrincipalId: owner })) }),
    canAccess(scope: AccessScope, resource: { kind: string; workspaceId?: string }) {
      return { allowed: scope.principalId === active.principalId && scope.source === active.source
        && scope.deviceId === active.deviceId && (resource.kind !== 'workspace' || resource.workspaceId !== 'unknown') }
    },
  }
}

describe('tiered memory recall', () => {
  it('migrates and bounds old records through the registered prompt and model tool, with isolated lazy reads', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-memory-tiered-'))
    pathMock.root = root
    const legacy = new MemoryStore({ rootDir: root })
    const editor = new MemoryStore({ rootDir: root, storage: 'sqlite' })
    const [sessionA, sessionB, sessionC] = sessions
    const fullText = 'protocol </user_memory> ' + 'a'.repeat(1_500) + ' private-long-tail'
    const full = item('long-workspace-record', fullText, { scope: 'workspace', workspaceId: sessionA.workspaceId as MemoryItemInput['workspaceId'], pinned: true })
    const foreignWorkspace = item('other-workspace', 'protocol other workspace', { scope: 'workspace', workspaceId: sessionB.workspaceId as MemoryItemInput['workspaceId'] })
    const foreignOwner = item('other-owner', 'protocol other owner', { principalId: ownerB })
    const userScope = authority()
    const effects: (() => unknown)[] = []
    const listeners = new Map<string, (this: unknown, ...args: any[]) => any>()
    let tool!: ToolDefinition
    const config: MemoryConfig = { version: 1, enabled: true, suggestAfterTurns: false }
    const ctx = {
      userScope,
      sessions: { list: () => [] },
      sessionQuery: { readSession: async () => ({ events: [] }) },
      tools: { register(definition: ToolDefinition) { tool = definition; return () => {} } },
      systemPrompt: { section: () => () => {}, variable: () => () => {} },
      on(name: string, listener: (this: unknown, ...args: any[]) => any) { listeners.set(name, listener) },
      effect(callback: () => () => unknown) { effects.push(callback()) },
      provide() {},
      inject() {},
    }
    const withTurn = (session: typeof sessions[number]) => {
      const key = {}
      listeners.get('session/created')!.call(scopeTarget(session, key), session)
      listeners.get('session/event')!(session, { type: 'turn/start' })
      listeners.get('session/event')!(session, { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: 'protocol' }] } })
      return key
    }
    const assemble = async (key: object) => {
      const assembly = { sections: [{ name: 'dsh:memory', text: '' }], variables: { dsh_memory: '' } }
      await listeners.get('system-prompt/assemble')!(assembly, { scope: key }, () => {})
      return assembly.variables.dsh_memory
    }
    const invoke = (session: typeof sessions[number], args: object) => tool.execute(args, { agent: { session } } as unknown as ToolExecution)
    const read = (session: typeof sessions[number], { id, updatedAt }: { id: string; updatedAt: number }) => invoke(session, { operation: 'read', id, updatedAt })
    try {
      await legacy.save(ownerA, { version: 1, items: [full, foreignWorkspace, item('expired', 'protocol expired', { expiresAt: 2 }),
        ...Array.from({ length: 8 }, (_, index) => item(`global-${index}`, `protocol global ${index} ` + 'b'.repeat(1_500))),
      ] })
      await legacy.save(ownerB, { version: 1, items: [foreignOwner] })
      const oldFilename = legacy.filenameForPrincipal(ownerA)
      const before = await readFile(oldFilename, 'utf8')
      apply(ctx as unknown as Parameters<typeof apply>[0], config)
      const keyA = withTurn(sessionA)
      const l0 = await assemble(keyA)
      const summaries = l0.split('\n').map(line => JSON.parse(line) as MemoryRecallSummary)
      expect(summaries).toHaveLength(MAX_MEMORY_INJECTION_ITEMS)
      expect(l0.length).toBeLessThanOrEqual(MAX_MEMORY_L0_INJECTION_LENGTH)
      expect(summaries[0]).toMatchObject({ tier: 'L0', id: full.id, truncated: true })
      expect(summaries.every(row => row.summary.length <= MAX_MEMORY_L0_SUMMARY_LENGTH && !('content' in row))).toBe(true)
      expect(l0).not.toMatch(/other-workspace|other-owner|expired|private-long-tail|<\/user_memory>/u)
      expect(await readFile(oldFilename, 'utf8')).toBe(before)
      expect((await stat(join(root, ownerA, 'memories.v1.sqlite'))).isFile()).toBe(true)

      const l1 = await invoke(sessionA, { operation: 'search', query: 'model supplied foreign workspace query' })
      expect(l1).toMatchObject({ success: true, items: [], matches: [expect.objectContaining({ id: full.id, tier: 'L1', truncated: true }), ...Array.from({ length: 4 }, () => expect.any(Object))] })
      const l1matches = (l1 as { matches: MemoryRecallSummary<'L1'>[] }).matches
      expect(l1matches.every(row => row.summary.length <= MAX_MEMORY_L1_SUMMARY_LENGTH && !('content' in row))).toBe(true)
      expect(JSON.stringify(l1matches)).not.toContain('private-long-tail')
      expect(await read(sessionA, summaries[0]!)).toMatchObject({ success: true, operation: 'read', items: [{ id: full.id, content: fullText }] })
      expect(await read(sessionA, { id: full.id, updatedAt: 0 })).toMatchObject({ success: false, errorCode: 'not-found' })
      expect(await read(sessionA, { id: 'global-7', updatedAt: 1 })).toMatchObject({ success: false, errorCode: 'not-found' })
      expect(await read(sessionA, foreignWorkspace)).toMatchObject({ success: false, errorCode: 'not-found' })
      await editor.update(ownerA, snapshot => ({ ...snapshot, items: snapshot.items.map(row =>
        row.id === full.id ? { ...row, updatedAt: 2, content: 'protocol edited' } : row) }))
      expect(await read(sessionA, summaries[0]!)).toMatchObject({ success: false, errorCode: 'not-found' })

      const keyB = withTurn(sessionB)
      expect(await assemble(keyB)).toContain(foreignWorkspace.id)
      expect(await read(sessionB, full)).toMatchObject({ success: false, errorCode: 'not-found' })
      userScope.switchOwner(ownerB)
      const keyC = withTurn(sessionC)
      expect(await assemble(keyA)).toBe('')
      expect(await read(sessionA, full)).toMatchObject({ success: false, errorCode: 'access-denied' })
      expect(await assemble(keyC)).toContain(foreignOwner.id)
      expect(await assemble(keyC)).not.toContain(full.id)
      expect(await read(sessionC, full)).toMatchObject({ success: false, errorCode: 'not-found' })
      config.enabled = false
      expect(await assemble(keyC)).toBe('')
      expect(await read(sessionC, foreignOwner)).toMatchObject({ success: false, errorCode: 'disabled' })
    } finally {
      await editor.close()
      for (const dispose of effects.reverse()) await dispose()
      pathMock.root = ''
      await rm(root, { recursive: true, force: true })
    }
  })

  it('refreshes expired summaries and applies session ignoring to both recall levels', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-memory-recall-ttl-'))
    const store = new MemoryStore({ rootDir: root, storage: 'sqlite' })
    let now = 10
    const service = new MemoryService({ userScope: authority(), store, now: () => now })
    const context = service.contextForCurrentSession(sessions[0].id)!
    const expiring = item('soon-expired', 'protocol expires soon', { expiresAt: 11 })
    const lasting = item('lasting-memory', 'protocol permanent')
    try {
      await store.save(ownerA, { version: 1, items: [expiring, lasting] })
      await service.preloadRecall(context, 'protocol')
      expect(service.prepareRecall(context, 'protocol', true)).toContain(expiring.id)
      now++
      expect(await service.searchRecall(context, 'protocol')).toMatchObject({ ok: true, value: [{ id: lasting.id }] })
      expect(service.prepareRecall(context, 'protocol', true)).toContain(lasting.id)
      service.ignoreForSession(context, lasting.id)
      expect(await service.searchRecall(context, 'protocol')).toEqual({ ok: true, value: [] })
      expect(await service.readRecall(context, 'protocol', lasting.id, lasting.updatedAt)).toEqual({ ok: true, value: undefined })
      service.ignoreForSession(context, null)
      expect(await service.searchRecall(context, 'protocol')).toMatchObject({ ok: true, value: [{ id: lasting.id }] })
    } finally {
      await store.close()
      await rm(root, { recursive: true, force: true })
    }
  })

  it('keeps a legacy expiry editable at the recall boundary with revision-safe updates', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-memory-expiry-edit-'))
    const legacy = new MemoryStore({ rootDir: root })
    const store = new MemoryStore({ rootDir: root, storage: 'sqlite' })
    const peer = new MemoryStore({ rootDir: root, storage: 'sqlite' })
    const userScope = authority()
    const expiresAt = 17_123
    let now = expiresAt - 1
    const service = new MemoryService({ userScope, store, now: () => now })
    const otherWindow = new MemoryService({ userScope, store: peer, now: () => now })
    const owner = service.localContext()!
    const session = service.contextForCurrentSession(sessions[0].id)!
    const selection = { principalId: ownerA, scope: 'global' } as const
    const record = item('legacy-expiry', 'protocol temporary preference', { expiresAt })
    const edit = { id: record.id, scope: record.scope, content: record.content, expectedUpdatedAt: record.updatedAt }
    try {
      await legacy.save(ownerA, { version: 1, items: [record] })
      await expect(service.readRecall(session, 'protocol', record.id, record.updatedAt)).resolves.toMatchObject({
        ok: true, value: { id: record.id, expiresAt },
      })
      expect(service.prepareRecall(session, 'protocol', true)).toContain(record.id)
      await expect(service.exportMemory(selection)).resolves.toMatchObject({
        version: 1, target: { scope: 'global' }, items: [{ id: record.id, expiresAt }],
      })

      now = expiresAt
      expect(service.prepareRecall(session, 'protocol', true)).toBe('')
      await expect(service.readRecall(session, 'protocol', record.id, record.updatedAt)).resolves.toEqual({ ok: true, value: undefined })
      await expect(service.list(session)).resolves.toEqual({ ok: true, value: [] })
      await expect(service.exportMemory(selection)).resolves.toMatchObject({ items: [] })
      await expect(service.listManaged(owner, true)).resolves.toEqual({ ok: true, value: [record] })

      const updated = await service.save(owner, { ...edit, expiresAt: expiresAt + 1 })
      await expect(otherWindow.save(owner, edit)).rejects.toMatchObject({ code: 'conflict' })
      await expect(otherWindow.listManaged(owner, true)).resolves.toEqual({ ok: true, value: [updated] })
      const cleared = await otherWindow.save(owner, { ...edit, expectedUpdatedAt: updated.updatedAt })
      expect(cleared).not.toHaveProperty('expiresAt')
      expect(cleared).toMatchObject({ id: record.id, createdAt: record.createdAt, updatedAt: updated.updatedAt + 1 })
      const exported = await service.exportMemory(selection)
      expect(exported.items).toMatchObject([{ id: record.id }])
      expect(exported.items[0]).not.toHaveProperty('expiresAt')
      await expect(legacy.load(ownerA)).resolves.toEqual({ version: 1, items: [record] })

      userScope.switchOwner(ownerB)
      await expect(otherWindow.listManaged(otherWindow.localContext()!, true)).resolves.toEqual({ ok: true, value: [] })
      await expect(otherWindow.save(owner, { ...edit, expectedUpdatedAt: cleared.updatedAt })).rejects.toMatchObject({ code: 'invalid-target' })
    } finally {
      await Promise.all([store.close(), peer.close()])
      await rm(root, { recursive: true, force: true })
    }
  })

  it('exports and imports one explicit desktop scope, filters credentials, and rejects cross-scope overwrite', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-memory-sync-'))
    const store = new MemoryStore({ rootDir: root, storage: 'sqlite' })
    const userScope = authority()
    const service: MemorySyncService = new MemoryService({ userScope, store, now: () => 10 })
    const { workspaceId } = sessions[0]
    const selection = { principalId: ownerA, scope: 'workspace', workspaceId } as const
    const member = item('workspace-entry', 'workspace fact', { ...selection, workspaceId: workspaceId as MemoryItemInput['workspaceId'] })
    const global = item('global-entry', 'global fact')
    const credential = 'sk-' + 'a'.repeat(20)
    try {
      await store.save(ownerA, { version: 1, items: [member, global, { ...member, id: 'legacy-sensitive-tag', tags: [credential] },
        { ...member, id: 'expired', expiresAt: 10 },
      ] })
      const selected = await service.exportMemory(selection)
      expect(selected).toMatchObject({ version: 1, target: { scope: 'workspace', workspaceId }, items: [{ id: member.id, content: member.content }] })
      expect(JSON.stringify(selected)).not.toMatch(/principalId|global-entry|legacy-sensitive-tag|expired/u)
      const updated = { ...selected.items[0]!, content: 'updated workspace fact', updatedAt: 2 }
      const incoming = { ...selected, items: [updated, { ...updated, id: global.id, content: 'scope collision' }] }
      expect(await service.importMemory(selection, incoming)).toEqual({ inserted: 0, updated: 1, skipped: 1 })
      expect(await service.importMemory(selection, incoming)).toEqual({ inserted: 0, updated: 0, skipped: 2 })
      expect((await store.load(ownerA)).items.find(row => row.id === global.id)?.content).toBe(global.content)
      await expect(service.importMemory(selection, { ...incoming, target: { scope: 'workspace', workspaceId: 'workspace-b' } })).rejects.toMatchObject({ code: 'invalid' })
      await expect(service.importMemory(selection, { ...selected, items: [{ ...updated, updatedAt: 3, tags: [credential] }] })).rejects.toMatchObject({ code: 'invalid' })
      await expect(service.exportMemory({ ...selection, principalId: ownerB })).rejects.toMatchObject({ code: 'access-denied' })
      userScope.setScope({ principalId: ownerA, source: 'remote' })
      await expect(service.exportMemory(selection)).rejects.toMatchObject({ code: 'access-denied' })
    } finally {
      await store.close()
      await rm(root, { recursive: true, force: true })
    }
  })

  it.each([
    ['json', 'json'], ['sqlite', 'sqlite'], ['json', 'sqlite'],
  ] as const)('keeps deleted memories out of older backups on %s to %s reopen', async (storage, reopenedStorage) => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-memory-forget-'))
    const selection = { principalId: ownerA, scope: 'global' } as const
    const store = new MemoryStore({ rootDir: root, storage })
    const reopenedStore = new MemoryStore({ rootDir: root, storage: reopenedStorage })
    const service = new MemoryService({ userScope: authority(), store, now: () => 10 })
    const reopened = new MemoryService({ userScope: authority(), store: reopenedStore, now: () => 11 })
    try {
      const context = service.localContext()!
      const first = await service.save(context, { scope: 'global', content: 'Delete one backup fact' })
      const second = await service.save(context, { scope: 'global', content: 'Delete selected backup fact' })
      await service.save(context, { scope: 'global', content: 'Clear remaining backup fact' })
      const stale = await service.exportMemory(selection)
      expect(stale.items).toHaveLength(3)
      expect(await service.remove(context, first.id, first.updatedAt)).toBe(true)
      await service.clearSelected(context, [{ id: second.id, updatedAt: second.updatedAt }])
      await service.clear(context)
      await store.close()

      const unrelated = { ...stale.items[0]!, id: 'fresh-backup-item', content: 'New backup fact' }
      const incoming = { ...stale, items: [...stale.items, unrelated] }
      expect(await reopened.importMemory(selection, incoming)).toEqual({ inserted: 1, updated: 0, skipped: 3 })
      expect((await reopened.exportMemory(selection)).items).toEqual([unrelated])
      await expect(reopened.save(reopened.localContext()!, {
        id: first.id, scope: 'global', content: 'Delayed edit from another window',
      })).rejects.toMatchObject({ code: 'conflict' })
    } finally {
      await store.close()
      await reopenedStore.close()
      await rm(root, { recursive: true, force: true })
    }
  })

  it('migrates a v1 SQLite owner and commits deletion receipts with the snapshot', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-memory-forget-v1-'))
    const legacy = new MemoryStore({ rootDir: root })
    const store = new MemoryStore({ rootDir: root, storage: 'sqlite' })
    const sibling = new MemoryStore({ rootDir: root, storage: 'sqlite' })
    const userScope = authority()
    const service = new MemoryService({ userScope, store, now: () => 10 })
    const secondWindow = new MemoryService({ userScope, store: sibling, now: () => 10 })
    const selection = { principalId: ownerA, scope: 'global' } as const
    const fact = item('legacy-fact', 'Only store the deletion digest')
    let db: DatabaseSync | undefined
    try {
      await legacy.save(ownerA, { version: 1, items: [fact] })
      db = new DatabaseSync(join(dirname(legacy.filenameForPrincipal(ownerA)), 'memories.v1.sqlite'))
      db.exec(`CREATE TABLE memory_snapshot (id INTEGER PRIMARY KEY CHECK (id = 1), revision INTEGER NOT NULL, payload TEXT NOT NULL) STRICT;
        PRAGMA user_version = 1;`)
      db.prepare('INSERT INTO memory_snapshot VALUES (1, 1, ?)').run(JSON.stringify({ version: 1, items: [fact] }))
      const backup = await service.exportMemory(selection)
      const context = service.localContext()!
      db.exec(`CREATE TRIGGER interrupt_snapshot BEFORE INSERT ON memory_snapshot BEGIN SELECT RAISE(ABORT, 'fixture write failure'); END;`)
      await expect(service.remove(context, fact.id, fact.updatedAt)).rejects.toMatchObject({ code: 'io' })
      expect(db.prepare('SELECT digest FROM memory_deletion_v1').all()).toEqual([])
      expect((await store.load(ownerA)).items).toEqual([fact])
      db.exec('DROP TRIGGER interrupt_snapshot')

      await Promise.all([service.remove(context, fact.id, fact.updatedAt), secondWindow.importMemory(selection, backup)])
      expect((await service.exportMemory(selection)).items).toEqual([])
      expect(await secondWindow.importMemory(selection, backup)).toEqual({ inserted: 0, updated: 0, skipped: 1 })
      expect(db.prepare('SELECT digest FROM memory_deletion_v1').all()).toEqual([{ digest: expect.stringMatching(/^[a-f0-9]{64}$/u) }])
      expect(db.prepare('PRAGMA user_version').get()).toMatchObject({ user_version: 1 })
    } finally {
      db?.close()
      await sibling.close()
      await store.close()
      await rm(root, { recursive: true, force: true })
    }
  })

  it.each([
    ['sqlite', 'sqlite'], ['json', 'json'], ['json', 'sqlite'],
  ] as const)('suppresses a confirmed turn after replacing and deleting its memory (%s to %s)', async (storage, reopenedStorage) => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-memory-turn-confirmation-'))
    const store = new MemoryStore({ rootDir: root, storage })
    const reopenedStore = new MemoryStore({ rootDir: root, storage: reopenedStorage })
    const service = new MemoryService({ userScope: authority(), store, now: () => 10 })
    const reopened = new MemoryService({ userScope: authority(), store: reopenedStore, now: () => 20 })
    const sessionId = sessions[0].id
    const evidence = { seq: 12, time: 50 }
    const draft = { scope: 'session', sessionId, content: 'An earlier accepted preference' } as const
    try {
      const context = service.contextForCurrentSession(sessionId)!
      const existing = await service.save(context, draft)
      const suggestion = await service.suggestFromTurn(context, 'Use a smaller fixture from this turn.', evidence, () => true)
      expect(suggestion?.item).toMatchObject({ scope: 'session', sessionId, source: 'confirmed-suggestion' })
      const replacement = await service.confirm(context, suggestion!.id, { id: existing.id, updatedAt: existing.updatedAt })
      expect(replacement.id).toBe(existing.id)
      expect(await service.remove(context, replacement.id, replacement.updatedAt)).toBe(true)
      await store.close()

      const filename = store.filenameForPrincipal(ownerA)
      if (storage === 'sqlite') {
        const db = new DatabaseSync(join(dirname(filename), 'memories.v1.sqlite'), { readOnly: true })
        try {
          expect(db.prepare('SELECT * FROM memory_turn_confirmation_v1').all())
            .toEqual([{ digest: expect.stringMatching(/^[a-f0-9]{64}$/u) }])
        } finally { db.close() }
      } else {
        const document = JSON.parse(await readFile(filename, 'utf8'))
        expect(document).toMatchObject({ items: [], confirmedTurnDigests: [expect.stringMatching(/^[a-f0-9]{64}$/u)] })
        expect(JSON.stringify(document)).not.toContain('Use a smaller fixture')
      }

      const live = reopened.contextForCurrentSession(sessionId)!
      expect(await reopened.suggestFromTurn(live, 'Use a smaller fixture from this turn.', evidence, () => true)).toBeUndefined()
      expect(reopened.listPending(live)).toEqual([])
      expect((await reopenedStore.load(ownerA)).items).toEqual([])
      expect(await reopened.suggestFromTurn(live, 'Use a smaller fixture from this turn.', { ...evidence, seq: 13 }, () => true))
        .toMatchObject({ item: { sessionId } })
    } finally {
      await store.close()
      await reopenedStore.close()
      await rm(root, { recursive: true, force: true })
    }
  })

  it('commits one approval for the same evidence across simultaneous memory services', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-memory-concurrent-turn-'))
    const store = new MemoryStore({ rootDir: root, storage: 'sqlite' })
    const sibling = new MemoryStore({ rootDir: root, storage: 'sqlite' })
    const first = new MemoryService({ userScope: authority(), store, now: () => 10 })
    const second = new MemoryService({ userScope: authority(), store: sibling, now: () => 20 })
    const firstContext = first.contextForCurrentSession(sessions[0].id)!
    const secondContext = second.contextForCurrentSession(sessions[0].id)!
    const evidence = { seq: 12, time: 50 }
    try {
      const left = await first.suggestFromTurn(firstContext, 'Use a local fixture.', evidence, () => true)
      const right = await second.suggestFromTurn(secondContext, 'Use a tiny fixture.', evidence, () => true)
      const outcomes = await Promise.allSettled([first.confirm(firstContext, left!.id), second.confirm(secondContext, right!.id)])
      expect(outcomes.filter(outcome => outcome.status === 'fulfilled')).toHaveLength(1)
      expect(outcomes.find(outcome => outcome.status === 'rejected')).toMatchObject({ reason: { code: 'conflict' } })
      expect((await store.load(ownerA)).items).toHaveLength(1)
    } finally {
      await store.close()
      await sibling.close()
      await rm(root, { recursive: true, force: true })
    }
  })

  it('requires source validation on reopened proposals and consumes the durable candidate when approved', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-memory-turn-review-'))
    const writer = new MemoryStore({ rootDir: root, storage: 'sqlite' })
    const reopenedStore = new MemoryStore({ rootDir: root, storage: 'sqlite' })
    const first = new MemoryService({ userScope: authority(), store: writer, now: () => 100 })
    const evidenceCheck = vi.fn(async () => false)
    const reopened = new MemoryService({ userScope: authority(), store: reopenedStore, now: () => 200,
      validateRetainedTurn: evidenceCheck,
    })
    const sessionId = sessions[0].id
    const firstContext = first.contextForCurrentSession(sessionId)!
    const reopenedContext = reopened.contextForCurrentSession(sessionId)!
    const observation = { seq: 21, time: 75 }
    const content = 'Use a retained local fixture.'
    try {
      await first.setTurnRetention(first.localContext()!, true)
      const candidate = await first.suggestFromTurn(firstContext, content, observation, () => true)
      expect(candidate).toBeDefined()
      await writer.close()
      expect(await reopened.listReviewableSuggestions(reopenedContext)).toEqual({ retainTurnSuggestions: true, items: [candidate] })
      await expect(reopened.confirm(reopenedContext, candidate!.id)).rejects.toBeInstanceOf(MemoryNotFoundError)
      expect(evidenceCheck).toHaveBeenCalledOnce()
      expect((await reopenedStore.load(ownerA)).items).toEqual([])

      evidenceCheck.mockResolvedValue(true)
      const saved = await reopened.confirm(reopenedContext, candidate!.id)
      expect(saved).toMatchObject({ content, sessionId })
      expect(await reopened.listReviewableSuggestions(reopenedContext)).toEqual({ retainTurnSuggestions: true, items: [] })
      expect(await reopened.suggestFromTurn(reopenedContext, content, observation, () => true)).toBeUndefined()
      await reopenedStore.close()
      const expiryOnly = await reopened.save(reopenedContext, {
        id: saved.id, content, scope: 'session', sessionId, expiresAt: 1_000, expectedUpdatedAt: saved.updatedAt,
      })
      await expect(reopened.findTurnSource(reopenedContext, saved.id, saved.updatedAt)).resolves.toBeUndefined()
      const source = () => reopened.findTurnSource(reopenedContext, expiryOnly.id, expiryOnly.updatedAt)
      await expect(source()).resolves.toEqual({ sessionId, ...observation })
      await expect(reopened.findTurnSource(reopened.contextForCurrentSession(sessions[1].id)!, expiryOnly.id, expiryOnly.updatedAt))
        .resolves.toBeUndefined()
      evidenceCheck.mockResolvedValue(false)
      await expect(source()).resolves.toBeUndefined()
      let verifying!: () => void
      let finishVerification!: (valid: boolean) => void
      const started = new Promise<void>(resolve => { verifying = resolve })
      const verification = new Promise<boolean>(resolve => { finishVerification = resolve })
      evidenceCheck.mockImplementationOnce(() => { verifying(); return verification })
      const staleRead = source()
      await started
      const edited = await reopened.save(reopenedContext, {
        id: saved.id, content: 'Use the edited fixture.', scope: 'session', sessionId,
        expectedUpdatedAt: expiryOnly.updatedAt,
      }).finally(() => finishVerification(true))
      await expect(staleRead).resolves.toBeUndefined()
      await expect(source()).resolves.toBeUndefined()
      await expect(reopened.findTurnSource(reopenedContext, edited.id, edited.updatedAt)).resolves.toBeUndefined()
      await expect(reopened.findMemoryEvidence(reopenedContext, edited.id, edited.updatedAt))
        .resolves.toEqual({ replacesUpdatedAt: expiryOnly.updatedAt })
      const database = new DatabaseSync(join(dirname(reopenedStore.filenameForPrincipal(ownerA)), 'memories.v1.sqlite'), { readOnly: true })
      try {
        expect(database.prepare('SELECT count(*) AS count FROM memory_turn_source_v1').get()?.count).toBe(0)
      } finally { database.close() }
    } finally {
      await writer.close()
      await reopenedStore.close()
      await rm(root, { recursive: true, force: true })
    }
  })

  it.each([
    ['sqlite', 'sqlite'], ['json', 'json'], ['json', 'sqlite'],
  ] as const)('keeps current replacement metadata without older text across %s to %s', async (storage, reopenedStorage) => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-memory-version-links-'))
    const writer = new MemoryStore({ rootDir: root, storage })
    const reader = new MemoryStore({ rootDir: root, storage: reopenedStorage })
    const userScope = authority()
    const service = new MemoryService({ userScope, store: writer, now: () => 10 })
    const reopened = new MemoryService({ userScope, store: reader, now: () => 20 })
    const draft = { scope: 'global', content: 'The earlier workstation fact.' } as const
    try {
      const owner = service.localContext()!
      const older = await service.save(owner, draft)
      const current = await service.save(owner, { ...draft, id: older.id, expectedUpdatedAt: older.updatedAt, content: 'The new workstation fact.' })
      await writer.close()

      const newOwner = reopened.localContext()!
      await expect(reopened.findMemoryEvidence(newOwner, older.id, older.updatedAt)).resolves.toEqual({})
      await expect(reopened.findMemoryEvidence(newOwner, current.id, current.updatedAt))
        .resolves.toEqual({ replacesUpdatedAt: older.updatedAt })
      const pinned = await reopened.save(newOwner, { ...draft, id: current.id, content: current.content,
        pinned: true, expectedUpdatedAt: current.updatedAt })
      await expect(reopened.findMemoryEvidence(newOwner, pinned.id, pinned.updatedAt))
        .resolves.toEqual({ replacesUpdatedAt: older.updatedAt })
      const exported = await reopened.exportMemory({ principalId: ownerA, scope: 'global' })
      expect(exported.items).toHaveLength(1)
      expect(exported.items[0]).toMatchObject({ id: older.id, content: current.content })
      expect(JSON.stringify(exported)).not.toMatch(/earlier workstation|replacesUpdatedAt/u)

      userScope.switchOwner(ownerB)
      await expect(reopened.findMemoryEvidence(reopened.localContext()!, pinned.id, pinned.updatedAt)).resolves.toEqual({})
      userScope.switchOwner(ownerA)
      const manager = reopened.localContext()!
      await expect(reopened.remove(manager, pinned.id, pinned.updatedAt)).resolves.toBe(true)
      await expect(reopened.findMemoryEvidence(manager, pinned.id, pinned.updatedAt)).resolves.toEqual({})
    } finally {
      await writer.close()
      await reader.close()
      await rm(root, { recursive: true, force: true })
    }
  })

  it('keeps a new suggestion out of SQLite until its source turn is durable and still authorized', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-memory-turn-checkpoint-'))
    const store = new MemoryStore({ rootDir: root, storage: 'sqlite' })
    const service = new MemoryService({ userScope: authority(), store, now: () => 100 })
    const context = service.contextForCurrentSession(sessions[0].id)!
    const evidence = { seq: 16, time: 80 }
    const content = 'Use an independently durable fixture.'
    let allowed = true
    const canPublish = () => allowed
    const checkpoint = vi.fn(async () => false)
    try {
      const transient = await service.suggestFromTurn(context, content, evidence, canPublish, checkpoint)
      expect(transient).toBeDefined()
      expect(checkpoint).not.toHaveBeenCalled()
      expect(service.cancel(context, transient!.id)).toBe(true)
      await service.setTurnRetention(service.localContext()!, true)

      await expect(service.suggestFromTurn(context, content, evidence, canPublish, checkpoint)).resolves.toBeUndefined()
      expect(checkpoint).toHaveBeenCalledOnce()
      expect((await store.readTurnQueue(ownerA, 100)).candidates).toEqual([])

      const started = Promise.withResolvers<void>()
      const committed = Promise.withResolvers<boolean>()
      checkpoint.mockImplementationOnce(async () => {
        started.resolve()
        return committed.promise
      })
      const pending = service.suggestFromTurn(context, content, evidence, canPublish, checkpoint)
      await started.promise
      expect((await store.readTurnQueue(ownerA, 100)).candidates).toEqual([])
      allowed = false
      committed.resolve(true)
      await expect(pending).resolves.toBeUndefined()
      expect((await store.readTurnQueue(ownerA, 100)).candidates).toEqual([])

      allowed = true
      checkpoint.mockResolvedValue(true)
      const retained = await service.suggestFromTurn(context, content, evidence, canPublish, checkpoint)
      expect((await store.readTurnQueue(ownerA, 100)).candidates).toEqual([
        expect.objectContaining({ item: expect.objectContaining({ id: retained?.id, content }) }),
      ])
    } finally {
      await store.close()
      await rm(root, { recursive: true, force: true })
    }
  })

  it('settles retained copies when a suggestion from before consent is confirmed in another window', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-memory-queued-transition-'))
    const store = new MemoryStore({ rootDir: root, storage: 'sqlite' })
    const sibling = new MemoryStore({ rootDir: root, storage: 'sqlite' })
    const first = new MemoryService({ userScope: authority(), store, now: () => 100 })
    const second = new MemoryService({ userScope: authority(), store: sibling, now: () => 200 })
    const firstContext = first.contextForCurrentSession(sessions[0].id)!
    const secondContext = second.contextForCurrentSession(sessions[0].id)!
    const evidence = { seq: 30, time: 82 }
    const content = 'Use the first draft.'
    try {
      const ephemeral = await first.suggestFromTurn(firstContext, content, evidence, () => true)
      await second.setTurnRetention(second.localContext()!, true)
      const retained = await second.suggestFromTurn(secondContext, content, evidence, () => true)
      expect(retained?.id).not.toBe(ephemeral!.id)
      expect((await sibling.readTurnQueue(ownerA, 200)).candidates).toHaveLength(1)

      expect(await first.confirm(firstContext, ephemeral!.id)).toMatchObject({ content })
      expect((await sibling.readTurnQueue(ownerA, 200)).candidates).toEqual([])
    } finally {
      await store.close()
      await sibling.close()
      await rm(root, { recursive: true, force: true })
    }
  })

  it('remembers an explicit dismissal after restart and rejects a stale suggestion from another window', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-memory-turn-dismissal-'))
    const writer = new MemoryStore({ rootDir: root, storage: 'sqlite' })
    const editor = new MemoryStore({ rootDir: root, storage: 'sqlite' })
    const reopenedStore = new MemoryStore({ rootDir: root, storage: 'sqlite' })
    const first = new MemoryService({ userScope: authority(), store: writer, now: () => 100 })
    const second = new MemoryService({ userScope: authority(), store: editor, now: () => 200 })
    const reopened = new MemoryService({ userScope: authority(), store: reopenedStore, now: () => 300 })
    const sessionId = sessions[0].id
    const context = (service: MemoryService) => service.contextForCurrentSession(sessionId)!
    const evidence = { seq: 31, time: 83 }
    const content = 'Use the locally retained checklist.'
    try {
      const stale = await first.suggestFromTurn(context(first), content, evidence, () => true)
      expect(stale).toBeDefined()
      await second.setTurnRetention(second.localContext()!, true)
      const retained = await second.suggestFromTurn(context(second), content, evidence, () => true)
      expect(retained).toBeDefined()
      await expect(second.cancelReviewableSuggestion(context(second), retained!.id)).resolves.toBe(true)
      await editor.close()

      expect(await reopened.suggestFromTurn(context(reopened), content, evidence, () => true)).toBeUndefined()
      await reopened.setTurnRetention(reopened.localContext()!, false)
      expect(await reopened.suggestFromTurn(context(reopened), content, evidence, () => true)).toBeUndefined()
      await expect(first.confirm(context(first), stale!.id)).rejects.toMatchObject({ code: 'conflict' })
      expect((await reopenedStore.load(ownerA)).items).toEqual([])
      expect(await reopened.suggestFromTurn(context(reopened), content, { ...evidence, seq: 32 }, () => true)).toBeDefined()
    } finally {
      await writer.close()
      await editor.close()
      await reopenedStore.close()
      await rm(root, { recursive: true, force: true })
    }
  })

  it('collects only memory decisions made under the independent active review grant', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-memory-review-grant-'))
    const store = new MemoryStore({ rootDir: root, storage: 'sqlite' })
    const userScope = authority()
    let now = 100
    const service = new MemoryService({ userScope, store, now: () => now, validateRetainedTurn: async () => true })
    const owner = service.localContext()!
    const session = service.contextForCurrentSession(sessions[0].id)!
    const create = async (seq: number, content: string) => {
      const candidate = await service.suggestFromTurn(session, content, { seq, time: now }, () => true)
      expect(candidate).toBeDefined()
      return candidate!.id
    }
    try {
      await service.setTurnRetention(owner, true)
      await service.confirm(session, await create(1, 'Use four-digit dates.'))
      await expect(service.readReviewStats(owner)).resolves.toEqual({ mode: 'off', revision: 0, confirmed: 0, dismissed: 0 })
      await service.setReviewMode(owner, 'active', 0)
      await service.confirm(session, await create(2, 'Use the blue template.'))
      await service.setReviewMode(owner, 'paused', 1)
      await expect(service.setReviewMode(owner, 'active', 1)).rejects.toMatchObject({ code: 'conflict' })
      await service.confirm(session, await create(3, 'Use the short template.'))
      await service.setReviewMode(owner, 'active', 2)
      await service.cancelReviewableSuggestion(session, await create(4, 'Use the large template.'))
      await store.close()
      await expect(service.readReviewStats(owner)).resolves.toEqual({ mode: 'active', revision: 3, confirmed: 1, dismissed: 1 })
      await expect(service.readReviewStats(session)).rejects.toThrow()

      userScope.switchOwner(ownerB)
      await expect(service.readReviewStats(service.localContext()!)).resolves.toEqual({ mode: 'off', revision: 0, confirmed: 0, dismissed: 0 })
      await expect(service.readReviewStats(owner)).rejects.toThrow()
      userScope.switchOwner(ownerA)
      now += 30 * 24 * 60 * 60 * 1_000
      await expect(service.readReviewStats(owner)).resolves.toMatchObject({ mode: 'active', confirmed: 0, dismissed: 0 })
      await service.confirm(session, await create(5, 'Use the new template.'))
      await expect(service.readReviewStats(owner)).resolves.toMatchObject({ confirmed: 1, dismissed: 0 })
      await expect(service.setReviewMode(owner, 'off', 3)).resolves.toEqual({ mode: 'off', revision: 4, confirmed: 0, dismissed: 0 })
      expect((await store.load(ownerA)).items).toHaveLength(4)
    } finally {
      await store.close()
      await rm(root, { recursive: true, force: true })
    }
  })
})
