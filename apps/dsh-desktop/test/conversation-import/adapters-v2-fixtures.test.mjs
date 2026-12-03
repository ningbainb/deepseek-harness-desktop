import assert from 'node:assert/strict'
import { once } from 'node:events'
import fs from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { setImmediate } from 'node:timers/promises'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import zlib, { zstdCompressSync } from 'node:zlib'

import { CodexAdapter } from '../../src/conversation-import/adapters/codex.mjs'
import { ClaudeCodeAdapter } from '../../src/conversation-import/adapters/claude-code.mjs'
import { validateExternalConversationV2 } from '../../src/conversation-import/schema.mjs'

test('CodexAdapter and ClaudeCodeAdapter correctly parse sanitized V2 fixtures', async () => {
  const codexFixture = fileURLToPath(new URL('../fixtures/codex/sanitized-rollout.jsonl', import.meta.url))
  const claudeFixture = fileURLToPath(new URL('../fixtures/claude-code/sanitized-session.jsonl', import.meta.url))

  const codex = new CodexAdapter()
  const codexConv = await codex.readConversation(codexFixture)

  assert.equal(validateExternalConversationV2(codexConv), true)
  assert.equal(codexConv.source.kind, 'codex')
  assert.equal(codexConv.events.length, 5)
  assert.equal(codexConv.conversation.toolCallCount, 1)
  assert.equal(codexConv.stats.malformedEvents, 1)
  assert.equal(codexConv.stats.skippedEvents, 1)

  const claude = new ClaudeCodeAdapter()
  const claudeConv = await claude.readConversation(claudeFixture)

  assert.equal(validateExternalConversationV2(claudeConv), true)
  assert.equal(claudeConv.source.kind, 'claude-code')
  assert.equal(claudeConv.events.length, 5)
  assert.equal(claudeConv.conversation.toolCallCount, 1)
  assert.equal(claudeConv.stats.skippedEvents, 1)
})

test('both adapters stop reading and hashing when cancelled after the first file chunk', async t => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-import-stream-cancel-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const codex = new CodexAdapter({ rootDir: root })
  const claude = new ClaudeCodeAdapter({ rootDir: root })
  const codexLine = JSON.stringify({ type: 'event_msg', payload: { type: 'user_message', message: 'Synthetic message' } }) + '\n'
  const claudeLine = JSON.stringify({ role: 'user', content: 'Synthetic message' }) + '\n'
  const fixtures = [
    [claude, join(root, 'claude.jsonl'), claudeLine],
    [codex, join(root, 'codex.jsonl'), codexLine],
    [codex, join(root, 'codex.jsonl.zst'), zstdCompressSync(Buffer.from(codexLine))],
  ]

  const createReadStream = fs.createReadStream
  for (const [adapter, file, bytes] of fixtures) {
    await writeFile(file, bytes)
    for (const operation of ['readConversation', 'fingerprint']) {
      const controller = new AbortController()
      const replacement = t.mock.method(fs, 'createReadStream', (path, options) => {
        const stream = createReadStream(path, options)
        if (path === file) stream.once('data', () => controller.abort())
        return stream
      })
      syncBuiltinESMExports()
      try {
        await assert.rejects(adapter[operation](file, { signal: controller.signal }),
          error => controller.signal.aborted && (error === controller.signal.reason || error?.cause === controller.signal.reason))
      } finally {
        replacement.mock.restore()
        syncBuiltinESMExports()
      }
    }
  }
})

