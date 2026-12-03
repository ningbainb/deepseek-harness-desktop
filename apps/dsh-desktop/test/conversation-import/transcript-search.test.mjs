import assert from 'node:assert/strict'
import { appendFileSync, createReadStream } from 'node:fs'
import fs from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import test from 'node:test'
import { createZstdDecompress, zstdCompressSync } from 'node:zlib'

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

test('decoded search counts UTF-8 bytes and clips the final chunk to the per-archive allowance', async t => {
  const archives = ['after-limit.zst', 'within-limit.zst']
  const results = await withFileStats(t, async () => ({ size: 12, mtimeMs: 0 }),
    () => searchTranscriptContent('hit', () => archives, {
      isCompressed: () => true,
      maxDecodedFileBytes: 6,
      maxDecodedTotalBytes: 100,
      openReaders(file) {
        const chunks = file === archives[0] ? ['研\n', 'hit\n'] : ['hit\n']
        return { reader: Readable.from(chunks.map(chunk => Buffer.from(chunk))) }
      },
    }))
  assert.deepEqual(results, ['within-limit.zst'])
})

test('decoded archive readers share one allowance without using ordinary transcript ranges', async t => {
  const files = ['archive-1.zst', 'archive-2.zst', 'archive-3.zst', 'plain.jsonl']
  const results = await withFileStats(t, async () => ({ size: 12, mtimeMs: 0 }),
    () => searchTranscriptContent('hit', () => files, {
      isCompressed: file => file.endsWith('.zst'),
      maxDecodedFileBytes: 4,
      maxDecodedTotalBytes: 8,
      openReaders: () => ({ reader: Readable.from([Buffer.from('hit\n')]) }),
    }))
  assert.ok(results.includes('plain.jsonl'))
  assert.equal(results.filter(file => file.endsWith('.zst')).length, 2)
})

test('a real archive closes its decoder and input after reaching the decoded cutoff without a hit', async t => {
  const root = await fs.mkdtemp(join(tmpdir(), 'dsh-import-decoded-cutoff-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const file = join(root, 'archive.jsonl.zst')
  const prefix = '普通会话开头\n'
  await fs.writeFile(file, zstdCompressSync(Buffer.from(prefix + 'late match\n')))
  let reader
  let raw
  const results = await searchTranscriptContent('late match', () => [file], {
    isCompressed: () => true,
    maxDecodedFileBytes: Buffer.byteLength(prefix),
    openReaders(path, options) {
      raw = createReadStream(path, options)
      reader = createZstdDecompress()
      raw.once('error', error => reader.destroy(error))
      raw.pipe(reader)
      return { reader, raw }
    },
  })
  assert.deepEqual(results, [])
  assert.equal(reader?.closed, true)
  assert.equal(raw?.closed, true)
})
