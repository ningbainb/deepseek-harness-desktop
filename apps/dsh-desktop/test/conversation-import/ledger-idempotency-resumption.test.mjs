import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readdir, rename, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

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
