import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setImmediate as immediate } from 'node:timers/promises'
import test from 'node:test'

import { runOrderedFileOperation } from '../../src/atomic-write-adapter.mjs'
import { ImportLedgerStore } from '../../src/conversation-import/ledger.mjs'
import { LEDGER_STATUS } from '../../src/conversation-import/schema.mjs'

test('failed ledger replacement never makes an import appear successfully committed', async () => {
  const home = await mkdtemp(join(tmpdir(), 'ledger-retry-'))
  try {
    const ledgerPath = join(home, 'ledger.json')
    const ledger = new ImportLedgerStore({ dshHome: home, ledgerPath })
    const key = ['codex', 'source', 'fingerprint']
    const record = { sourceKind: key[0], sourceSessionId: key[1], sourceFingerprint: key[2], sessionId: 'target', importId: 'imp' }
    await ledger.beginImport(record)
    const backup = join(home, 'previous')
    await rename(ledgerPath, backup)
    await mkdir(ledgerPath)
    await assert.rejects(ledger.commitImport(record))
    await rm(ledgerPath, { recursive: true })
    await rename(backup, ledgerPath)
    assert.equal(await ledger.findReusableImport(...key), null)
    assert.deepEqual(await readdir(home), ['ledger.json'])
    assert.equal((await ledger.beginImport({ ...record, sessionId: 'another-target' })).sessionId, 'target')
    await ledger.commitImport(record)
    assert.equal((await new ImportLedgerStore({ dshHome: home, ledgerPath }).findReusableImport(...key)).sessionId, 'target')
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

test('simultaneous confirmations share one durable target even when the ledger has not been loaded', async () => {
  const home = await mkdtemp(join(tmpdir(), 'ledger-race-'))
  try {
    const ledger = new ImportLedgerStore({ dshHome: home })
    const record = { sourceKind: 'codex', sourceSessionId: 'source', sourceFingerprint: 'fp' }
    const [first, second] = await Promise.all(['one', 'two'].map(id =>
      ledger.beginImport({ ...record, importId: id, sessionId: 'target-' + id })))
    assert.equal(first.sessionId, second.sessionId)
    assert.equal(first.importId, second.importId)
    const durable = await new ImportLedgerStore({ dshHome: home }).getRecord('codex', 'source', 'fp')
    assert.equal(durable.sessionId, first.sessionId)
    await ledger.commitImport({ ...record, sessionId: first.sessionId, importId: first.importId })
    // A concurrent request can lose its reply after the first has committed.
    await ledger.failImport({ ...record, error: 'Second request timed out' })
    assert.equal((await new ImportLedgerStore({ dshHome: home }).findReusableImport('codex', 'source', 'fp'))?.sessionId, first.sessionId)
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

test('ImportLedgerStore V2 supports compound keys, status tracking, and resumption', async () => {
  const tempDir = await mkdtemp(join(tmpdir(), 'ledger-test-'))
  try {
    const ledgerPath = join(tempDir, 'state', 'external-conversation-imports-v2.json')
    const ledger = new ImportLedgerStore({ ledgerPath })

    // 1. Begin import
    const beginRec = await ledger.beginImport({
      importId: 'imp-001',
      sourceKind: 'codex',
      sourceSessionId: 'sess-001',
      sourceFingerprint: 'fp-hash-1',
      workspaceId: 'ws-1',
      sessionId: 'sess-target-1',
      eventCount: 10,
    })

    assert.equal(beginRec.status, LEDGER_STATUS.IN_PROGRESS)
    assert.equal(beginRec.importId, 'imp-001')

    // 2. Fail import
    const failedRec = await ledger.failImport({
      sourceKind: 'codex',
      sourceSessionId: 'sess-001',
      sourceFingerprint: 'fp-hash-1',
      error: 'Network timeout during event replay',
      lastSequence: 5,
    })
    assert.equal(failedRec.status, LEDGER_STATUS.FAILED)
    assert.equal(failedRec.lastImportedSequence, 5)

    // 3. Re-import and commit
    const committedRec = await ledger.commitImport({
      importId: 'imp-001-retry',
      sourceKind: 'codex',
      sourceSessionId: 'sess-001',
      sourceFingerprint: 'fp-hash-1',
      workspaceId: 'ws-1',
      sessionId: 'sess-target-1',
      eventCount: 10,
      transcriptHash: 'hash-abc-123',
    })
    assert.equal(committedRec.status, LEDGER_STATUS.SUCCEEDED)

    // 4. Find reusable import
    const reusable = await ledger.findReusableImport('codex', 'sess-001', 'fp-hash-1')
    assert.ok(reusable)
    assert.equal(reusable.sessionId, 'sess-target-1')

    // 5. Detect source update when fingerprint changes
    const statusUpdated = await ledger.checkSessionStatus('codex', 'sess-001', 'fp-hash-2-new')
    assert.equal(statusUpdated.status, LEDGER_STATUS.SOURCE_UPDATED)
  } finally {
    await rm(tempDir, { recursive: true, force: true })
  }
})

test('a second import store merges durable records even after both stores have read an empty ledger', async t => {
  const home = await mkdtemp(join(tmpdir(), 'ledger-distinct-writers-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const first = new ImportLedgerStore({ dshHome: home })
  const second = new ImportLedgerStore({ dshHome: home })
  await Promise.all([first.load(), second.load()])
  const source = { sourceKind: 'codex', sourceFingerprint: 'fingerprint' }
  await first.recordImport({ ...source, sourceSessionId: 'one', targetSessionId: 'target-one' })
  await second.recordImport({ ...source, sourceSessionId: 'two', targetSessionId: 'target-two' })

  assert.equal((await first.findReusableImport('codex', 'two', 'fingerprint'))?.sessionId, 'target-two')
  assert.equal((await second.findReusableImport('codex', 'one', 'fingerprint'))?.sessionId, 'target-one')
  const reloaded = await new ImportLedgerStore({ dshHome: home }).load()
  assert.deepEqual(Object.values(reloaded.records).map(record => record.sessionId).sort(), ['target-one', 'target-two'])
})

test('independent stores assign the same target when they begin the same import concurrently', async t => {
  const home = await mkdtemp(join(tmpdir(), 'ledger-shared-target-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const stores = [new ImportLedgerStore({ dshHome: home }), new ImportLedgerStore({ dshHome: home })]
  const source = { sourceKind: 'codex', sourceSessionId: 'same-source', sourceFingerprint: 'fingerprint' }
  await Promise.all(stores.map(store => store.load()))
  const [first, second] = await Promise.all(stores.map((store, index) =>
    store.beginImport({ ...source, sessionId: 'target-' + index, importId: 'attempt-' + index })))
  assert.equal(first.sessionId, second.sessionId)
  assert.equal(first.importId, second.importId)

  await stores[0].commitImport({ ...source, sessionId: first.sessionId, importId: first.importId })
  await stores[1].failImport({ ...source, error: 'fixture request lost its reply' })
  assert.equal((await stores[1].findReusableImport('codex', 'same-source', 'fingerprint'))?.sessionId, first.sessionId)
})

test('a previously loaded store preserves current malformed bytes and can retry after repair', async t => {
  const home = await mkdtemp(join(tmpdir(), 'ledger-warm-malformed-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const ledgerPath = join(home, 'ledger.json')
  const ledger = new ImportLedgerStore({ dshHome: home, ledgerPath })
  const first = { sourceKind: 'codex', sourceSessionId: 'first', targetSessionId: 'first-target' }
  const second = { sourceKind: 'codex', sourceSessionId: 'second', targetSessionId: 'second-target' }
  await ledger.recordImport(first)
  const previous = await readFile(ledgerPath)
  const invalid = '{"version":2,"records":'
  await writeFile(ledgerPath, invalid)

  await assert.rejects(ledger.recordImport(second), SyntaxError)
  assert.equal(await readFile(ledgerPath, 'utf8'), invalid)
  assert.deepEqual(await readdir(home), ['ledger.json'])

  await writeFile(ledgerPath, previous)
  await ledger.recordImport(second)
  assert.equal(Object.keys((await ledger.load()).records).length, 2)
})

test('an import waits for the Desktop writer queue and cancellation leaves the next write usable', async t => {
  const home = await mkdtemp(join(tmpdir(), 'ledger-ordered-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const ledger = new ImportLedgerStore({ dshHome: home })
  const other = new ImportLedgerStore({ dshHome: home })
  const pending = Promise.withResolvers()
  const precedingWrite = runOrderedFileOperation(ledger.ledgerPath, () => pending.promise)
  const controller = new AbortController()
  const abortCheck = t.mock.method(controller.signal, 'throwIfAborted')
  const record = { sourceKind: 'codex', sourceSessionId: 'source', sourceFingerprint: 'fp' }
  const aborted = ledger.beginImport({ ...record, sessionId: 'cancelled-target', importId: 'cancelled' }, { signal: controller.signal })
  let callerReleased = false
  const observedAbort = assert.rejects(aborted, { name: 'AbortError' }).then(() => { callerReleased = true })
  let followingWriteStarted = false
  const followingWrite = runOrderedFileOperation(ledger.ledgerPath, () => { followingWriteStarted = true })
  try {
    await immediate()
    assert.equal(abortCheck.mock.callCount(), 0, 'the queued import must not begin checking or opening its file')
    controller.abort()
    await immediate()
    assert.equal(callerReleased, true, 'cancellation releases the caller while the preceding writer is still pending')
    assert.equal(followingWriteStarted, false, 'cancellation does not let another write overtake the preceding writer')
  } finally {
    controller.abort()
    pending.resolve()
    await precedingWrite
    await observedAbort
    await followingWrite
  }
  const committed = await other.beginImport({ ...record, sessionId: 'next-target', importId: 'next' })
  assert.equal(committed.sessionId, 'next-target')
  assert.equal((await ledger.getRecord('codex', 'source', 'fp')).sessionId, 'next-target')
})