test('Codex cancellation stops a decoder after the compressed file has closed', { timeout: 3000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-import-decoder-cancel-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const file = join(root, 'codex.jsonl.zst')
  const line = JSON.stringify({ type: 'event_msg', payload: { type: 'user_message', message: 'Synthetic message' } })
  await writeFile(file, zstdCompressSync(Buffer.from(line + '\n')))

  const rawClosed = Promise.withResolvers()
  const finishDecoder = Promise.withResolvers()
  const decoder = zlib.createZstdDecompress()
  const end = decoder.end.bind(decoder)
  t.mock.method(decoder, 'end', (...args) => {
    void finishDecoder.promise.then(() => {
      if (!decoder.destroyed) end(...args)
    })
    return decoder
  })
  const open = fs.createReadStream
  const fileStream = t.mock.method(fs, 'createReadStream', (path, options) => {
    const stream = open(path, options)
    if (path === file) stream.once('close', rawClosed.resolve)
    return stream
  })
  const decoderFactory = t.mock.method(zlib, 'createZstdDecompress', () => decoder)
  syncBuiltinESMExports()
  const controller = new AbortController()
  const reading = new CodexAdapter({ rootDir: root }).readConversation(file, { signal: controller.signal })
  try {
    await Promise.race([rawClosed.promise, reading.then(() => assert.fail('decoder finished before being released'))])
    assert.equal(decoder.destroyed, false)
    controller.abort()
    assert.equal(decoder.destroyed, true)
  } finally {
    finishDecoder.resolve()
    fileStream.mock.restore()
    decoderFactory.mock.restore()
    syncBuiltinESMExports()
    await assert.rejects(reading, error => error === controller.signal.reason || error?.cause === controller.signal.reason)
  }
})

test('Codex search waits for the compressed file handle to close after a match', { timeout: 3000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-import-archive-close-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const archives = join(root, 'archived_sessions')
  await mkdir(archives)
  const file = join(archives, 'archive.jsonl.zst')
  const archive = zstdCompressSync(Buffer.from('fixture match\n'))
  await writeFile(file, archive)

  const allowFileClose = Promise.withResolvers()
  const decoderClosed = Promise.withResolvers()
  const open = fs.createReadStream
  const fileStream = t.mock.method(fs, 'createReadStream', (path, options) => {
    if (path !== file) return open(path, options)
    return new Readable({
      read() {
        this.push(archive)
        this.push(null)
      },
      destroy(error, done) {
        void allowFileClose.promise.then(() => done(error))
      },
    })
  })
  const decode = zlib.createZstdDecompress
  const decoderFactory = t.mock.method(zlib, 'createZstdDecompress', () => {
    const decoder = decode()
    decoder.once('close', decoderClosed.resolve)
    return decoder
  })
  syncBuiltinESMExports()
  let settled = false
  const query = new CodexAdapter({ rootDir: root }).searchContent('fixture match').then(result => {
    settled = true
    return result
  })
  try {
    await Promise.race([decoderClosed.promise, query.then(() => assert.fail('search finished before opening an archive'))])
    await setImmediate()
    assert.equal(settled, false)
  } finally {
    allowFileClose.resolve()
    fileStream.mock.restore()
    decoderFactory.mock.restore()
    syncBuiltinESMExports()
    assert.deepEqual(await query, [file])
  }
})

for (const source of ['claude-code', 'codex']) {
  test(`${source} closes the transcript reader when a search matches the first line`, async t => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-import-search-close-'))
    t.after(() => rm(root, { recursive: true, force: true }))
    const directory = join(root, source === 'codex' ? 'sessions' : 'projects')
    await mkdir(directory)
    const file = join(directory, 'long-session.jsonl')
    const first = JSON.stringify({ content: 'early fixture match' }) + '\n'
    const remaining = JSON.stringify({ content: 'Later ordinary log output' }) + '\n'
    await writeFile(file, first + remaining.repeat(60_000))
    const adapter = source === 'codex' ? new CodexAdapter({ rootDir: root }) : new ClaudeCodeAdapter({ rootDir: root })

    const open = fs.createReadStream
    let stream
    const replacement = t.mock.method(fs, 'createReadStream', (path, options) => {
      const result = open(path, options)
      if (path === file) stream = result
      return result
    })
    syncBuiltinESMExports()
    try {
      assert.deepEqual(await adapter.searchContent('EARLY FIXTURE MATCH'), [file])
      assert.equal(stream?.destroyed, true)
    } finally {
      replacement.mock.restore()
      syncBuiltinESMExports()
      if (stream && !stream.closed) {
        const closed = once(stream, 'close')
        stream.destroy()
        await closed
      }
    }
  })
}
