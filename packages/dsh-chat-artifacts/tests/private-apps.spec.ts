import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { openSqliteEndpoint } from '../src/host/private-app-endpoint.ts'
import { APP_STORAGE_QUOTA, APP_VALUE_LIMIT, nextDueFlashcard, parsePrivateAppBundle, parsePrivateAppSyncRecords } from '../src/core/private-app.ts'
import { PrivateAppStore } from '../src/host/private-app-store.ts'

it('keeps the current question visible when an earlier card becomes due again', () => {
  const entries = [{ due: 60_000 }, { due: 1000 }, { due: 1000 }]
  expect(nextDueFlashcard(entries, 999)).toBeUndefined()
  expect(nextDueFlashcard(entries, 1000)).toBe(entries[1])
  expect(nextDueFlashcard(entries, 60_000)).toBe(entries[1])
  const newCards = [{ due: 60_000 }, {}, { due: 0 }]
  expect(nextDueFlashcard(newCards, 60_000)).toBe(newCards[1])
})

const cleanups: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const clean of cleanups.splice(0)) await clean()
})

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'dsh-private-app-'))
  const path = join(root, 'apps.v1.sqlite')
  const open = () => new PrivateAppStore(path)
  const store = open()
  cleanups.push(async () => {
    await store.close()
    await rm(root, { recursive: true, force: true })
  })
  return { open, store }
}

