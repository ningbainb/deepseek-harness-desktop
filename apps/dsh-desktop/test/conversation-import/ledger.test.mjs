import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { ImportLedgerStore } from '../../src/conversation-import/ledger.mjs'
import { LEDGER_STATUS } from '../../src/conversation-import/schema.mjs'

test('an unreadable current ledger cannot be replaced with a stale legacy ledger or empty history', async () => {
  const home = await mkdtemp(join(tmpdir(), 'import-ledger-recovery-'))
  try {
    const state = join(home, 'state')
    await mkdir(state)
    const current = join(state, 'external-conversation-imports-v2.json')
    const legacy = join(state, 'external-conversation-imports-v1.json')
    await writeFile(legacy, JSON.stringify({ records: { 'codex:old': { targetSessionId: 'older-target' } } }))
    const record = { sourceKind: 'codex', sourceSessionId: 'new', targetSessionId: 'new-target' }
    for (const damaged of ['{"version":2,"records":', '{"version":2,"records":[]}']) {
      await writeFile(current, damaged)
      const store = new ImportLedgerStore({ dshHome: home })
      await assert.rejects(store.recordImport(record))
      assert.equal(await readFile(current, 'utf8'), damaged)
    }
    await rm(current)
    const store = new ImportLedgerStore({ dshHome: home })
    assert.equal((await store.checkSessionStatus('codex', 'old', '')).targetSessionId, 'older-target')
    await store.recordImport(record)
    assert.equal((await new ImportLedgerStore({ dshHome: home }).checkSessionStatus('codex', 'old', '')).targetSessionId, 'older-target')
    await rm(current)
    await writeFile(legacy, '{"records":')
    await assert.rejects(new ImportLedgerStore({ dshHome: home }).recordImport(record))
    await assert.rejects(readFile(current), { code: 'ENOENT' })
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

test('legacy ledger reads preserve record identity and known dates before the first write', async t => {
  const home = await mkdtemp(join(tmpdir(), 'import-ledger-legacy-dates-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const state = join(home, 'state')
  await mkdir(state)
  await writeFile(join(state, 'external-conversation-imports-v1.json'), JSON.stringify({
    records: {
      'codex:old': { targetSessionId: 'old-target' },
      'codex:dated': { targetSessionId: 'dated-target', importedAt: 1000 },
    },
  }))
  t.mock.timers.enable({ apis: ['Date'], now: 5000 })
  const ledger = new ImportLedgerStore({ dshHome: home })
  const first = await ledger.load()
  t.mock.timers.tick(10)
  assert.deepEqual(await ledger.load(), first)
  assert.equal((await ledger.checkSessionStatus('codex', 'dated', '')).importedAt, 1000)
})

test('after restart an updated source points to its latest successful import, never a failed target', async t => {
  const home = await mkdtemp(join(tmpdir(), 'ledger-history-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const store = new ImportLedgerStore({ dshHome: home })
  const source = { sourceKind: 'codex', sourceSessionId: 'live' }
  const fail = async sourceFingerprint => {
    await store.beginImport({ ...source, sourceFingerprint, sessionId: 'missing', importId: sourceFingerprint })
    await store.failImport({ ...source, sourceFingerprint, error: 'offline' })
  }
  await fail('first')
  assert.equal((await store.checkSessionStatus('codex', 'live', 'second')).status, 'not-imported')
  await store.recordImport({ ...source, sourceFingerprint: 'second', targetSessionId: 'older' })
  await store.recordImport({ ...source, sourceFingerprint: 'third', targetSessionId: 'latest' })
  await fail('fourth')
  const restarted = new ImportLedgerStore({ dshHome: home })
  const check = fp => restarted.checkSessionStatus('codex', 'live', fp)
  assert.equal((await check('second')).targetSessionId, 'older')
  assert.equal((await check('fourth')).status, LEDGER_STATUS.FAILED)
  assert.equal((await check('fifth')).targetSessionId, 'latest')
  assert.equal((await check('fifth')).status, LEDGER_STATUS.SOURCE_UPDATED)
})

test('ImportLedgerStore records import and detects fingerprint updates', async () => {
  const tempDir = await mkdtemp(join(tmpdir(), 'ledger-test-'))
  try {
    const ledgerPath = join(tempDir, 'state', 'external-conversation-imports-v1.json')
    const store = new ImportLedgerStore({ ledgerPath })

    // 1. Initial check on non-imported session
    const status1 = await store.checkSessionStatus('claude-code', 'sess-1', 'fp-111')
    assert.equal(status1.status, 'not-imported')

    // 2. Record import
    await store.recordImport({
      sourceKind: 'claude-code',
      sourceSessionId: 'sess-1',
      sourceFingerprint: 'fp-111',
      targetSessionId: 'dsh-session-999',
      projectPath: 'C:\\Projects\\app',
    })

    // 3. Check again with same fingerprint -> imported
    const status2 = await store.checkSessionStatus('claude-code', 'sess-1', 'fp-111')
    assert.equal(status2.status, LEDGER_STATUS.IMPORTED)
    assert.equal(status2.targetSessionId, 'dsh-session-999')

    // 4. Check again with changed fingerprint -> source-updated
    const status3 = await store.checkSessionStatus('claude-code', 'sess-1', 'fp-222-changed')
    assert.equal(status3.status, LEDGER_STATUS.SOURCE_UPDATED)
  } finally {
    await rm(tempDir, { recursive: true, force: true })
  }
})
