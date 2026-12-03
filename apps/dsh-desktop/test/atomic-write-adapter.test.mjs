import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { runOrderedFileOperation, runOrderedFileTransaction, writeJsonAtomic } from '../src/atomic-write-adapter.mjs'

test('cancellation after lock acquisition preserves the result of a completed write', { timeout: 5000 }, async t => {
  const folder = await mkdtemp(join(tmpdir(), 'desktop-file-transaction-'))
  t.after(() => rm(folder, { recursive: true, force: true }))
  const path = join(folder, 'state.json')
  const controller = new AbortController()
  const started = Promise.withResolvers()
  const finish = Promise.withResolvers()
  const writing = runOrderedFileTransaction(path, async target => {
    started.resolve()
    await finish.promise
    await writeJsonAtomic(target, { state: 'committed' })
    return 'published'
  }, { signal: controller.signal })
  await started.promise
  controller.abort()
  finish.resolve()
  assert.equal(await writing, 'published')
  assert.deepEqual(JSON.parse(await readFile(path, 'utf8')), { state: 'committed' })
})

test('a cancelled queued transaction keeps its original signal even if the caller reuses options', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'desktop-file-transaction-'))
  t.after(() => rm(folder, { recursive: true, force: true }))
  const path = join(folder, 'state.json')
  const hold = Promise.withResolvers()
  const first = runOrderedFileOperation(path, () => hold.promise)
  const controller = new AbortController()
  const options = { signal: controller.signal }
  const writing = runOrderedFileTransaction(path, async target => {
    await writeJsonAtomic(target, { state: 'cancelled-write' })
  }, options)
  options.signal = new AbortController().signal
  controller.abort()
  try {
    await assert.rejects(writing, { name: 'AbortError' })
  } finally {
    hold.resolve()
    await first
  }
  await runOrderedFileOperation(path, () => assert.rejects(readFile(path), { code: 'ENOENT' }))
})
