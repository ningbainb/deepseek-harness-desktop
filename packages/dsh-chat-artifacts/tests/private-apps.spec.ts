import { mkdtemp, rm } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { artifactTranscript, privateAppEntryKey } from '../src/client/artifact-transcript.ts'
import type { ChatSnapshot } from '../src/client/sdk-adapter.ts'
import { openSqliteEndpoint } from '../src/host/private-app-endpoint.ts'
import { APP_STORAGE_QUOTA, APP_VALUE_LIMIT, nextDueFlashcard, parsePrivateAppBundle, parsePrivateAppSyncRecords, privateAppCardData } from '../src/core/private-app.ts'
import { tableCells, tableFields, tableTotal } from '../src/core/private-table.ts'
import { previewTablePaste } from '../src/core/table-paste.ts'
import { PrivateAppStore } from '../src/host/private-app-store.ts'
import { registerPrivateAppRoutes } from '../src/host/private-app-routes.ts'
import type { WebRoute } from '../src/host/private-app-sdk.ts'
import { readAppState, updateEntry } from '../src/core/private-app-state.ts'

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

function ownerRoute(store: PrivateAppStore, owner: () => string) {
  let route!: WebRoute
  const ctx = {
    webServer: { register(value: WebRoute) { route = value; return () => {} } },
    userScope: {
      desktopScope: () => ({ principalId: owner(), source: 'desktop' }),
      currentScope: () => undefined,
      availabilityState: () => 'ready',
    },
  }
  registerPrivateAppRoutes(ctx as unknown as Parameters<typeof registerPrivateAppRoutes>[0], store)
  return route
}

describe('private app migration and owner access', () => {
  it('retains legacy checkbox state and additional metadata through an edit', () => {
    const initial = {
      workspaceLabel: 'Travel', entries: [
        { id: 'one', text: 'Passport', done: true, note: 'Original copy' },
        { id: 'two', text: 'Tickets', stage: 0, done: true },
      ],
    }
    const state = readAppState('checklist', initial)!
    expect(state.entries.map(item => item.stage)).toEqual([1, 0])
    const edited = updateEntry(state, 'one', 0, 'checklist')
    expect(edited).toEqual({ ...initial, entries: [{ ...initial.entries[0], stage: 0, done: false }, initial.entries[1]] })
    expect(initial.entries[0].done).toBe(true)
  })

  it('does not turn malformed, duplicate or oversized rows into an editable partial state', async () => {
    const entry = { id: 'first', text: 'Keep this' }
    for (const entries of [
      [entry, entry], [entry, null], [entry, { id: 'second', text: 'x'.repeat(251) }],
      Array.from({ length: 129 }, (_, id) => ({ ...entry, id: String(id) })),
    ]) expect(readAppState('checklist', { entries })).toBeUndefined()
    const { store } = await fixture()
    const original = parsePrivateAppBundle({
      format: 'dshapp', version: 1, definition: { kind: 'checklist', title: 'Old list' },
      entries: [{ key: 'private-app-state', value: { entries: [entry, entry] } }],
    })
    const { card } = await store.importApp('owner', original)
    expect(await store.exportApp('owner', card.appId, true)).toEqual(original)
    expect((await store.exportApp('owner', card.appId, false)).entries).toEqual([])
  })

  it('recovers an imported app after unpinning without exposing data or other principals', async () => {
    const { store, open } = await fixture()
    const { card } = await store.importApp('owner', {
      format: 'dshapp', version: 1, definition: { kind: 'checklist', title: 'Imported' },
      entries: [{ key: 'notes', value: 'private' }],
    })
    await store.pin('owner', card.appId, false)
    await store.close()
    const restarted = open()
    try {
      expect(await restarted.pinned('owner')).toEqual([])
      expect(await restarted.unpinned('guest')).toEqual([])
      expect(await restarted.unpinned('owner')).toEqual([card])
      await restarted.pin('owner', card.appId, true)
      expect(await restarted.unpinned('owner')).toEqual([])
      expect(await restarted.pinned('owner')).toEqual([card])
      expect(await restarted.storage('owner', card.appId, 'get', { key: 'notes' })).toMatchObject({ value: 'private' })
    } finally { await restarted.close() }
  })

  it('refuses an owner change during an import and denies remote access to unpinned apps', async () => {
    const { store } = await fixture()
    let owner = 'first'
    const route = ownerRoute(store, () => owner)
    const headers = { 'x-dsh-private-apps': '1', 'content-type': 'application/json' }
    const socket = { remoteAddress: '127.0.0.1' }
    const request = {
      socket, headers, method: 'POST', url: '/api/dsh-private-apps/import',
      async *[Symbol.asyncIterator]() {
        owner = 'second'
        yield Buffer.from(JSON.stringify({ format: 'dshapp', version: 1, definition: { kind: 'checklist', title: 'Private' }, entries: [] }))
      },
    }
    type Request = Parameters<WebRoute['handler']>
    const response = { writeHead: vi.fn(), end: vi.fn() }
    const peer = { principal: { kind: 'owner' } } as Request[2]
    await route.handler(request as unknown as Request[0], response as unknown as Request[1], peer)
    expect(response.writeHead).toHaveBeenCalledWith(403, expect.any(Object))
    expect(await store.pinned('first')).toHaveLength(0)
    expect(await store.pinned('second')).toHaveLength(0)
    response.writeHead.mockClear()
    const remote = { socket: { remoteAddress: '192.0.2.1' }, headers, method: 'GET', url: '/api/dsh-private-apps/unpinned' }
    await route.handler(remote as unknown as Request[0], response as unknown as Request[1], peer)
    expect(response.writeHead).toHaveBeenCalledWith(403, expect.any(Object))
  })
})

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

