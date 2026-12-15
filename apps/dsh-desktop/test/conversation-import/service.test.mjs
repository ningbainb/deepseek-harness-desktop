import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fsPromises, { mkdir, mkdtemp, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { createRequire, syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'
import { constants as zlibConstants, zstdCompressSync } from 'node:zlib'
import { PersistedSessionDataService, Session, SessionId } from '../fixtures/session-sdk-adapter.mjs'

import { ConversationImportService } from '../../src/conversation-import/service.mjs'
import { IMPORT_LIMITS } from '../../src/conversation-import/schema.mjs'

test('content search can isolate an exact source session while preserving legacy paths', async t => {
  const home = await mkdtemp(join(tmpdir(), 'dsh-import-search-scope-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const projectRef = join(home, 'project')
  const sessionRef = join(projectRef, 'shared.jsonl')
  const claudeRootDir = join(home, 'claude')
  const codexRootDir = join(home, 'codex')
  const service = new ConversationImportService({ dshHome: home, claudeRootDir, codexRootDir })
  for (const [id, root] of [['claude-code', claudeRootDir], ['codex', codexRootDir]]) {
    service.discovery.registerAdapter({
      id,
      resolveRootDir: () => root,
      probe: async ({ rootDir }) => ({ available: true, rootDir }),
      discoverProjects: async () => [{ projectRef, originalCwd: projectRef }],
      discoverSessions: async () => [{ sessionRef }],
      searchContent: async () => id === 'codex' ? [sessionRef, sessionRef] : [],
    })
  }
  const scan = await service.discoverAll()
  const codexKey = scan.projects.find(project => project.sourceKind === 'codex').sessions[0].sessionKey
  const claudeKey = scan.projects.find(project => project.sourceKind === 'claude-code').sessions[0].sessionKey
  assert.deepEqual(await service.searchContent('fixture'), [sessionRef])
  const matches = await service.searchContent('fixture', { scoped: true })
  assert.deepEqual(matches, [codexKey])
  assert.notEqual(codexKey, claudeKey)

  service.setSourceRoot('codex', join(home, 'other-codex'))
  const rescanned = await service.discoverAll()
  const updatedKey = rescanned.projects.find(project => project.sourceKind === 'codex').sessions[0].sessionKey
  assert.notEqual(updatedKey, codexKey)
  assert.deepEqual(await service.searchContent('fixture', { scoped: true }), [updatedKey])

  const adapter = service.discovery.getAdapter('codex')
  let effectiveRoot = join(home, 'resolved-codex')
  t.mock.method(adapter, 'probe', async () => ({ available: true, rootDir: effectiveRoot }))
  t.mock.method(adapter, 'searchContent', async (_query, { rootDir }) => rootDir === effectiveRoot ? [sessionRef] : [])
  const fromProbe = async () => (await service.discoverAll()).projects
    .find(project => project.sourceKind === 'codex').sessions[0].sessionKey
  const effectiveKey = await fromProbe()
  assert.deepEqual(await service.searchContent('fixture', { scoped: true }), [effectiveKey])
  effectiveRoot = join(home, 'another-resolved-codex')
  const changedEffectiveKey = await fromProbe()
  assert.notEqual(changedEffectiveKey, effectiveKey)
  assert.deepEqual(await service.searchContent('fixture', { scoped: true }), [changedEffectiveKey])
})

test('a superseded import search drops late matches from an adapter', async () => {
  const service = new ConversationImportService()
  const entered = Promise.withResolvers()
  const ready = Promise.withResolvers()
  service.discovery.adapters.clear()
  service.discovery.registerAdapter({
    id: 'codex',
    searchContent(query) {
      if (query === 'new query') return Promise.resolve(['new.jsonl'])
      entered.resolve()
      return ready.promise
    },
  })
  const old = service.searchContent('old query')
  await entered.promise
  try {
    assert.deepEqual(await service.searchContent('new query'), ['new.jsonl'])
  } finally {
    ready.resolve(['old.jsonl'])
  }
  assert.deepEqual(await old, [])
})

for (const sourceKind of ['claude-code', 'codex']) {
  test(`${sourceKind} rejects same-size transcript rewrites with preserved timestamps`, async t => {
    const home = await mkdtemp(join(tmpdir(), 'dsh-import-rewrite-'))
    t.after(() => rm(home, { recursive: true, force: true }))
    const project = join(home, sourceKind === 'codex' ? 'sessions' : 'projects/example')
    await mkdir(project, { recursive: true })
    const sessionRef = join(project, 'live.jsonl')
    const service = new ConversationImportService({ dshHome: home, claudeRootDir: home, codexRootDir: home, currentWorkspaceDir: project })
    const rewrite = async text => {
      const event = sourceKind === 'codex'
        ? { type: 'event_msg', payload: { type: 'user_message', message: text } }
        : { cwd: project, role: 'user', content: text }
      await writeFile(sessionRef, JSON.stringify(event))
      await utimes(sessionRef, 1700000000, 1700000000)
    }
    await rewrite('first')
    const plan = await service.createPreviewPlan({ sourceKind, sessionRef, manualProjectCwd: project })
    const { fingerprint } = service.activePlans.get(plan.planId)
    await utimes(sessionRef, 1700000010, 1700000010)
    assert.equal(await service.discovery.getAdapter(sourceKind).fingerprint(sessionRef), fingerprint)
    await rewrite('other')
    await assert.rejects(service.confirmAndImport(plan.planId), /重新扫描/u)
    assert.deepEqual((await service.ledger.load()).records, {})
    await service.ledger.recordImport({
      sourceKind, sourceSessionId: 'live', sourceFingerprint: 'a'.repeat(64),
      targetSessionId: 'legacy-session', projectPath: project,
    })
    const legacy = await service.ledger.checkSessionStatus(sourceKind, 'live', fingerprint)
    assert.equal(legacy.status, 'source-updated')
    assert.equal(legacy.targetSessionId, 'legacy-session')
  })
}

test('batch preview and discovery detect edited content behind an unchanged file timestamp', async t => {
  const home = await mkdtemp(join(tmpdir(), 'dsh-import-batch-edit-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const project = join(home, 'projects', 'example')
  await mkdir(project, { recursive: true })
  const sessionRef = join(project, 'live.jsonl')
  const sourceKind = 'claude-code'
  const service = new ConversationImportService({ dshHome: home, claudeRootDir: home, codexRootDir: home, currentWorkspaceDir: project })
  const rewrite = async content => {
    await writeFile(sessionRef, JSON.stringify({ cwd: project, role: 'user', content }))
    await utimes(sessionRef, 1700000000, 1700000000)
  }
  await rewrite('first')
  const plan = await service.createBatchPreviewPlan({ sourceKind, sessionRefs: [sessionRef] })
  const sourceFingerprint = await service.discovery.getAdapter(sourceKind).fingerprint(sessionRef)
  await service.ledger.recordImport({ sourceKind, sourceSessionId: 'live', sourceFingerprint, targetSessionId: 'existing', projectPath: project })
  await rewrite('other')
  const result = await service.confirmAndImportBatch(plan.planId)
  assert.match(result.results[0].error, /重新扫描/u)
  const listing = await service.discoverAll()
  const session = listing.projects.flatMap(p => p.sessions).find(s => s.sessionRef === sessionRef)
  assert.equal(session.importStatus, 'source-updated')
  assert.equal(session.targetSessionId, 'existing')
})

test('Claude batch preview rejects a same-size rewrite after reading its displayed title', async t => {
  const home = await mkdtemp(join(tmpdir(), 'dsh-import-batch-snapshot-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const project = join(home, 'projects', 'example')
  await mkdir(project, { recursive: true })
  const sessionRef = join(project, 'live.jsonl')
  const sourceKind = 'claude-code'
  const service = new ConversationImportService({ dshHome: home, claudeRootDir: home, currentWorkspaceDir: project })
  const rewrite = async content => {
    await writeFile(sessionRef, JSON.stringify({ cwd: project, role: 'user', content }))
    await utimes(sessionRef, 1700000000, 1700000000)
    return stat(sessionRef)
  }
  const initial = await rewrite('first')
  const adapter = service.discovery.getAdapter(sourceKind)
  const peek = adapter._peekSession.bind(adapter)
  t.mock.method(adapter, '_peekSession', async (...args) => {
    const metadata = await peek(...args)
    assert.equal(metadata.title, 'first')
    const edited = await rewrite('other')
    assert.equal(edited.size, initial.size)
    assert.equal(edited.mtimeMs, initial.mtimeMs)
    return metadata
  })
  const plan = await service.createBatchPreviewPlan({ sourceKind, sessionRefs: [sessionRef] })
  assert.equal(plan.totalSessions, 1)
  const result = await service.confirmAndImportBatch(plan.planId)
  assert.match(result.results[0].error, /重新扫描/u)
  assert.deepEqual((await service.ledger.load()).records, {})
})

for (const [compressed, partial] of [[false, false], [true, false], [false, true], [true, true]]) {
  const format = compressed ? 'archive' : 'transcript'
  test(`Codex batch preview rejects a same-size ${format} rewrite after a ${partial ? 'prefix' : 'complete'} read`, async t => {
    const home = await mkdtemp(join(tmpdir(), 'dsh-codex-batch-snapshot-'))
    t.after(() => rm(home, { recursive: true, force: true }))
    const project = join(home, compressed ? 'archived_sessions' : 'sessions')
    await mkdir(project)
    const sessionRef = join(project, compressed ? 'live.jsonl.zst' : 'live.jsonl')
    const service = new ConversationImportService({ dshHome: home, codexRootDir: home, currentWorkspaceDir: project })
    const importSession = t.mock.method(service.bridge, 'importConversationSession', async ({ sessionId }) => ({ ok: true, sessionId, workspaceId: 'workspace' }))
    const tail = partial ? Array.from({ length: 6000 }, (_, index) => JSON.stringify({
      type: 'event_msg', payload: { type: 'agent_message', message: createHash('sha256').update(String(index)).digest('hex') },
    })).join('\n') : ''
    const rewrite = async message => {
      const transcript = [
        { type: 'session_meta', payload: { cwd: project } },
        { type: 'event_msg', payload: { type: 'user_message', message } },
      ].map(event => JSON.stringify(event)).join('\n') + '\n' + tail
      const content = compressed
        ? zstdCompressSync(Buffer.from(transcript), { params: { [zlibConstants.ZSTD_c_compressionLevel]: -1000 } })
        : transcript
      await writeFile(sessionRef, content)
      await utimes(sessionRef, 1700000000, 1700000000)
      return stat(sessionRef)
    }
    const initial = await rewrite('first')
    const adapter = service.discovery.getAdapter('codex')
    const peek = adapter._peekSessionFast.bind(adapter)
    let seenTitle
    let fullRead
    let edited
    const replaceAfterPeek = t.mock.method(adapter, '_peekSessionFast', async (...args) => {
      const metadata = await peek(...args)
      seenTitle = metadata.title
      fullRead = metadata.fingerprintFromPeek
      edited = await rewrite('other')
      return metadata
    })
    const preview = () => service.createBatchPreviewPlan({ sourceKind: 'codex', sessionRefs: [sessionRef] })
    const plan = await preview()
    assert.equal(seenTitle, 'first')
    assert.equal(fullRead, !partial)
    assert.equal(edited.size, initial.size)
    assert.equal(edited.mtimeMs, initial.mtimeMs)
    assert.equal(plan.totalSessions, 1)
    const result = await service.confirmAndImportBatch(plan.planId)
    assert.match(result.results[0].error, /重新扫描/u)
    assert.equal(importSession.mock.callCount(), 0)
    assert.deepEqual((await service.ledger.load()).records, {})

    replaceAfterPeek.mock.restore()
    const fingerprint = await adapter.fingerprint(sessionRef)
    await service.ledger.recordImport({
      sourceKind: 'codex', sourceSessionId: 'live', sourceFingerprint: fingerprint,
      targetSessionId: 'existing', projectPath: project,
    })
    assert.equal((await preview()).alreadyImportedCount, 1)
  })
}

for (const [sourceKind, usePrefix] of [['claude-code', false], ['codex', false], ['codex', true]]) {
  test(`${sourceKind} keeps listing status tied to its ${usePrefix ? 'prefix' : 'complete'} metadata read`, async t => {
    const home = await mkdtemp(join(tmpdir(), 'dsh-import-list-snapshot-'))
    t.after(() => rm(home, { recursive: true, force: true }))
    const project = join(home, sourceKind, sourceKind === 'codex' ? 'sessions' : 'projects/example')
    await mkdir(project, { recursive: true })
    const importedPath = join(project, 'imported.jsonl')
    const newPath = join(project, 'new.jsonl')
    const service = new ConversationImportService({
      dshHome: home, claudeRootDir: join(home, 'claude-code'), codexRootDir: join(home, 'codex'), currentWorkspaceDir: project,
    })
    const write = async (path, text) => {
      const records = sourceKind === 'codex'
        ? [{ type: 'session_meta', payload: { cwd: project } }, { type: 'event_msg', payload: { type: 'user_message', message: text } }]
        : [{ cwd: project, role: 'user', content: text }]
      const body = records.map(record => JSON.stringify(record)).join('\n') + '\n'
      const tail = usePrefix ? '{"type":"event_msg","payload":{"type":"agent_message","message":"reply"}}\n'.repeat(12_000) : ''
      await writeFile(path, body + tail)
      await utimes(path, 1700000000, 1700000000)
      return stat(path)
    }
    const adapter = service.discovery.getAdapter(sourceKind)
    const initial = await write(importedPath, 'saved')
    await service.ledger.recordImport({
      sourceKind, sourceSessionId: 'imported', sourceFingerprint: await adapter.fingerprint(importedPath),
      targetSessionId: 'saved-session', projectPath: project,
    })
    await write(importedPath, 'other')
    await write(newPath, 'fresh')
    const peekKey = sourceKind === 'codex' ? '_peekSessionFast' : '_peekSession'
    const peek = adapter[peekKey].bind(adapter)
    const hash = t.mock.method(adapter, 'fingerprint')
    let edited
    let newMetadata
    const replaceAfterPeek = t.mock.method(adapter, peekKey, async (path, ...args) => {
      const metadata = await peek(path, ...args)
      if (path === importedPath) edited = await write(importedPath, 'saved')
      if (path === newPath) newMetadata = metadata
      return metadata
    })
    const find = (listing, path) => listing.projects.flatMap(p => p.sessions).find(s => s.sessionRef === path)
    const listing = await service.discoverAll()
    assert.equal(edited.size, initial.size)
    assert.equal(edited.mtimeMs, initial.mtimeMs)
    assert.equal(find(listing, importedPath).title, 'other')
    assert.equal(find(listing, importedPath).importStatus, 'source-updated')
    assert.equal(find(listing, importedPath).targetSessionId, 'saved-session')
    assert.equal(find(listing, newPath).importStatus, 'not-imported')
    assert.equal(newMetadata.fingerprint, '')
    assert.equal(newMetadata.transcriptPrefix, undefined)
    assert.deepEqual(hash.mock.calls.map(call => call.arguments[0]), usePrefix ? [importedPath] : [])
    replaceAfterPeek.mock.restore()

    const rescanned = find(await service.discoverSelected(), importedPath)
    assert.equal(rescanned.title, 'saved')
    assert.equal(rescanned.importStatus, 'imported')
  })
}

test('the picker shows an import receipt committed while its transcript scan is in progress', async t => {
  const home = await mkdtemp(join(tmpdir(), 'dsh-import-late-receipt-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const project = join(home, 'projects', 'example')
  await mkdir(project, { recursive: true })
  const sessionRef = join(project, 'live.jsonl')
  await writeFile(sessionRef, JSON.stringify({ cwd: project, role: 'user', content: 'Current message' }))
  const service = new ConversationImportService({ dshHome: home, claudeRootDir: home, codexRootDir: home })
  const adapter = service.discovery.getAdapter('claude-code')
  const sourceFingerprint = await adapter.fingerprint(sessionRef)
  const peek = adapter._peekSession.bind(adapter)
  let receiptCommitted = false
  const peekTranscript = t.mock.method(adapter, '_peekSession', async (...args) => {
    const metadata = await peek(...args)
    if (!receiptCommitted) {
      await service.ledger.recordImport({
        sourceKind: 'claude-code', sourceSessionId: 'live', sourceFingerprint,
        targetSessionId: 'saved-session', projectPath: project,
      })
      receiptCommitted = true
    }
    return metadata
  })

  const listing = await service.discoverAll()
  assert.equal(receiptCommitted, true)
  assert.equal(listing.projects[0].sessions[0].title, 'Current message')
  assert.equal(listing.projects[0].sessions[0].importStatus, 'imported')
  assert.equal(listing.projects[0].sessions[0].targetSessionId, 'saved-session')
  assert.equal(peekTranscript.mock.callCount(), 2)
  await service.discoverAll()
  assert.equal(peekTranscript.mock.callCount(), 3)
})

test('the Claude picker caps the sorted rows before opening transcript bodies', async t => {
  const home = await mkdtemp(join(tmpdir(), 'dsh-import-picker-cap-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const project = join(home, 'projects', 'example')
  await mkdir(project, { recursive: true })
  const service = new ConversationImportService({ dshHome: home, claudeRootDir: home, codexRootDir: home })
  const older = join(project, 'first-listed.jsonl')
  const body = JSON.stringify({ cwd: project, role: 'user', content: 'Fixture' })
  await writeFile(older, body)
  await utimes(older, 1700000000, 1700000000)
  const limit = IMPORT_LIMITS.MAX_SESSIONS_PER_PROJECT
  for (let base = 0; base < limit; base += 32) {
    await Promise.all(Array.from({ length: Math.min(32, limit - base) }, (_, index) =>
      writeFile(join(project, `new-${base + index}.jsonl`), body)))
  }
  const peek = t.mock.method(service.discovery.getAdapter('claude-code'), '_peekSession')
  const listing = await service.discoverAll()
  const listed = listing.projects[0].sessions
  assert.equal(listed.length, limit)
  assert.equal(listed.some(session => session.sessionRef === older), false)
  assert.equal(peek.mock.callCount(), limit)
  assert.equal(peek.mock.calls.some(call => call.arguments[0] === older), false)

  const full = await service.discoverSelected()
  assert.equal(full.projects[0].sessions.length, limit + 1)
  assert.equal(full.projects[0].sessions.at(-1).sessionRef, older)
})

test('Codex import refreshes a rewritten session index with the same size and timestamp', async t => {
  const home = await mkdtemp(join(tmpdir(), 'dsh-import-index-rewrite-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const project = join(home, 'sessions')
  await mkdir(project)
  const sessionId = '019cc284-7ad8-7713-8ed9-128157054d82'
  const sessionRef = join(project, `rollout-${sessionId}.jsonl`)
  await writeFile(sessionRef, [
    { type: 'session_meta', payload: { cwd: project } },
    { type: 'event_msg', payload: { type: 'user_message', message: 'Read the meeting notes' } },
  ].map(event => JSON.stringify(event)).join('\n'))
  const indexPath = join(home, 'session_index.jsonl')
  const rewriteIndex = async title => {
    await writeFile(indexPath, JSON.stringify({ id: sessionId, thread_name: title }) + '\n')
    await utimes(indexPath, 1700000000, 1700000000)
    return stat(indexPath)
  }
  const original = await rewriteIndex('First title')
  const service = new ConversationImportService({ dshHome: home, codexRootDir: home, currentWorkspaceDir: project })
  const preview = () => service.createPreviewPlan({ sourceKind: 'codex', sessionRef, manualProjectCwd: project })
  assert.equal((await preview()).sessionTitle, 'First title')

  const updated = await rewriteIndex('Other title')
  assert.equal(updated.size, original.size)
  assert.equal(updated.mtimeMs, original.mtimeMs)
  assert.equal((await preview()).sessionTitle, 'Other title')
  const listing = await service.discoverAll()
  const session = listing.projects.flatMap(p => p.sessions).find(s => s.sessionRef === sessionRef)
  assert.equal(session.title, 'Other title')

  // Some filesystems can continue reporting the previous metadata after a rewrite.
  const readStat = fsPromises.stat
  const stableIndexStats = await readStat(indexPath, { bigint: true })
  const indexStat = t.mock.method(fsPromises, 'stat', (path, options) => {
    if (path === indexPath && options?.bigint) return Promise.resolve(stableIndexStats)
    return readStat(path, options)
  })
  syncBuiltinESMExports()
  try {
    const rewritten = await rewriteIndex('Third title')
    assert.equal(rewritten.size, original.size)
    assert.equal(rewritten.mtimeMs, original.mtimeMs)
    assert.equal((await preview()).sessionTitle, 'Third title')
    const rescanned = (await service.discoverAll()).projects.flatMap(p => p.sessions).find(s => s.sessionRef === sessionRef)
    assert.equal(rescanned.title, 'Third title')
  } finally {
    indexStat.mock.restore()
    syncBuiltinESMExports()
  }
})

test('overlapping Codex scans keep each result tied to its own transcript snapshot', async t => {
  const home = await mkdtemp(join(tmpdir(), 'dsh-import-overlapping-scans-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const project = join(home, 'sessions')
  await mkdir(project)
  const sessionRef = join(project, 'thread.jsonl')
  const rewrite = async message => {
    await writeFile(sessionRef, [
      { type: 'session_meta', payload: { cwd: project } },
      { type: 'event_msg', payload: { type: 'user_message', message } },
    ].map(event => JSON.stringify(event)).join('\n'))
    await utimes(sessionRef, 1700000000, 1700000000)
    return stat(sessionRef)
  }
  const original = await rewrite('First message')
  const service = new ConversationImportService({
    dshHome: home, claudeRootDir: home, codexRootDir: home, currentWorkspaceDir: project,
  })
  const adapter = service.discovery.getAdapter('codex')
  const scan = adapter._scanAndIndex.bind(adapter)
  const firstScanReady = Promise.withResolvers()
  const releaseFirstScan = Promise.withResolvers()
  let scans = 0
  t.mock.method(adapter, '_scanAndIndex', async (...args) => {
    const first = ++scans === 1
    const result = await scan(...args)
    if (first) {
      firstScanReady.resolve()
      await releaseFirstScan.promise
    }
    return result
  })
  const firstListing = service.discoverAll()
  const listedTitle = listing => listing.projects.find(row => row.sourceKind === 'codex').sessions[0].title
  try {
    await Promise.race([
      firstScanReady.promise,
      firstListing.then(() => { throw new Error('Discovery finished before the first Codex scan was ready') }),
    ])
    const updated = await rewrite('Other message')
    assert.equal(updated.size, original.size)
    assert.equal(updated.mtimeMs, original.mtimeMs)
    assert.equal(listedTitle(await service.discoverSelected()), 'Other message')
  } finally {
    releaseFirstScan.resolve()
    await firstListing
  }
  assert.equal(listedTitle(await firstListing), 'First message')
  const latest = await rewrite('Third message')
  assert.equal(latest.size, original.size)
  assert.equal(latest.mtimeMs, original.mtimeMs)
  assert.equal((await adapter.discoverSessions(project))[0].title, 'Third message')
})

test('a live transcript cannot be previewed under a newer fingerprint or imported after removal', async t => {
  const home = await mkdtemp(join(tmpdir(), 'dsh-import-live-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const claudeRootDir = join(home, 'claude')
  const project = join(claudeRootDir, 'projects', 'example')
  await mkdir(project, { recursive: true })
  const sessionRef = join(project, 'live.jsonl')
  await writeFile(sessionRef, JSON.stringify({ cwd: project, role: 'user', content: 'First message' }))
  const service = new ConversationImportService({ dshHome: home, claudeRootDir, currentWorkspaceDir: project })
  const adapter = service.discovery.getAdapter('claude-code')
  const read = adapter.readConversation.bind(adapter)
  const liveRead = t.mock.method(adapter, 'readConversation', async (...args) => {
    const conversation = await read(...args)
    await writeFile(sessionRef, '\n' + JSON.stringify({ role: 'assistant', content: 'New reply' }), { flag: 'a' })
    return conversation
  })
  const preview = () => service.createPreviewPlan({ sourceKind: 'claude-code', sessionRef, manualProjectCwd: project })
  await assert.rejects(preview(), /重新扫描/u)
  liveRead.mock.restore()
  const plan = await preview()
  assert.match(JSON.stringify(service.activePlans.get(plan.planId).conversation.events), /New reply/u)
  await rm(sessionRef)
  await assert.rejects(service.confirmAndImport(plan.planId), /重新扫描/u)
  assert.deepEqual((await service.ledger.load()).records, {})
})

test('overlapping previews of the same transcript publish one seed to durable session storage', async () => {
  const base = createRequire(createRequire(import.meta.url).resolve('@deepseek-ai/dsh-base/package.json'))
  const { Context } = await import(pathToFileURL(base.resolve('@deepseek-ai/cordis')))
  const jsonl = await import(pathToFileURL(base.resolve('@deepseek-ai/dsh-session-persistence-jsonl')))
  const home = await mkdtemp(join(tmpdir(), 'dsh-import-publish-'))
  const ctx = new Context()
  try {
    await ctx.plugin(jsonl, { root: join(home, 'stored'), compression: 'zstd' })
    await ctx.plugin(PersistedSessionDataService)
    const claudeRootDir = join(home, 'claude'), project = join(claudeRootDir, 'projects', 'example')
    await mkdir(project, { recursive: true })
    const sessionRef = join(project, 'same.jsonl')
    await writeFile(sessionRef, [JSON.stringify({ cwd: project, title: 'Overlap' }),
      JSON.stringify({ role: 'user', content: 'Persistent test message' })].join('\n'))
    const offered = []
    const service = new ConversationImportService({
      dshHome: home, claudeRootDir, currentWorkspaceDir: project,
      getRuntimeOrigin: () => 'http://127.0.0.1:4321', getCapabilityToken: () => 'test',
      fetchImpl: async (_url, init) => {
        const { sessionId, seed, projectCwd } = JSON.parse(init.body)
        offered.push(sessionId)
        const data = await ctx.sessionData.create(SessionId(sessionId), { cwd: projectCwd }, { seed })
        try {
          Session.fromData(data, { mode: 'create' })
          await data.flush()
        } finally { await data.close() }
        return Response.json({ ok: true, workspaceId: 'workspace', sessionId })
      },
    })
    const preview = () => service.createPreviewPlan({ sourceKind: 'claude-code', sessionRef })
    const plans = [await preview(), await preview()]
    const outcomes = await Promise.allSettled(plans.map(plan => service.confirmAndImport(plan.planId)))
    assert.equal(offered.length, 1, 'two confirmations must not both publish the same session')
    const results = outcomes.map(result => { if (result.status === 'rejected') throw result.reason; return result.value })
    assert.deepEqual(results.map(result => result.sessionId), [offered[0], offered[0]])
    assert.equal(results.filter(result => result.reused).length, 1)
    const reader = await ctx.sessionPersistence.open(offered[0], 'read')
    try {
      const { events } = await reader.read()
      assert.equal(events.filter(event => event.type === 'user/message').length, 1)
      assert.equal(events.at(-1).type, 'session/end-seed')
    } finally { await reader.close() }
  } finally {
    await ctx.fiber.dispose()
    await rm(home, { recursive: true, force: true })
  }
})

test('ConversationImportService coordinates discovery, plan creation, import execution, and ledger commit', async () => {
  const tempDir = await mkdtemp(join(tmpdir(), 'service-test-'))
  try {
    const claudeRoot = join(tempDir, '.claude')
    const codexRoot = join(tempDir, '.codex')
    const projectDir = join(claudeRoot, 'projects', 'frontend-app')
    await mkdir(projectDir, { recursive: true })

    const sessionFile = join(projectDir, 'session-test.jsonl')
    const lines = [
      JSON.stringify({ cwd: projectDir, title: 'Refactor UI Tokens' }),
      JSON.stringify({ role: 'user', content: 'Refactor all CSS variables to native tokens' }),
      JSON.stringify({ role: 'assistant', content: 'Understood, starting with balance.module.css' }),
    ]
    await writeFile(sessionFile, lines.join('\n'), 'utf8')

    const ledgerPath = join(tempDir, 'state', 'external-conversation-imports-v2.json')

    let createdSession = null
    const mockHost = {
      workspaces: {
        list: { getSnapshot: () => ({ items: [] }) },
        create: async ({ path, title }) => ({ workspaceId: 'ws-test-123', path, title }),
      },
      sessions: {
        create: (id, options) => {
          createdSession = { id: 'sess-test-456', options }
          return createdSession
        },
        flush: async () => {},
      },
    }

    const service = new ConversationImportService({
      claudeRootDir: claudeRoot,
      codexRootDir: codexRoot,
      ledgerPath,
      currentWorkspaceDir: projectDir,
      hostContext: mockHost,
    })

    // 1. Discovery
    const discovery = await service.discoverAll()
    assert.equal(discovery.projects.length, 1)
    assert.equal(discovery.projects[0].sessions.length, 1)
    assert.equal(discovery.projects[0].sessions[0].importStatus, 'not-imported')
    assert.equal(discovery.projects[0].sessions[0].snippet, 'Refactor all CSS variables to native tokens')

    // 2. Create Preview Plan
    const plan = await service.createPreviewPlan({
      sourceKind: 'claude-code',
      sessionRef: sessionFile,
    })

    assert.ok(plan.planId.startsWith('plan-'))
    assert.equal(plan.sessionTitle, 'Refactor UI Tokens')
    assert.equal(plan.matchResult.isExactMatch, true)
    assert.equal(plan.eventCount, 2)
    assert.ok(plan.eventsPreview.length > 0)

    // 3. Confirm and Import
    const importRes = await service.confirmAndImport(plan.planId)
    assert.equal(importRes.ok, true)
    assert.equal(importRes.sessionId, 'sess-test-456')
    assert.equal(importRes.workspaceId, 'ws-test-123')
    assert.equal(importRes.importedEventCount, 2)
    assert.ok(importRes.transcriptHash.length > 0)

    // 4. Verify discovery now marks session as imported
    const rediscovery = await service.discoverAll()
    assert.equal(rediscovery.projects[0].sessions[0].importStatus, 'imported')

    // A source log that changes after preview must not be imported from the
    // stale in-memory snapshot.
    const stalePlan = await service.createPreviewPlan({
      sourceKind: 'claude-code',
      sessionRef: sessionFile,
    })
    await writeFile(
      sessionFile,
      [...lines, JSON.stringify({ role: 'user', content: 'A later source update' })].join('\n'),
      'utf8',
    )
    await assert.rejects(
      () => service.confirmAndImport(stalePlan.planId),
      /源会话在预览后发生变化，请重新扫描并预览后再导入/u,
    )
  } finally {
    await rm(tempDir, { recursive: true, force: true })
  }
})

test('ConversationImportService rejects a preview plan without a valid target workspace', async () => {
  const service = new ConversationImportService({ currentWorkspaceDir: process.cwd() })
  service.activePlans.set('plan-invalid-target', {
    planId: 'plan-invalid-target',
    expiresAt: Date.now() + 60_000,
    sourceKind: 'codex',
    sessionRef: 'C:\\invalid-session.jsonl',
    fingerprint: '',
    effectiveCwd: undefined,
    matchResult: { canImport: false, message: '请先选择工程目录' },
    conversation: { events: [] },
  })

  await assert.rejects(
    () => service.confirmAndImport('plan-invalid-target'),
    /Cannot import session: 请先选择工程目录/u,
  )
})

test('Desktop import retries and old success receipts are verified against the same runtime session', async () => {
  const home = await mkdtemp(join(tmpdir(), 'dsh-import-receipts-'))
  try {
    const claudeRootDir = join(home, 'claude'), project = join(claudeRootDir, 'projects', 'example')
    await mkdir(project, { recursive: true })
    const sessionRef = join(project, 'retry.jsonl')
    await writeFile(sessionRef, [JSON.stringify({ cwd: project, title: 'Fixture' }),
      JSON.stringify({ role: 'user', content: 'Original import message' })].join('\n'))
    const targets = new Set(), requested = []
    let dropFirst = true
    const options = { dshHome: home, claudeRootDir, currentWorkspaceDir: project,
      ledgerPath: join(home, 'ledger.json'), getRuntimeOrigin: () => 'http://127.0.0.1:4321', getCapabilityToken: () => 'fixture',
      fetchImpl: async (_url, init) => {
        const { sessionId, importId } = JSON.parse(init.body)
        requested.push({ sessionId, importId })
        const reused = targets.has(sessionId)
        targets.add(sessionId)
        if (dropFirst) { dropFirst = false; throw new Error('lost response after persistence') }
        return Response.json({ ok: true, sessionId, workspaceId: 'work', reused, title: reused ? 'Owner renamed this session' : 'Fixture' })
      },
    }
    const confirm = async () => {
      const service = new ConversationImportService(options)
      const plan = await service.createPreviewPlan({ sourceKind: 'claude-code', sessionRef })
      return service.confirmAndImport(plan.planId)
    }
    await assert.rejects(confirm(), /lost response/u)
    const afterTimeout = await confirm()
    assert.deepEqual(requested[0], requested[1], 'response loss must not allocate another durable ID')
    assert.equal(afterTimeout.reused, true)
    const oldId = afterTimeout.sessionId
    targets.delete(oldId) // A previous release wrote the ledger without persisting a session.
    const restored = await confirm()
    assert.ok(targets.has(oldId), 'confirm must recover the missing history with the recorded session ID')
    assert.equal(restored.sessionId, oldId)
    assert.ok(!restored.reused)
    const existing = await confirm()
    assert.equal(existing.reused, true)
    assert.equal(existing.sessionTitle, 'Owner renamed this session')
    assert.ok(requested.every(({ sessionId }) => sessionId === oldId))
  } finally { await rm(home, { recursive: true, force: true }) }
})
