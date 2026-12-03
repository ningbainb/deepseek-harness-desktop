import assert from 'node:assert/strict'
import fs from 'node:fs'
import { mkdir, mkdtemp, rename, rm, rmdir, stat, utimes, writeFile } from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { ConversationImportService } from '../../src/conversation-import/service.mjs'

test('batch import maps one external project to one DSH workspace and keeps every session separate', async (t) => {
  const tempDir = await mkdtemp(join(tmpdir(), 'batch-service-'))
  try {
    const sourceRoot = join(tempDir, 'selected-claude')
    const projectDir = join(sourceRoot, 'projects', 'target-workspace')
    const targetWorkspace = projectDir
    await mkdir(projectDir, { recursive: true })

    const sessionFiles = []
    for (const [name, title] of [['one', 'First task'], ['two', 'Second task']]) {
      const file = join(projectDir, `${name}.jsonl`)
      await writeFile(file, [
        JSON.stringify({ cwd: targetWorkspace, title }),
        JSON.stringify({ role: 'user', content: `${title} user request` }),
        JSON.stringify({ role: 'assistant', content: `${title} assistant answer` }),
      ].join('\n'), 'utf8')
      sessionFiles.push(file)
    }

    const workspaces = []
    const sessions = new Map()
    let createdWorkspaceCount = 0
    let createdSessionCount = 0
    const mockHost = {
      workspaces: {
        list: { getSnapshot: () => ({ items: workspaces }) },
        create: async ({ path, title }) => {
          const workspace = {
            workspaceId: `ws-${++createdWorkspaceCount}`,
            path,
            title,
            attachSession: async (sessionId) => {
              workspace.sessionIds ||= []
              workspace.sessionIds.push(sessionId)
            },
          }
          workspaces.push(workspace)
          return workspace
        },
      },
      sessions: {
        get: (id) => sessions.get(id),
        create: (id, options) => {
          const session = { id: id || `session-${++createdSessionCount}`, header: { cwd: options.meta.cwd } }
          sessions.set(session.id, session)
          return session
        },
        flush: async () => {},
      },
    }

    const service = new ConversationImportService({
      claudeRootDir: join(tempDir, 'default-claude-do-not-use'),
      codexRootDir: join(tempDir, 'default-codex-do-not-use'),
      ledgerPath: join(tempDir, 'state', 'imports.json'),
      currentWorkspaceDir: targetWorkspace,
      hostContext: mockHost,
    })
    service.setSourceRoot('claude-code', sourceRoot)

    const discovered = await service.discoverSelected()
    assert.equal(discovered.sources.find((source) => source.sourceKind === 'claude-code').rootDir, sourceRoot)
    assert.equal(discovered.projects.length, 1)
    assert.equal(discovered.projects[0].sessions.length, 2)

    const readLedger = t.mock.method(service.ledger, 'load')
    const preview = await service.createBatchPreviewPlan({
      sourceKind: 'claude-code',
      projectRefs: [{
        sourceKind: 'claude-code',
        rootDir: sourceRoot,
        projectRef: projectDir,
      }],
    })
    assert.equal(preview.totalProjects, 1)
    assert.equal(readLedger.mock.callCount(), 1)
    assert.equal(preview.totalSessions, 2)
    assert.equal(preview.canImport, true)
    assert.equal(preview.workspaces.length, 1)
    await assertSameDirectory(preview.workspaces[0].targetPath, targetWorkspace)

    const progress = []
    let repeated
    const removeProgress = service.subscribeBatchProgress((event) => {
      progress.push(event)
      if (event.phase === 'started' && progress.length === 1) {
        repeated = service.confirmAndImportBatch(preview.planId)
      }
    })
    const result = await service.confirmAndImportBatch(preview.planId)
    removeProgress()

    assert.equal(progress.filter((event) => event.phase === 'started').length, 1)
    assert.deepEqual(await repeated, result)
    assert.equal(result.ok, true)
    assert.equal(result.importedCount, 2)
    assert.equal(result.failedCount, 0)
    assert.equal(result.workspaceCount, 1)
    assert.equal(createdWorkspaceCount, 1)
    assert.equal(sessions.size, 2)
    assert.equal(workspaces[0].sessionIds.length, 2)
    assert.notEqual(workspaces[0].sessionIds[0], workspaces[0].sessionIds[1])
    assert.equal(progress.filter((event) => event.phase === 'item-complete').length, 2)

    const adapter = service.discovery.getAdapter('claude-code')
    const openTranscript = t.mock.method(fs, 'createReadStream')
    syncBuiltinESMExports()
    const peekTranscript = t.mock.method(adapter, '_peekSession')
    let oneSession
    let openedPaths
    try {
      oneSession = await service.createBatchPreviewPlan({ sourceKind: 'claude-code', sessionRefs: [sessionFiles[0]] })
      openedPaths = openTranscript.mock.calls.map(call => call.arguments[0]).filter(path => sessionFiles.includes(path))
    } finally {
      openTranscript.mock.restore()
      syncBuiltinESMExports()
    }
    assert.equal(oneSession.totalSessions, 1)
    assert.equal(oneSession.alreadyImportedCount, 1)
    assert.deepEqual(openedPaths, [sessionFiles[0]])
    assert.deepEqual(peekTranscript.mock.calls.map(call => call.arguments[0]), [sessionFiles[0]])
    peekTranscript.mock.resetCalls()
    const capped = await service.createBatchPreviewPlan({
      sourceKind: 'claude-code', sessionRefs: [sessionFiles[0]], includeAll: false,
    })
    assert.equal(capped.totalSessions, 1)
    assert.deepEqual(peekTranscript.mock.calls.map(call => call.arguments[0]).sort(), [...sessionFiles].sort())
    peekTranscript.mock.restore()

    const cancelledPreview = await service.createBatchPreviewPlan({ sourceKind: 'claude-code' })
    const stopAfterFirst = service.subscribeBatchProgress((event) => {
      if (event.planId === cancelledPreview.planId && event.phase === 'item-complete') {
        service.cancelBatchImport(cancelledPreview.planId)
      }
    })
    const [cancelled, repeatedCancellation] = await Promise.all([
      service.confirmAndImportBatch(cancelledPreview.planId),
      service.confirmAndImportBatch(cancelledPreview.planId),
    ])
    stopAfterFirst()
    assert.deepEqual(repeatedCancellation, cancelled)
    assert.equal(cancelled.cancelled, true)
    assert.equal(cancelled.reusedCount, 1)
    assert.equal(service.cancelBatchImport(cancelledPreview.planId), false)

    t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
    const secondPreview = await service.createBatchPreviewPlan({ sourceKind: 'claude-code' })
    const unusedPreview = await service.createBatchPreviewPlan({ sourceKind: 'claude-code' })
    assert.equal(secondPreview.alreadyImportedCount, 2)
    const jumpPastDeadline = service.subscribeBatchProgress((event) => {
      if (event.planId === secondPreview.planId && event.phase === 'item-complete' && event.completed === 1) {
        t.mock.timers.setTime(Math.max(secondPreview.expiresAt, unusedPreview.expiresAt) + 1)
      }
    })
    const secondResult = await service.confirmAndImportBatch(secondPreview.planId)
    jumpPastDeadline()
    assert.ok(Date.now() > secondPreview.expiresAt)
    assert.equal(secondResult.ok, true, secondResult.results.filter(item => !item.ok).map(item => item.error).join('\n'))
    assert.equal(secondResult.reusedCount, 2)
    assert.equal(secondResult.importedCount, 0)
    assert.equal(createdWorkspaceCount, 1)
    assert.equal(sessions.size, 2)
    await assert.rejects(service.confirmAndImportBatch(unusedPreview.planId), /expired/u)
  } finally {
    await rm(tempDir, { recursive: true, force: true })
  }
})