describe('private app SQLite storage', () => {
  it('restores the visible order of sidebar pins from a backup', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-private-app-pins-'))
    const source = openSqliteEndpoint({ path: join(root, 'source.sqlite') })
    cleanups.push(async () => { source.close(); await rm(root, { recursive: true, force: true }) })
    const ids = ['1', '2', '3'].map(digit => 'app_' + digit.repeat(32))
    const { store } = await fixture()
    const clock = vi.spyOn(Date, 'now')
    try {
      for (const id of ids) source.dispatch('create', ['owner', id, { kind: 'ledger', title: 'Expenses' }])
      for (const [index, id] of [ids[2], ids[0], ids[1]].entries()) {
        clock.mockReturnValue(1_800_000_000_000 + index)
        source.dispatch('pin', ['owner', id, true])
      }
    } finally { clock.mockRestore() }
    const sourcePins = source.dispatch('list-pinned', ['owner', ids[0]])
    expect(sourcePins).toMatchObject([{ appId: ids[1] }, { appId: ids[0] }, { appId: ids[2] }])
    const backup = parsePrivateAppSyncRecords(source.dispatch('sync-export', ['owner', ids[0]]))
    await expect(store.restoreSync('owner', backup)).resolves.toEqual({ added: 3, skipped: 0 })
    await expect(store.pinned('owner')).resolves.toEqual(sourcePins)
  })

  it('persists a reviewed legacy flashcard and preserves its original due date until review', async () => {
    const { store, open } = await fixture()
    const { card } = await store.create('owner', { kind: 'flashcards', title: 'Review' })
    const due = Date.now() + 86_400_000
    const key = 'private-app-state'
    const initial = { entries: [
      { id: 'later', text: 'Later?', detail: 'Tomorrow', due, repetitions: 3 },
      { id: 'review', text: 'Ready?', detail: 'Yes', due: 0, repetitions: 2 },
    ] }
    const original = await store.storage('owner', card.appId, 'set', { key, value: initial })
    const expected = String(original.revision)
    await expect(store.reviewFlashcard('owner', card.appId, { cardId: 'later', grade: 'again', expected }))
      .rejects.toMatchObject({ code: -32009 })
    const before = Date.now()
    const reviewed = await store.reviewFlashcard('owner', card.appId, { cardId: 'review', grade: 'again', expected })
    expect(reviewed.revision).not.toBe(expected)
    expect(reviewed.value).toMatchObject({ entries: [
      initial.entries[0],
      { id: 'review', text: 'Ready?', detail: 'Yes', repetitions: 3,
        fsrs: { version: 1, state: 1, reps: 3, stability: expect.any(Number), difficulty: expect.any(Number) } },
    ] })
    const payload = reviewed.value as { entries: { due: number; fsrs?: { last_review: number; due: number } }[] }
    expect(payload.entries[1]?.due).toBe(payload.entries[1]!.fsrs!.last_review + 60_000)
    expect(payload.entries[1]?.due).toBeGreaterThanOrEqual(before + 60_000)
    await store.close()
    const restarted = open()
    try {
      await expect(restarted.storage('owner', card.appId, 'get', { key })).resolves.toMatchObject(reviewed)
      await expect(restarted.reviewFlashcard('owner', card.appId, { cardId: 'review', grade: 'easy', expected }))
        .rejects.toMatchObject({ code: -32009 })
    } finally { await restarted.close() }
  })

  it('rejects a competing grade after one review advances the stored revision', async () => {
    const { store } = await fixture()
    const { card } = await store.create('owner', { kind: 'flashcards', title: 'Review' })
    const saved = await store.storage('owner', card.appId, 'set', { key: 'private-app-state', value: { entries: [
      { id: 'one', text: 'One?', detail: 'Yes' }, { id: 'two', text: 'Two?', detail: 'Yes' },
    ] } })
    const expected = String(saved.revision)
    const grade = (cardId: string) => store.reviewFlashcard('owner', card.appId, { cardId, grade: 'easy', expected })
    const results = await Promise.allSettled([grade('one'), grade('two')])
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1)
    expect(results.filter(result => result.status === 'rejected')).toMatchObject([{ reason: { code: -32009 } }])
    await expect(store.reviewFlashcard('other', card.appId, { cardId: 'one', grade: 'easy', expected }))
      .rejects.toMatchObject({ code: -32004 })
  })

  it('isolates two apps and principals and retains data through a revision and restart', async () => {
    const { store, open } = await fixture()
    const { card } = await store.create('owner-1', { kind: 'ledger', title: 'Notes' })
    const { card: other } = await store.create('owner-1', { kind: 'ledger', title: 'Second app' })
    await store.storage('owner-1', card.appId, 'set', { key: 'amount', value: 123 })
    await store.pin('owner-1', card.appId, true)
    await expect(store.storage('owner-2', card.appId, 'get', { key: 'amount' })).rejects.toMatchObject({ code: -32004 })
    await expect(store.storage('owner-1', other.appId, 'get', { key: 'amount' })).resolves.toMatchObject({ found: false })
    await expect(store.pinned('owner-2')).resolves.toEqual([])
    const revised = await store.revise('owner-1', card.appId, { kind: 'ledger', title: 'Revised notes' }, 1)
    expect(revised.card).toMatchObject({ appId: card.appId, title: 'Revised notes', revision: 2 })
    await expect(store.revise('owner-1', card.appId, { kind: 'ledger', title: 'Stale edit' }, 1)).rejects.toMatchObject({ code: -32009 })
    await store.close()
    const restarted = open()
    try {
      await expect(restarted.pinned('owner-1')).resolves.toEqual([revised.card])
      await expect(restarted.storage('owner-1', card.appId, 'get', { key: 'amount' })).resolves.toMatchObject({ found: true, value: 123 })
    } finally { await restarted.close() }
  })

  it('reopens a file import from the sidebar after restart and retains its edits after a failed import', async () => {
    const { store, open } = await fixture()
    const { card: original } = await store.create('owner', { kind: 'checklist', title: 'Packing' })
    const key = 'private-app-state'
    const initial = { entries: [{ id: 'one', text: 'Passport', done: false }] }
    await store.storage('owner', original.appId, 'set', { key, value: initial })
    const bundle = parsePrivateAppBundle(JSON.parse(JSON.stringify(await store.exportApp('owner', original.appId, true))))
    const { card: imported } = await store.importApp('owner', bundle)
    const edited = { entries: [{ ...initial.entries[0], done: true }] }
    await store.storage('owner', imported.appId, 'set', { key, value: edited })
    await expect(store.importApp('owner', { ...bundle, entries: [
      ...bundle.entries, { key: 'oversized', value: 'x'.repeat(APP_VALUE_LIMIT) },
    ] })).rejects.toMatchObject({ code: -32602 })
    await store.close()
    const restarted = open()
    try {
      const apps = await restarted.pinned('owner')
      expect(apps).toEqual([imported])
      await expect(restarted.storage('owner', apps[0]!.appId, 'get', { key })).resolves.toMatchObject({ value: edited })
      await expect(restarted.storage('owner', original.appId, 'get', { key })).resolves.toMatchObject({ value: initial })
      expect(await restarted.exportSync('owner')).toHaveLength(2)
    } finally { await restarted.close() }
  })

  it('handles conflicting updates and gives imported app data a new identity', async () => {
    const { store } = await fixture()
    const { card } = await store.create('owner', { kind: 'checklist', title: 'Plan' })
    const set = (value: string) => store.storage('owner', card.appId, 'set', { key: 'notes', value, expected: null })
    const changes = await Promise.allSettled([set('first'), set('second')])
    expect(changes.filter(change => change.status === 'fulfilled')).toHaveLength(1)
    expect(changes.filter(change => change.status === 'rejected')).toHaveLength(1)
    const stored = await store.storage('owner', card.appId, 'get', { key: 'notes' })
    const template = await store.exportApp('owner', card.appId, false)
    expect(template.entries).toEqual([])
    const exported = await store.exportApp('owner', card.appId, true)
    const imported = await store.importApp('owner', parsePrivateAppBundle(exported))
    expect(imported.card.appId).not.toBe(card.appId)
    await expect(store.storage('owner', imported.card.appId, 'get', { key: 'notes' })).resolves.toEqual(stored)
    await store.storage('owner', imported.card.appId, 'delete', { key: 'notes' })
    await expect(store.storage('owner', card.appId, 'get', { key: 'notes' })).resolves.toEqual(stored)
    expect(() => parsePrivateAppBundle({ ...exported, entries: [...exported.entries, ...exported.entries] })).toThrow()
  })

  it('enforces the 5 MiB quota without a partial write and isolates MCP resource storage', async () => {
    const { store } = await fixture()
    const app = 'mcp_' + '1'.repeat(64)
    const different = 'mcp_' + '2'.repeat(64)
    const max = 'x'.repeat(APP_VALUE_LIMIT - 2)
    const count = Math.floor(APP_STORAGE_QUOTA / (APP_VALUE_LIMIT + 3))
    for (let index = 0; index < count; index += 1) {
      await store.mcpStorage('owner', app, 'set', { key: 'k' + String(index).padStart(2, '0'), value: max })
    }
    await expect(store.mcpStorage('owner', app, 'set', { key: 'overflow', value: max })).rejects.toMatchObject({ code: -32005 })
    await expect(store.mcpStorage('owner', app, 'get', { key: 'overflow' })).resolves.toMatchObject({ found: false })
    await expect(store.mcpStorage('someone-else', app, 'get', { key: 'k00' })).resolves.toMatchObject({ found: false })
    await expect(store.mcpStorage('owner', different, 'get', { key: 'k00' })).resolves.toMatchObject({ found: false })
  })
})

describe('FSRS flashcard scheduling', () => {
  it('continues the learning steps from a serialized card', async () => {
    const { scheduleFlashcard } = await import('../src/host/flashcard-schedule.ts')
    const now = new Date('2026-01-01T00:00:00.000Z')
    const first = scheduleFlashcard({ id: 'card', text: 'Question', detail: 'Answer' }, 'good', now)
    expect(first.due).toBe(Date.parse('2026-01-01T00:10:00.000Z'))
    expect(first.fsrs).toMatchObject({ state: 1, learning_steps: 1, reps: 1 })
    const second = scheduleFlashcard(JSON.parse(JSON.stringify(first)), 'good', new Date('2026-01-01T00:10:00.000Z'))
    expect(second.fsrs).toMatchObject({ state: 2, learning_steps: 0, reps: 2 })
    expect(Number(second.due)).toBeGreaterThan(now.getTime() + 86_400_000)
  })
})
