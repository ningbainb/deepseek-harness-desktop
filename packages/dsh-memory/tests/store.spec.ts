import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative, sep } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { PrincipalId } from '@ningbainb/dsh-user-scope'
import { MemoryStore, MemoryStoreError, createMemoryItem } from '../src/index.ts'
import { MAX_MEMORY_ITEMS } from '../src/core/schema.ts'

const principalA = 'principal-store-a' as PrincipalId
const principalB = 'principal-store-b' as PrincipalId

function item(id: string, content: string) {
  return createMemoryItem({
    id,
    principalId: principalA,
    scope: 'global',
    content,
    source: 'explicit',
    createdAt: 1,
    updatedAt: 1,
  })
}

describe('memory store', () => {
  it('uses one owner directory and keeps principals isolated across reloads', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-memory-'))
    const store = new MemoryStore({ rootDir: root })
    await store.save(principalA, { version: 1, items: [item('one', 'one')] })
    expect((await store.load(principalA)).items[0]?.content).toBe('one')
    expect((await store.load(principalB)).items).toEqual([])
    expect(store.filenameForPrincipal(principalA)).toContain(join(root, principalA, 'memories.json'))
  })

  it('serializes concurrent read-modify-write updates', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-memory-'))
    const store = new MemoryStore({ rootDir: root })
    await Promise.all([
      store.update(principalA, current => ({ version: 1, items: [...current.items, item('one', 'one')] })),
      store.update(principalA, current => ({ version: 1, items: [...current.items, item('two', 'two')] })),
    ])
    expect((await store.load(principalA)).items.map(value => value.id).sort()).toEqual(['one', 'two'])
  })

  it.each(['', '\uFEFF'])('migrates an owner snapshot with UTF-8 prefix %j and preserves the legacy file bytes', async prefix => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-memory-sqlite-'))
    const legacy = new MemoryStore({ rootDir: root })
    const filename = legacy.filenameForPrincipal(principalA)
    await legacy.save(principalA, { version: 1, items: [item('legacy', 'legacy')] })
    const before = prefix + await readFile(filename, 'utf8')
    if (prefix) await writeFile(filename, before, 'utf8')
    const writer = new MemoryStore({ rootDir: root, storage: 'sqlite' })
    const sibling = new MemoryStore({ rootDir: root, storage: 'sqlite' })
    try {
      expect((await writer.load(principalA)).items.map(value => value.id)).toEqual(['legacy'])
      await Promise.all([
        writer.update(principalA, current => ({ ...current, items: [...current.items, item('first', 'one')] })),
        sibling.update(principalA, current => ({ ...current, items: [...current.items, item('second', 'two')] })),
      ])
      expect((await sibling.load(principalA)).items.map(value => value.id).sort()).toEqual(['first', 'legacy', 'second'])
      expect((await sibling.load(principalB)).items).toEqual([])
      expect(await readFile(filename, 'utf8')).toBe(before)
    } finally {
      await writer.close()
      await sibling.close()
      await rm(root, { recursive: true, force: true })
    }
  })

  it('preserves a full snapshot, its original JSON and owner isolation through SQLite migration and reopen', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-memory-full-sqlite-'))
    const legacy = new MemoryStore({ rootDir: root })
    const writer = new MemoryStore({ rootDir: root, storage: 'sqlite' })
    const reopened = new MemoryStore({ rootDir: root, storage: 'sqlite' })
    const items = Array.from({ length: MAX_MEMORY_ITEMS }, (_, index) =>
      item(`full-fixture-${index}`, `Workspace preference ${index}`))
    const expected = { version: 1 as const, items }
    const [first, ...rest] = items
    const before = JSON.stringify({ version: 1, items: [first, { ...first, content: 'duplicate' }, ...rest] })
    try {
      await legacy.save(principalA, expected)
      const filename = legacy.filenameForPrincipal(principalA)
      await writeFile(filename, before, 'utf8')
      expect(await writer.load(principalA)).toEqual(expected)
      await writer.close()

      expect(await reopened.load(principalA)).toEqual(expected)
      expect((await reopened.load(principalB)).items).toEqual([])
      expect(await readFile(filename, 'utf8')).toBe(before)
    } finally {
      await writer.close()
      await reopened.close()
      await rm(root, { recursive: true, force: true })
    }
  })

  it('keeps drive-relative principal IDs inside the memory root', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-memory-'))
    const store = new MemoryStore({ rootDir: root })
    const principal = 'A:outside' as PrincipalId
    if (process.platform === 'win32') {
      expect(() => store.filenameForPrincipal(principal)).toThrow(/invalid memory principal id/u)
      return
    }
    const filename = store.filenameForPrincipal(principal)
    const ownerRelative = relative(root, filename)
    expect(ownerRelative === '..' || ownerRelative.startsWith(`..${sep}`)).toBe(false)
  })

  it('keeps a bounded turn candidate queue only under the current owner authorization', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-memory-turn-queue-'))
    const writer = new MemoryStore({ rootDir: root, storage: 'sqlite' })
    const reader = new MemoryStore({ rootDir: root, storage: 'sqlite' })
    const pending = {
      ...item('turn-preview', 'A short suggestion'),
      scope: 'session' as const,
      sessionId: 'session-turn-fixture' as NonNullable<ReturnType<typeof item>['sessionId']>,
      source: 'confirmed-suggestion' as const,
    }
    const key = JSON.stringify([pending.sessionId, 14, 21])
    try {
      const disabled = await writer.readTurnQueue(principalA, 100)
      expect(disabled).toMatchObject({ enabled: false, candidates: [] })
      expect(await writer.retainTurnCandidate(principalA, pending, key, disabled.revision, 100)).toBeUndefined()

      const enabled = await writer.setTurnRetention(principalA, true)
      expect(enabled.enabled).toBe(true)
      expect((await writer.retainTurnCandidate(principalA, pending, key, enabled.revision, 100))?.item.id).toBe(pending.id)
      expect((await writer.retainTurnCandidate(principalA, { ...pending, id: 'turn-duplicate' }, key, enabled.revision, 101))?.item.id).toBe(pending.id)
      for (let index = 0; index < 31; index++) {
        const candidate = { ...pending, id: 'turn-' + index }
        expect(await writer.retainTurnCandidate(principalA, candidate, JSON.stringify([pending.sessionId, 20 + index, 50]), enabled.revision, 100)).toBeDefined()
      }
      expect(await writer.retainTurnCandidate(principalA, { ...pending, id: 'overflow' },
        JSON.stringify([pending.sessionId, 100, 50]), enabled.revision, 100)).toBeUndefined()
      await writer.close()

      const reopened = (await reader.readTurnQueue(principalA, 102)).candidates
      expect(reopened).toHaveLength(32)
      expect(reopened.find(candidate => candidate.item.id === pending.id)).toMatchObject({ item: pending, key })
      expect((await reader.readTurnQueue(principalB, 102)).candidates).toEqual([])
      expect((await reader.readTurnQueue(principalA, 100 + 7 * 24 * 60 * 60 * 1_000)).candidates).toEqual([])
      const revoked = await reader.setTurnRetention(principalA, false)
      expect(revoked.enabled).toBe(false)
      expect((await reader.readTurnQueue(principalA, 103)).candidates).toEqual([])
      const approvedAgain = await reader.setTurnRetention(principalA, true)
      expect(approvedAgain.revision).toBeGreaterThan(enabled.revision)
      expect(await reader.retainTurnCandidate(principalA, { ...pending, id: 'turn-stale' }, key, enabled.revision, 103)).toBeUndefined()
      expect((await reader.readTurnQueue(principalA, 103)).candidates).toEqual([])
    } finally {
      await writer.close()
      await reader.close()
      await rm(root, { recursive: true, force: true })
    }
  })

  it('waits for the official lock during a direct save', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-memory-'))
    const store = new MemoryStore({ rootDir: root, lockWaitMs: 1_000 })
    const initial = { version: 1 as const, items: [item('one', 'one')] }
    await store.save(principalA, initial)
    const filename = store.filenameForPrincipal(principalA)
    const lockFilename = filename + '.lock'
    await writeFile(lockFilename, 'test lock', 'utf8')
    const next = { version: 1 as const, items: [item('two', 'two')] }
    try {
      const pending = store.save(principalA, next)
      await new Promise(resolve => setTimeout(resolve, 50))
      const current = JSON.parse(await readFile(filename, 'utf8')) as { items: { id: string }[] }
      expect(current.items.map(value => value.id)).toEqual(['one'])
      await rm(lockFilename, { force: true })
      await pending
      expect((await store.load(principalA)).items.map(value => value.id)).toEqual(['two'])
    } finally {
      await rm(lockFilename, { force: true })
    }
  })

  it('fails closed on corrupt and future-version files', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-memory-'))
    const store = new MemoryStore({ rootDir: root })
    const filename = store.filenameForPrincipal(principalA)
    await writeFile(filename, '{not-json', 'utf8').catch(async () => {
      await store.save(principalA, { version: 1, items: [] })
      await writeFile(filename, '{not-json', 'utf8')
    })
    await expect(store.load(principalA)).rejects.toMatchObject<Partial<MemoryStoreError>>({ code: 'corrupt' })
    expect(await readFile(filename + '.corrupt', 'utf8')).toBe('{not-json')
    await writeFile(filename, JSON.stringify({ version: 999, items: [] }), 'utf8')
    await expect(store.load(principalA)).rejects.toMatchObject<Partial<MemoryStoreError>>({ code: 'unsupported-version' })
    expect(await readFile(filename, 'utf8')).toBe(JSON.stringify({ version: 999, items: [] }))
    await expect(store.save(principalA, { version: 1, items: [item('replacement', 'must not overwrite future data')] }))
      .rejects.toMatchObject<Partial<MemoryStoreError>>({ code: 'unsupported-version' })
    expect(await readFile(filename, 'utf8')).toBe(JSON.stringify({ version: 999, items: [] }))
  })
})