test('batch import scans a selected Codex folder and groups sessions by their original cwd', async t => {
  const tempDir = await mkdtemp(join(tmpdir(), 'batch-codex-service-'))
  try {
    const sourceRoot = join(tempDir, 'selected-codex')
    const sessionsDir = join(sourceRoot, 'sessions', '2026', '08')
    const targetWorkspace = join(tempDir, 'moved-project')
    await mkdir(sessionsDir, { recursive: true })
    await mkdir(join(sourceRoot, 'archived_sessions'), { recursive: true })
    await mkdir(targetWorkspace, { recursive: true })

    const indexedSessions = [
      ['019cc284-7ad8-7713-8ed9-128157054d82', 'Codex first task'],
      ['019cc284-7ad8-7713-8ed9-128157054d83', 'Codex second task'],
    ]
    await writeFile(join(sourceRoot, 'session_index.jsonl'), indexedSessions.map(([id, title]) =>
      JSON.stringify({ id, thread_name: title + ' (indexed)' })).join('\n'))
    for (const [name, title] of indexedSessions) {
      await writeFile(join(sessionsDir, `${name}.jsonl`), [
        JSON.stringify({ type: 'session_meta', payload: { cwd: targetWorkspace } }),
        JSON.stringify({ type: 'response_item', payload: {
          type: 'message', role: 'user', content: [{ type: 'input_text', text: title }],
        } }),
        JSON.stringify({ type: 'response_item', payload: {
          type: 'message', role: 'assistant', content: [{ type: 'output_text', text: `${title} answer` }],
        } }),
      ].map((line) => typeof line === 'string' ? line : JSON.stringify(line)).join('\n'), 'utf8')
    }
    await writeFile(join(sourceRoot, 'archived_sessions', 'archived.jsonl'), [
      JSON.stringify({ type: 'session_meta', payload: { cwd: targetWorkspace } }),
      JSON.stringify({ type: 'response_item', payload: {
        type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Codex archived task' }],
      } }),
      JSON.stringify({ type: 'response_item', payload: {
        type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Archived answer' }],
      } }),
    ].join('\n'), 'utf8')

    const workspaces = []
    const sessions = new Map()
    let workspaceCount = 0
    let sessionCount = 0
    const mockHost = {
      workspaces: {
        list: { getSnapshot: () => ({ items: workspaces }) },
        create: async ({ path, title }) => {
          const workspace = {
            workspaceId: `codex-ws-${++workspaceCount}`,
            path,
            title,
            attachSession: async (id) => { (workspace.sessionIds ||= []).push(id) },
          }
          workspaces.push(workspace)
          return workspace
        },
      },
      sessions: {
        get: (id) => sessions.get(id),
        create: (id, options) => {
          const session = { id: id || `codex-session-${++sessionCount}`, header: { cwd: options.meta.cwd } }
          sessions.set(session.id, session)
          return session
        },
        flush: async () => {},
      },
    }

    const service = new ConversationImportService({
      claudeRootDir: join(tempDir, 'no-claude'),
      codexRootDir: join(tempDir, 'no-codex'),
      ledgerPath: join(tempDir, 'state', 'imports.json'),
      currentWorkspaceDir: targetWorkspace,
      hostContext: mockHost,
    })
    service.setSourceRoot('codex', sourceRoot)

    const preview = await service.createBatchPreviewPlan({ sourceKind: 'codex' })
    assert.equal(preview.totalProjects, 1)
    assert.equal(preview.totalSessions, 3)
    assert.equal(preview.canImport, true)
    assert.equal(preview.workspaces.length, 1)
    await assertSameDirectory(preview.workspaces[0].targetPath, targetWorkspace)

    const archived = join(sourceRoot, 'archived_sessions', 'archived.jsonl')
    const peekTranscript = t.mock.method(service.discovery.getAdapter('codex'), '_peekSessionFast')
    const oneArchive = await service.createBatchPreviewPlan({ sourceKind: 'codex', sessionRefs: [archived] })
    assert.equal(oneArchive.totalSessions, 1)
    await assertSameDirectory(oneArchive.workspaces[0].targetPath, targetWorkspace)
    assert.deepEqual(peekTranscript.mock.calls.map(call => call.arguments[0]), [archived])
    peekTranscript.mock.resetCalls()
    const staleProjectKey = ['codex', join(tempDir, 'old-codex'), targetWorkspace].join('\u001f')
    const pendingArchive = await service.createBatchPreviewPlan({
      sessionRefs: [{ projectKey: staleProjectKey, sessionRef: archived }],
    })
    assert.equal(pendingArchive.unavailableSessionCount, 1)
    assert.equal(pendingArchive.totalSessions, 0)
    assert.equal(peekTranscript.mock.callCount(), 0)
    peekTranscript.mock.restore()

    const readIndex = t.mock.method(service.discovery.getAdapter('codex'), '_loadSessionIndex')
    const result = await service.confirmAndImportBatch(preview.planId)
    assert.equal(result.ok, true)
    assert.equal(result.importedCount, 3)
    assert.equal(readIndex.mock.callCount(), 1)
    assert.deepEqual(result.results.map(item => item.sessionTitle).sort(), [
      'Codex archived task', 'Codex first task (indexed)', 'Codex second task (indexed)',
    ])
    assert.equal(workspaceCount, 1)
    assert.equal(sessions.size, 3)
    assert.equal(workspaces[0].sessionIds.length, 3)
  } finally {
    await rm(tempDir, { recursive: true, force: true })
  }
})

