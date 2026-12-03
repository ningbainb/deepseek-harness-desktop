import assert from 'node:assert/strict'
import { appendFileSync, createReadStream } from 'node:fs'
import fs from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import test from 'node:test'

import { IMPORT_LIMITS } from '../../src/conversation-import/schema.mjs'
import { searchTranscriptContent } from '../../src/conversation-import/transcript-search.mjs'

async function withFileStats(t, stat, run) {
  const replacement = t.mock.method(fs, 'stat', stat)
  syncBuiltinESMExports()
  try {
    return await run()
  } finally {
    replacement.mock.restore()
    syncBuiltinESMExports()
  }
}

test('transcript search reserves only the bytes remaining and leaves a non-fitting archive unopened', async t => {
  const { MAX_SEARCH_TOTAL_BYTES: total, MAX_SEARCH_FILE_BYTES: perFile } = IMPORT_LIMITS
  const fullFiles = Math.floor((total - 1) / perFile)
  const nearLimitSize = total - fullFiles * perFile - 1
  const sizes = new Map(Array.from({ length: fullFiles }, (_, index) => [`long-${index}.jsonl`, perFile + 10]))
  sizes.set('near-limit.jsonl', nearLimitSize)
  sizes.set('archive.jsonl.zst', 2)
  sizes.set('last.jsonl', 24)
  let mtime = sizes.size
  const requested = new Map()
  const results = await withFileStats(t, async file => ({ size: sizes.get(file), mtimeMs: mtime-- }),
    () => searchTranscriptContent('no match', () => [...sizes.keys()], {
      isCompressed: file => file.endsWith('.zst'),
      openReaders(file, { start = 0, end = sizes.get(file) - 1 }) {
        requested.set(file, (requested.get(file) || 0) + end - start + 1)
        return { reader: Readable.from(['ordinary fixture line\n']) }
      },
    }))
  assert.deepEqual(results, [])
  assert.equal(requested.get('long-0.jsonl'), perFile)
  assert.equal(requested.has('archive.jsonl.zst'), false)
  assert.equal(requested.get('last.jsonl'), 1)
  assert.equal([...requested.values()].reduce((sum, bytes) => sum + bytes, 0), total)
})

test('transcript search bounds metadata concurrency and caps matching paths exactly', async t => {
  const files = Array.from({ length: 128 }, (_, index) => `fixture-${index}.jsonl`)
  let inFlight = 0
  let maxInFlight = 0
  let openReaders = 0
  let maxOpenReaders = 0
  const results = await withFileStats(t, async () => {
    inFlight++
    maxInFlight = Math.max(maxInFlight, inFlight)
    await Promise.resolve()
    inFlight--
    return { size: 32, mtimeMs: 100 }
  }, () => searchTranscriptContent('match', () => files, {
    openReaders() {
      const source = Readable.from(['match\n'])
      openReaders++
      maxOpenReaders = Math.max(maxOpenReaders, openReaders)
      source.once('close', () => openReaders--)
      return { reader: source }
    },
  }))
  assert.equal(maxInFlight, 32)
  assert.equal(maxOpenReaders, 32)
  assert.equal(openReaders, 0)
  assert.equal(results.length, 100)
  assert.equal(new Set(results).size, 100)
})

test('transcript search does not schedule further metadata after cancellation', async t => {
  const files = Array.from({ length: 95 }, (_, index) => `fixture-${index}.jsonl`)
  const controller = new AbortController()
  let started = 0
  let opened = 0
  const results = await withFileStats(t, async () => {
    started++
    await Promise.resolve()
    controller.abort()
    return { size: 32, mtimeMs: 100 }
  }, () => searchTranscriptContent('match', () => files, {
    signal: controller.signal,
    openReaders: () => {
      opened++
      return { reader: Readable.from(['match\n']) }
    },
  }))
  assert.deepEqual(results, [])
  assert.equal(started, 32)
  assert.equal(opened, 0)
})

test('transcript search does not read bytes appended after reserving a file range', async t => {
  const root = await fs.mkdtemp(join(tmpdir(), 'dsh-import-search-growth-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const file = join(root, 'growing.jsonl')
  await fs.writeFile(file, 'initial transcript line\n')
  const results = await searchTranscriptContent('new entry', () => [file], {
    openReaders(path, options) {
      appendFileSync(path, 'new entry after metadata lookup\n')
      return { reader: createReadStream(path, options) }
    },
  })
  assert.deepEqual(results, [])
})