describe('custom private tables', () => {
  const fields = tableFields([
    { id: 'name', type: 'text', label: 'Item' }, { id: 'cost', type: 'number', label: 'Cost' },
    { id: 'due', type: 'date', label: 'Delivery' }, { id: 'paid', type: 'check', label: 'Paid' },
  ])
  const definition = { kind: 'table', title: 'Orders', fields } as const
  const key = 'row:1800000000000:' + 'a'.repeat(32)
  const value = { name: 'A', cost: '0.10', due: '2028-02-29', paid: false }
  const draft = { key, value }

  it('keeps separate proposed rows in a single turn while deduplicating replayed proposals', () => {
    const card = { ...definition, kindMarker: 'dsh-private-app', appId: 'app_' + '1'.repeat(32), revision: 1 }
    const second = { key: key.slice(0, -1) + 'b', value: { name: 'B' } }
    const results = [{ ...card, draft }, { ...card, draft: second }, { ...card, draft }, card, { ...card, revision: 2 }]
    const turn = { turn: 4, status: 'closed' }
    const snapshot = { nodes: new Map(results.map((meta, seq) => [String(seq), {
      kind: 'tool-call', location: { kind: 'step', turn },
      data: { root: { kind: 'result', name: 'dsh_private_app', seq, callId: String(seq), subCalls: [], meta } },
    }])) } as unknown as ChatSnapshot
    const cards = artifactTranscript(snapshot).privateApps.get(4)!
    expect(cards.map(item => item.draft?.key)).toEqual([key, second.key, undefined])
    expect(cards.map(item => item.revision)).toEqual([1, 1, 2])
    expect(cards.map(privateAppEntryKey)).toEqual([card.appId + '/' + key, card.appId + '/' + second.key, card.appId])
  })

  it('moves preview tables and their exact rows out of the 7.1 pin and backup queries', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-private-app-upgrade-'))
    cleanups.push(() => rm(root, { recursive: true, force: true }))
    const path = join(root, 'apps.v1.sqlite')
    const oldId = 'app_' + 'a'.repeat(32)
    const tableId = 'app_' + 'b'.repeat(32)
    const freshId = 'app_' + 'c'.repeat(32)
    const original = openSqliteEndpoint({ path })
    try {
      original.dispatch('create', ['owner', oldId, { kind: 'ledger', title: 'Legacy' }])
      original.dispatch('pin', ['owner', oldId, true])
      original.dispatch('create', ['guest', tableId, { kind: 'timer', title: 'Other owner' }])
      original.dispatch('storage', ['guest', tableId, 'set', { key, value: 'Unrelated' }])
    } finally { original.close() }
    const mixed = new DatabaseSync(path)
    const json = JSON.stringify(value, null, 2)
    try {
      mixed.prepare('INSERT INTO private_app VALUES (?, ?, ?, 3, 1, 10)').run('owner', tableId, JSON.stringify(definition))
      mixed.prepare('INSERT INTO private_app_value VALUES (?, ?, ?, ?, ?)').run('owner', tableId, key, json, Buffer.byteLength(key + json))
    } finally { mixed.close() }
    const upgraded = openSqliteEndpoint({ path })
    try {
      expect(upgraded.dispatch('list-pinned', ['owner', oldId])).toMatchObject([{ appId: oldId }, { appId: tableId, revision: 3 }])
      expect(upgraded.dispatch('table-rows', ['owner', tableId])).toEqual([
        { key, value, revision: createHash('sha256').update(json).digest('hex') },
      ])
      expect(upgraded.dispatch('storage', ['guest', tableId, 'get', { key }])).toMatchObject({ value: 'Unrelated' })
      upgraded.dispatch('import', ['owner', freshId, { format: 'dshapp', version: 1, definition, entries: [draft] }])
      const backup = parsePrivateAppSyncRecords(upgraded.dispatch('sync-export', ['owner', oldId]))
      expect(backup).toHaveLength(3)
      expect(backup.find(record => record.id === tableId)?.bundle.entries).toEqual([draft])
    } finally { upgraded.close() }
    const rollback = new DatabaseSync(path)
    try {
      expect(rollback.prepare("SELECT app, pinned FROM private_app WHERE principal = 'owner'").all()).toEqual([{ app: oldId, pinned: 1 }])
      expect(rollback.prepare("SELECT key FROM private_app_value WHERE principal = 'owner'").all()).toEqual([])
      rollback.prepare('UPDATE private_app SET pinned = 0 WHERE principal = ? AND app = ?').run('owner', oldId)
    } finally { rollback.close() }
    const reopened = openSqliteEndpoint({ path })
    try {
      expect(reopened.dispatch('list-unpinned', ['owner', oldId])).toMatchObject([{ appId: oldId }])
      expect(reopened.dispatch('list-pinned', ['owner', oldId])).toMatchObject([{ appId: freshId }, { appId: tableId }])
    } finally { reopened.close() }
  })

  it('previews spreadsheet paste in header or positional order and reports each invalid line', () => {
    const matched = previewTablePaste('\uFEFFPaid\tCost\tItem\r\n是\t3.40\t"Pen ""A"""\r\nno\t1\tPaper\r\n', fields, 2)
    expect(matched).toMatchObject({
      total: 2, header: true, errors: [],
      rows: [{ name: 'Pen "A"', cost: '3.40', paid: true }, { name: 'Paper', cost: '1', paid: false }],
    })
    expect(previewTablePaste('Item\t1.20\nPaper\t0.30', fields, 2, false).rows).toEqual([
      { name: 'Item', cost: '1.20' }, { name: 'Paper', cost: '0.30' },
    ])
    expect(previewTablePaste('Item\tItem\nA\tB', fields, 2).issue).toBe('header')
    expect(previewTablePaste('Item\tMissing\nA\tB', fields, 2).issue).toBe('header')
    expect(previewTablePaste('Item\nA\nB', fields, 1).issue).toBe('capacity')
    const invalid = 'Cost\tDelivery\tPaid\n2.50\t2028-02-29\t1\n2.501\t\t0\n\n2\t2029-02-29\t否\n1\t\tmaybe\n1\t2'
    expect(previewTablePaste(invalid, fields, 8)).toMatchObject({ total: 6, errors: [3, 4, 5, 6, 7], rows: [] })
  })

  it('appends and undoes a paste atomically without overwriting rows or discarding a concurrent edit', async () => {
    const { store } = await fixture()
    const { card } = await store.create('owner', definition)
    const other = { key: key.slice(0, -1) + 'b', value: { name: 'B', cost: '1.20' } }
    const entries = [draft, other]
    const append = { operation: 'append', entries } as const
    const batch = store.tableBatch.bind(store, 'owner', card.appId)
    await expect(store.tableBatch('guest', card.appId, 1, append)).rejects.toMatchObject({ code: -32004 })
    await expect(batch(2, append)).rejects.toMatchObject({ code: -32009 })
    await expect(batch(1, { operation: 'append', entries: [draft, { ...other, value: { cost: 'invalid' } }] }))
      .rejects.toMatchObject({ code: -32602 })
    expect(await store.tableRows('owner', card.appId)).toEqual([])
    const revisions = await batch(1, append)
    const undo = { operation: 'undo', entries: entries.map(({ key }, index) => ({ key, revision: revisions[index] })) } as const
    await expect(batch(1, append)).rejects.toMatchObject({ code: -32009 })
    expect(await store.tableRows('owner', card.appId)).toMatchObject(entries)
    await batch(1, undo)
    expect(await store.tableRows('owner', card.appId)).toEqual([])
    await batch(1, append)
    await store.storage('owner', card.appId, 'set', { key: other.key, expected: revisions[1], appRevision: 1, value: { name: 'Updated' } })
    await expect(batch(1, undo)).rejects.toMatchObject({ code: -32009 })
    expect(await store.tableRows('owner', card.appId)).toMatchObject([draft, { key: other.key, value: { name: 'Updated' } }])
    const tooMany = Array.from({ length: 511 }, (_, i) => ({ key: key.slice(0, -4) + i.toString(16).padStart(4, '0'), value }))
    await expect(batch(1, { operation: 'append', entries: tooMany })).rejects.toMatchObject({ code: -32005 })
    expect(await store.tableRows('owner', card.appId)).toHaveLength(2)
  })

  it('keeps Chinese spreadsheet records intact across multiline paste, schema changes and backup import', async () => {
    const columns = tableFields([
      { id: 'serial', label: '订单号', type: 'text' }, { id: 'note', label: '备注', type: 'text' },
      { id: 'cost', label: '金额', type: 'number' }, { id: 'paid', label: '已收款', type: 'check' },
    ])
    const source = '订单号\t备注\t金额\t已收款\r\n00001234567890123456\t"第一行\r\n\t含""引号""的第二行"\t0003.40\t\r\n0002\t\t0.00\t否\r\n'
    const preview = previewTablePaste(source, columns, 2)
    const expected = [
      { serial: '00001234567890123456', note: '第一行\n\t含"引号"的第二行', cost: '0003.40' },
      { serial: '0002', cost: '0.00', paid: false },
    ]
    expect(preview).toMatchObject({ header: true, total: 2, errors: [], rows: expected })
    const { store } = await fixture()
    const { card } = await store.create('owner', { kind: 'table', title: '订单', fields: columns })
    const entries = preview.rows.map((value, index) => ({ key: key.slice(0, -1) + index, value }))
    await store.tableBatch('owner', card.appId, 1, { operation: 'append', entries })
    const next = tableFields([{ id: 'sent', label: '已发货', type: 'check' }, ...columns.toReversed()])
    await store.revise('owner', card.appId, { kind: 'table', title: '订单', fields: next }, 1)
    const bundle = await store.exportApp('owner', card.appId, true)
    const copy = await store.importApp('owner', parsePrivateAppBundle(JSON.parse(JSON.stringify(bundle))))
    expect((await store.tableRows('owner', copy.card.appId)).map(row => row.value)).toEqual(expected)
    expect(tableTotal(Array.from({ length: 512 }, () => ({ key, revision: 'test', value: { cost: '9999999999.99' } })), 'cost'))
      .toBe('5119999999994.88')
  })

  it('rejects malformed spreadsheet cells as a whole batch and reports logical row numbers', () => {
    const source = 'Item\tCost\n"第一行\n第二行"\t1.25\n'
    for (const bad of ['"未关闭\n下一行\t1', '"备注"内容\t1', '编号\t1.005', '编号\t12345678901', '含\u0000控制符\t9']) {
      expect(previewTablePaste(source + bad, fields, 5)).toMatchObject({ errors: [3], rows: [] })
    }
    expect(previewTablePaste('Item\n"\n首行留空\n"\n', fields, 1).rows).toEqual([{ name: '\n首行留空\n' }])
  })

  it('enforces a declarative, bounded schema and never imports executable behavior', () => {
    for (const id of ['__proto__', 'prototype', 'constructor', 'name', 'name.x']) {
      expect(() => tableFields([...fields, { id, type: 'text', label: 'New' }])).toThrow()
    }
    expect(() => tableFields([{ ...fields[0], action: 'run' }])).toThrow()
    expect(() => tableFields(Array.from({ length: 13 }, (_, i) => ({ id: 'f' + i, label: String(i), type: 'text' })))).toThrow()
    for (const cell of [{ cost: 1.234 }, { due: '2027-02-29' }, { name: ['malformed'] }, { paid: 'true' }, { extra: 1 }]) {
      expect(() => tableCells(fields, cell)).toThrow()
      expect(() => parsePrivateAppBundle({ format: 'dshapp', version: 1, definition, entries: [{ key, value: cell }] })).toThrow()
    }
    expect(tableCells(fields, { cost: 0.25, name: '  A ' })).toEqual({ name: 'A', cost: '0.25' })
    expect(tableTotal(['0.1', '0.2', '-0.01'].map(cost => ({ key, revision: 'test', value: { cost } })), 'cost')).toBe('0.29')
  })

  it('keeps proposed rows out of storage until confirmed and shares only the design by default', async () => {
    const { store, open } = await fixture()
    const requested = { ...definition, draft }
    const { card } = await store.create('owner', requested)
    expect(card.draft).toBeUndefined()
    expect(privateAppCardData({ ...card, draft })?.draft).toEqual(draft)
    expect(await store.tableRows('owner', card.appId)).toEqual([])
    await store.storage('owner', card.appId, 'set', { ...draft, expected: null, appRevision: 1 })
    await expect(store.storage('owner', card.appId, 'set', { ...draft, expected: null, appRevision: 1 })).rejects.toMatchObject({ code: -32009 })
    await expect(store.tableRows('guest', card.appId)).rejects.toMatchObject({ code: -32004 })
    const template = await store.exportApp('owner', card.appId, false)
    expect(template).toEqual({ format: 'dshapp', version: 1, definition, entries: [] })
    const { card: blank } = await store.importApp('owner', template)
    const { card: backup } = await store.importApp('owner', await store.exportApp('owner', card.appId, true))
    await store.close()
    const restarted = open()
    try {
      expect(await restarted.tableRows('owner', blank.appId)).toEqual([])
      expect(await restarted.tableRows('owner', backup.appId)).toMatchObject([draft])
      const restored = parsePrivateAppSyncRecords(await restarted.exportSync('owner'))
      expect(await restarted.restoreSync('another', restored)).toEqual({ added: 3, skipped: 0 })
      expect(await restarted.tableRows('another', card.appId)).toMatchObject([draft])
    } finally { await restarted.close() }
  })

  it('allows local column renames and additions without enabling destructive or stale schema writes', async () => {
    const { store } = await fixture()
    const { card } = await store.create('owner', { ...definition, description: 'Keep this note' })
    const saved = await store.storage('owner', card.appId, 'set', { ...draft, expected: null, appRevision: 1 })
    const route = ownerRoute(store, () => 'owner')
    async function post(fields: unknown, revision = 1, peer = 'owner') {
      type Request = Parameters<WebRoute['handler']>
      const req = {
        socket: { remoteAddress: '127.0.0.1' },
        headers: { 'x-dsh-private-apps': '1', 'content-type': 'application/json' },
        method: 'POST', url: '/api/dsh-private-apps/' + card.appId + '/fields',
        async *[Symbol.asyncIterator]() { yield Buffer.from(JSON.stringify({ fields, revision })) },
      }
      const response = { writeHead: vi.fn(), end: vi.fn() }
      await route.handler(req as unknown as Request[0], response as unknown as Request[1], { principal: { kind: peer } } as Request[2])
      return { status: response.writeHead.mock.calls[0][0], ...JSON.parse(response.end.mock.calls[0][0]) }
    }
    const next = [{ ...fields[0], label: 'Product' }, ...fields.slice(1), { id: 'notes', type: 'text', label: 'Notes' }]
    expect((await post(next, 1, 'remote')).status).toBe(403)
    for (const invalid of [fields.slice(1), [{ ...fields[0], id: 'different' }, ...fields.slice(1)],
      [{ ...fields[0], type: 'number' }, ...fields.slice(1)], [...fields, { id: 'duplicate', label: ' cost ', type: 'text' }]]) {
      expect((await post(invalid)).status).toBe(400)
    }
    expect(await post(next)).toMatchObject({ status: 200, result: { card: { ...card, revision: 2, fields: next } } })
    expect((await post(fields)).status).toBe(409)
    expect(await store.tableRows('owner', card.appId)).toEqual([{ ...draft, revision: saved.revision }])
    expect((await store.exportApp('owner', card.appId, false)).definition.fields).toEqual(next)
  })

  it('preserves row IDs and values when evolving columns, and rejects stale or invalid mutations', async () => {
    const { store } = await fixture()
    const { card } = await store.create('owner', definition)
    const save = (data: object) => store.storage('owner', card.appId, 'set', { ...draft, ...data })
    const remove = (expected: unknown) => store.storage('owner', card.appId, 'delete', { key, appRevision: 2, expected })
    const first = await save({ expected: null, appRevision: 1 })
    const revise = (next: typeof fields) => store.revise('owner', card.appId, { ...definition, fields: next }, 1)
    await expect(revise(fields.slice(1))).rejects.toMatchObject({ code: -32009 })
    await expect(revise([{ ...fields[0], type: 'date' }, ...fields.slice(1)])).rejects.toMatchObject({ code: -32009 })
    await revise([...fields.slice(1), { ...fields[0], label: 'Product' }, { id: 'note', type: 'text', label: 'Note' }])
    expect(await store.tableRows('owner', card.appId)).toEqual([{ ...draft, revision: first.revision }])
    await expect(save({ expected: first.revision, appRevision: 1 })).rejects.toMatchObject({ code: -32009 })
    await expect(save({ appRevision: 2 })).rejects.toMatchObject({ code: -32009 })
    await expect(save({ appRevision: 2, expected: first.revision, value: { note: 1 } })).rejects.toMatchObject({ code: -32602 })
    const second = await save({ expected: first.revision, appRevision: 2, value: { ...value, note: 'updated' } })
    await expect(remove(first.revision)).rejects.toMatchObject({ code: -32009 })
    await expect(remove(second.revision)).resolves.toEqual({ deleted: true })
    await save({ appRevision: 2, expected: null })
    expect(await store.tableRows('owner', card.appId)).toMatchObject([draft])
  })

  it('converts legacy work-pack items without mixing currency values or accepting partial imports', () => {
    const app = { packId: 'expense-reconciliation', kind: 'ledger', title: 'Check', items: [
      { id: 'a', amount: 12, currency: 'CNY', label: 'A' }, { id: 'b', amount: 5.06, currency: 'USD', label: 'B' },
    ] }
    const parse = (items: unknown) => parsePrivateAppBundle({ format: 'dshapp', version: 1, app: { ...app, items } })
    expect(parse(app.items).entries[0].value).toMatchObject({ entries: [{ currency: 'CNY', cents: 1200 }, { currency: 'USD', cents: 506 }] })
    expect(() => parse([...app.items, app.items[0]])).toThrow()
    expect(() => parse([...app.items, { id: 'bad' }])).toThrow()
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