for (const stage of ['transcript', 'fingerprint', 'ledger', 'host']) {
  test(`batch cancellation respects the write boundary during ${stage}`, async t => {
    const home = await mkdtemp(join(tmpdir(), 'batch-import-cancel-'))
    t.after(() => rm(home, { recursive: true, force: true }))
    const project = join(home, 'projects', 'workspace')
    await mkdir(project, { recursive: true })
    for (const id of ['first', 'second']) {
      await writeFile(join(project, `${id}.jsonl`), JSON.stringify({
        cwd: project, role: 'user', content: `Import ${id} transcript`,
      }))
    }

    const sourceKind = 'claude-code'
    const service = new ConversationImportService({
      dshHome: home, claudeRootDir: home, codexRootDir: home, currentWorkspaceDir: project,
    })
    const preview = await service.createBatchPreviewPlan({ sourceKind })
    assert.equal(preview.totalSessions, 2)
    const progress = []
    service.subscribeBatchProgress(event => progress.push(event.phase))
    let cancelledByUser
    const cancelSecond = () => {
      if (cancelledByUser === undefined && progress.includes('item-complete')) {
        cancelledByUser = service.cancelBatchImport(preview.planId)
      }
    }

    const published = []
    t.mock.method(service.bridge, 'importConversationSession', async ({ conversation, sessionId }) => {
      if (stage === 'host') cancelSecond()
      published.push(conversation.source.sessionId)
      return { ok: true, sessionId, workspaceId: 'workspace' }
    })
    if (stage !== 'host') {
      const adapter = service.discovery.getAdapter(sourceKind)
      const [target, method] = stage === 'ledger' ? [service.ledger, 'load']
        : [adapter, stage === 'transcript' ? 'readConversation' : 'fingerprint']
      const operation = target[method].bind(target)
      t.mock.method(target, method, async (...args) => {
        const result = await operation(...args)
        cancelSecond()
        return result
      })
    }

    const result = await service.confirmAndImportBatch(preview.planId)
    const expectedImports = stage === 'host' ? 2 : 1
    assert.equal(cancelledByUser, true)
    assert.equal(result.cancelled, true)
    assert.equal(result.importedCount, expectedImports)
    assert.equal(published.length, expectedImports)
    assert.equal(result.results[1].cancelled, stage === 'host' ? undefined : true)
    assert.deepEqual(progress, ['started', 'item-complete', stage === 'host' ? 'item-complete' : 'cancelled'])
    const records = Object.values((await service.ledger.load()).records)
    assert.deepEqual(records.map(row => row.sourceSessionId), published)
    assert.ok(records.every(row => row.status === 'succeeded'))

    const retryPreview = await service.createBatchPreviewPlan({ sourceKind })
    const retry = await service.confirmAndImportBatch(retryPreview.planId)
    assert.equal(retry.ok, true)
    assert.equal(retry.reusedCount, expectedImports)
    assert.equal(retry.importedCount, 2 - expectedImports)
  })
}

