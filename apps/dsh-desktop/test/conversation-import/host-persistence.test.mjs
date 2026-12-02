import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'
import { importConversationIntoHost } from '../../../../packages/dsh-desktop-compat/src/conversation-import-route.ts'

const base = createRequire(createRequire(import.meta.url).resolve('@deepseek-ai/dsh-base/package.json'))
const sdk = name => import(pathToFileURL(base.resolve('@deepseek-ai/' + name)))
const { Context } = await sdk('cordis')
const { SessionStore } = await sdk('dsh-session')
const { createUserMessage } = await sdk('dsh-llm')
const jsonl = await sdk('dsh-session-persistence-jsonl')

test('Host import survives a fresh JSONL backend and a retry preserves later messages and the renamed title', async () => {
  const projectCwd = await mkdtemp(join(tmpdir(), 'dsh-import-durable-'))
  const root = join(projectCwd, 'sessions')
  const request = { sessionId: 'test-import', importId: 'fixture', projectCwd, title: 'Original title',
    seed: [{ type: 'user/message', seq: 0, time: 11, surfaceOp: 'append',
      data: createUserMessage({ content: [{ type: 'text', text: 'Original transcript' }], source: { kind: 'user' } }) }] }
  const authority = ctx => ({
    sessions: ctx.sessions, sessionPersistence: ctx.sessionPersistence,
    workspaceRegistry: { create: async () => ({ id: 'workspace', attachSession: async () => {} }) },
    sessionTitle: { get: () => undefined, rename: (session, title) => {
      session.append('session/title', { title, messageSeqs: [], source: { kind: 'user' } })
      return { title }
    } },
  })
  let ctx = new Context()
  try {
    await ctx.plugin(SessionStore)
    await ctx.plugin(jsonl, { root, compression: 'zstd' })
    const initial = await importConversationIntoHost(authority(ctx), request)
    assert.equal(initial.ok, true, JSON.stringify(initial))
    assert.equal(ctx.sessions.get(request.sessionId), undefined)
    await ctx.fiber.dispose()
    ctx = new Context()
    await ctx.plugin(SessionStore)
    await ctx.plugin(jsonl, { root, compression: 'zstd' })
    const writer = await ctx.sessionPersistence.open(request.sessionId, 'write')
    let expected
    try {
      const { events } = await writer.read()
      assert.deepEqual(events.map(event => event.type), ['user/message', 'session/end-seed', 'session/title'])
      assert.deepEqual(events[0].data, request.seed[0].data)
      const next = { ...request.seed[0], seq: events.length, time: 20,
        data: createUserMessage({ content: [{ type: 'text', text: 'After import' }], source: { kind: 'user' } }) }
      const title = { type: 'session/title', seq: events.length + 1, time: 21, data: { ...events[2].data, title: 'Renamed' } }
      await writer.append([next, title])
      await writer.flush()
      expected = (await writer.read()).events
    } finally { await writer.close() }
    const replay = await importConversationIntoHost(authority(ctx), { ...request, seed: [{ ...request.seed[0], time: 12 }] })
    assert.equal(replay.ok, true)
    assert.equal(replay.reused, true)
    assert.equal(replay.title, 'Renamed')
    assert.equal(replay.eventCount, expected.length)
    for (const seed of [[], [{ ...request.seed[0], data: createUserMessage({ content: [{ type: 'text', text: 'Other' }], source: { kind: 'user' } }) }]]) {
      const conflicting = await importConversationIntoHost(authority(ctx), { ...request, seed })
      assert.equal(conflicting.ok, false)
      assert.equal(conflicting.error.code, 'session-conflict')
    }
    const missing = await importConversationIntoHost({ ...authority(ctx), sessionPersistence: undefined }, request, true)
    assert.equal(missing.ok, false)
    const reader = await ctx.sessionPersistence.open(request.sessionId, 'read')
    try { assert.deepEqual((await reader.read()).events, expected) } finally { await reader.close() }
  } finally {
    await ctx.fiber.dispose()
    await rm(projectCwd, { recursive: true, force: true })
  }
})