test('Codex multi-project preview keeps project recency from the full inventory', async t => {
  const home = await mkdtemp(join(tmpdir(), 'batch-import-project-order-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const sessions = join(home, 'sessions')
  const firstProject = join(home, 'recent-project')
  const secondProject = join(home, 'older-project')
  await Promise.all([sessions, firstProject, secondProject].map(dir => mkdir(dir)))
  const writeTranscript = async (id, cwd, seconds) => {
    const path = join(sessions, `${id}.jsonl`)
    await writeFile(path, [
      { type: 'session_meta', payload: { cwd } },
      { type: 'event_msg', payload: { type: 'user_message', message: id } },
    ].map(event => JSON.stringify(event)).join('\n'))
    await utimes(path, seconds, seconds)
    return path
  }
  const first = await writeTranscript('selected-older', firstProject, 1700000001)
  const second = await writeTranscript('selected-newer', secondProject, 1700000002)
  await writeTranscript('unselected-most-recent', firstProject, 1700000003)
  const service = new ConversationImportService({ dshHome: home, codexRootDir: home, claudeRootDir: home })
  const fingerprint = t.mock.method(service.discovery.getAdapter('codex'), 'fingerprint')
  const preview = await service.createBatchPreviewPlan({ sourceKind: 'codex', sessionRefs: [second, first] })
  assert.deepEqual(preview.projects.map(project => project.projectRef), [firstProject, secondProject])
  assert.equal(fingerprint.mock.callCount(), 0, 'the small transcript digests come from the inventory read')
})

test('batch retry selects failed and unattempted sessions and keeps the selected target', async t => {
  const home = await mkdtemp(join(tmpdir(), 'batch-import-retry-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const project = join(home, 'projects', 'original')
  const target = join(home, 'selected-workspace')
  await mkdir(project, { recursive: true })
  await mkdir(target)
  const addTranscript = async (id, mtime) => {
    const file = join(project, `${id}.jsonl`)
    await writeFile(file, JSON.stringify({ cwd: project, role: 'user', content: `Import ${id} transcript` }))
    await utimes(file, mtime, mtime)
  }
  for (const [index, id] of ['done', 'failed', 'interrupted', 'unattempted'].entries()) {
    await addTranscript(id, 1700000004 - index)
  }

  const sourceKind = 'claude-code'
  const service = new ConversationImportService({
    dshHome: home, claudeRootDir: home, codexRootDir: home, currentWorkspaceDir: project,
  })
  const preview = await service.createBatchPreviewPlan({ sourceKind, manualMappings: { [project]: target } })
  assert.equal(preview.totalSessions, 4)
  assert.equal(preview.canImport, true)
  await assertSameDirectory(preview.workspaces[0].targetPath, target)

  let failSecond = true
  const attempted = []
  t.mock.method(service.bridge, 'importConversationSession', async ({ conversation, sessionId, projectCwd }) => {
    const id = conversation.source.sessionId
    attempted.push({ id, sessionId, projectCwd })
    if (id === 'failed' && failSecond) return { ok: false, error: 'Synthetic interrupted write' }
    return { ok: true, sessionId, workspaceId: 'workspace' }
  })
  const unsubscribe = service.subscribeBatchProgress(event => {
    if (event.planId === preview.planId && event.phase === 'item-complete' && event.completed === 2) {
      service.cancelBatchImport(preview.planId)
    }
  })
  const result = await service.confirmAndImportBatch(preview.planId)
  unsubscribe()
  assert.equal(result.cancelled, true)
  assert.equal(result.importedCount, 1)
  assert.deepEqual(attempted.map(item => item.id), ['done', 'failed'])
  assert.ok(result.retryPreview, 'a cancelled batch must describe all work left to retry')

  await addTranscript('added-after-preview', 1700000005)
  const unavailable = join(project, 'unattempted.jsonl')
  const parked = join(project, 'unattempted.parked')
  await rename(unavailable, parked)
  failSecond = false
  const retryPreview = await service.createBatchPreviewPlan(result.retryPreview)
  assert.equal(retryPreview.totalSessions, 2)
  assert.equal(retryPreview.unavailableSessionCount, 1)
  assert.equal(retryPreview.alreadyImportedCount, 0)
  await assertSameDirectory(retryPreview.workspaces[0].targetPath, target)
  const retry = await service.confirmAndImportBatch(retryPreview.planId)
  assert.equal(retry.importedCount, 2)
  assert.equal(retry.ok, false)
  assert.equal(retry.unavailableSessionCount, 1)
  assert.deepEqual(retry.retryPreview.sessionRefs.map(item => item.sessionRef), [unavailable])
  const stillMissing = await service.createBatchPreviewPlan(retry.retryPreview)
  assert.equal(stillMissing.canImport, false)
  assert.equal(stillMissing.unavailableSessionCount, 1)
  await rename(parked, unavailable)
  const restoredPreview = await service.createBatchPreviewPlan(retry.retryPreview)
  assert.equal(restoredPreview.totalSessions, 1)
  await assertSameDirectory(restoredPreview.workspaces[0].targetPath, target)
  const restored = await service.confirmAndImportBatch(restoredPreview.planId)
  assert.equal(restored.ok, true)
  assert.equal(restored.retryPreview, undefined)
  assert.deepEqual(attempted.map(item => item.id), ['done', 'failed', 'failed', 'interrupted', 'unattempted'])
  assert.equal(attempted[1].sessionId, attempted[2].sessionId)
  for (const item of attempted) await assertSameDirectory(item.projectCwd, target)

  await rmdir(target)
  const missingTarget = await service.createBatchPreviewPlan(result.retryPreview)
  assert.equal(missingTarget.canImport, false)
  assert.equal(missingTarget.blockedProjects.length, 1)
})

test('source-qualified project and session selectors isolate shared paths while bare paths still match both', async t => {
  const home = await mkdtemp(join(tmpdir(), 'batch-import-identities-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const projectRef = join(home, 'workspace')
  const sessionRef = join(home, 'shared.jsonl')
  await mkdir(projectRef)
  await writeFile(sessionRef, '{}\n')
  const sourceKinds = ['claude-code', 'codex']
  const roots = Object.fromEntries(sourceKinds.map(kind => [kind, join(home, kind)]))
  const service = new ConversationImportService({
    dshHome: home, claudeRootDir: roots['claude-code'], codexRootDir: roots.codex, currentWorkspaceDir: projectRef,
  })
  for (const kind of sourceKinds) {
    service.discovery.registerAdapter({
      id: kind,
      resolveRootDir: () => roots[kind],
      probe: async ({ rootDir }) => ({ available: true, rootDir }),
      discoverProjects: async () => [{ projectRef, displayName: 'Workspace', originalCwd: projectRef }],
      discoverSessions: async () => [{ sessionRef, title: `${kind} session` }],
      fingerprint: async () => `fixture:${kind}`,
    })
  }

  const selection = { sourceKind: 'codex', rootDir: roots.codex, projectRef }
  const scoped = await service.createBatchPreviewPlan({ projectRefs: [selection] })
  assert.deepEqual(scoped.projects.map(project => project.sourceKind), ['codex'])
  const scan = await service.discoverAll()
  const codex = scan.projects.find(project => project.sourceKind === 'codex')
  assert.equal(codex.projectKey, scoped.projects[0].projectKey)
  assert.equal(new Set(scan.projects.map(project => project.projectKey)).size, 2)

  for (const request of [
    { projectRefs: [codex.projectKey] },
    { projectRefs: [{ sourceKind: 'codex', projectRef }] },
    { projectRefs: [{ sourceKind: 'codex', sourceRootDir: roots.codex, projectRef }] },
    { projectRefs: [{ ...selection, rootDir: `${roots.codex}/./` }] },
    { sessionRefs: [{ sourceKind: 'codex', sessionRef }] },
    { sessionRefs: [`codex\u001f${sessionRef}`] },
    { sessionRefs: [{ projectKey: codex.projectKey, sessionRef }] },
    { sessionRefs: [JSON.stringify([codex.projectKey, sessionRef])] },
  ]) {
    const preview = await service.createBatchPreviewPlan(request)
    assert.deepEqual(preview.projects.map(project => project.projectKey), [codex.projectKey])
  }
  const stale = await service.createBatchPreviewPlan({ projectRefs: [{ ...selection, rootDir: roots['claude-code'] }] })
  assert.equal(stale.canImport, false)
  for (const request of [{ projectRefs: [projectRef] }, { sessionRefs: [sessionRef] }]) {
    const byPath = await service.createBatchPreviewPlan(request)
    assert.deepEqual(byPath.projects.map(project => project.sourceKind).sort(), sourceKinds)
  }

  await service.ledger.recordImport({
    sourceKind: 'codex', sourceSessionId: 'shared', sourceFingerprint: 'cached:codex',
    targetSessionId: 'prior-import', projectPath: projectRef,
  })
  const adapter = service.discovery.getAdapter('codex')
  t.mock.method(adapter, 'discoverSessions', async () => [{ sessionRef, title: 'Codex session', fingerprint: 'cached:codex' }])
  const changed = await service.createBatchPreviewPlan({ projectRefs: [codex.projectKey] })
  assert.equal(changed.totalSessions, 1)
  assert.equal(changed.alreadyImportedCount, 0, 'a cached inventory fingerprint cannot prove a prior import is reusable')

  const claude = service.discovery.getAdapter('claude-code')
  const readOtherSource = t.mock.method(claude, 'discoverProjects')
  const chosenClaudeRoot = join(home, 'new-claude')
  await service.createBatchPreviewPlan({ sourceKind: 'codex', sourceRoots: { 'claude-code': chosenClaudeRoot } })
  assert.equal(service.getSourceRoots()['claude-code'], chosenClaudeRoot)
  assert.equal(readOtherSource.mock.callCount(), 0)
})

async function assertSameDirectory(actual, expected) {
  assert.equal(typeof actual, 'string')
  const [actualStats, expectedStats] = await Promise.all([
    stat(actual),
    stat(expected),
  ])
  assert.equal(actualStats.isDirectory(), true)
  assert.equal(expectedStats.isDirectory(), true)
  // Windows may expose the same temporary directory through its long name
  // or its 8.3 alias. Compare the filesystem identity, not the spelling.
  assert.equal(actualStats.dev, expectedStats.dev)
  assert.equal(actualStats.ino, expectedStats.ino)
}
