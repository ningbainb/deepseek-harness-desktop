import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ConversationImportService } from '../src/conversation-import/service.mjs'
import { STAR_PROMPT_VERSION } from '../src/star-prompt.mjs'
import { createImportProviderProbe } from './conversation-import-provider-fixture.mjs'
import { dismissFirstRunModelChooserWhenShown } from './dock-settings-fixture.mjs'
import { closeIsolatedElectron, ownedProcessIds, ownedProcessesStopped } from './electron-cleanup-fixture.mjs'
import { reopenNativeSession } from './native-session-navigation-fixture.mjs'
import { seedPrimaryRuntimePermissionForTest } from './primary-runtime-permission-fixture.mjs'
import { rpc } from './runtime-rpc-fixture.mjs'

const appDir = fileURLToPath(new URL('../', import.meta.url))
const fixtureOnly = process.argv.includes('--check-fixtures')
const parent = await realpath(tmpdir())
const root = await realpath(await mkdtemp(join(parent, 'dsh-session-import-restart-')))
const home = join(root, 'runtime-home'), userData = join(root, 'desktop-data'), workspace = join(root, 'project')
const profile = join(root, 'account'), claude = join(profile, '.claude'), codex = join(profile, '.codex')
const scratch = join(root, 'temp'), stamp = new Date().toISOString()
const date = stamp.slice(0, 10), id = randomUUID()
const cases = [
  { kind: 'claude-code', path: join(claude, 'projects', 'fixture-project', id + '.jsonl'),
    user: 'Claude import user ' + id, assistant: 'Claude import assistant ' + id },
  { kind: 'codex', path: join(codex, 'sessions', ...date.split('-'), 'rollout-' + date + '-' + id + '.jsonl'),
    user: 'Codex import user ' + id, assistant: 'Codex import assistant ' + id },
]

function within(directory, path) {
  const difference = relative(directory, path)
  return difference !== '' && difference !== '..' && !difference.startsWith('..' + sep) && !isAbsolute(difference)
}
async function seed() {
  await Promise.all([home, userData, workspace, scratch, ...cases.map(item => dirname(item.path)),
    ...['AppData/Local', 'AppData/Roaming', '.config', '.cache', '.local/share'].map(item => join(profile, item))]
    .map(path => mkdir(path, { recursive: true })))
  for (const item of cases) {
    const rows = item.kind === 'claude-code'
      ? [['user', item.user], ['assistant', item.assistant]].map(([role, text]) => ({
          type: role, uuid: randomUUID(), cwd: workspace, sessionId: id, timestamp: stamp,
          message: { role, content: [{ type: 'text', text }] },
        }))
      : [{ type: 'session_meta', timestamp: stamp, payload: { id, cwd: workspace, timestamp: stamp } },
          ...[['user', item.user], ['assistant', item.assistant]].map(([role, text]) => ({
            type: 'response_item', timestamp: stamp, payload: { id: randomUUID(), type: 'message', role,
              content: [{ type: role === 'user' ? 'input_text' : 'output_text', text }] },
          }))]
    await writeFile(item.path, rows.map(row => JSON.stringify(row)).join('\n') + '\n', { flag: 'wx' })
  }
  await writeFile(join(userData, 'star-prompt-state.json'), JSON.stringify({ schemaVersion: 1, shownVersions: [STAR_PROMPT_VERSION] }))
  await seedPrimaryRuntimePermissionForTest({ userData })
}

function discoveredSource(scan, item) {
  const rows = scan.projects.filter(project => project.sourceKind === item.kind).flatMap(project => project.sessions)
  assert.equal(rows.length, 1, 'isolated scan must discover exactly one ' + item.kind + ' session')
  assert.equal(resolve(rows[0].sessionRef), resolve(item.path))
  return { sourceKind: item.kind, sessionRef: rows[0].sessionRef, manualProjectCwd: workspace }
}

function environment() {
  // Only system/tool lookup variables carry across. Redirect all profile, cache and source lookups.
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    /^(?:PATH|PATHEXT|SYSTEMROOT|WINDIR|COMSPEC|SYSTEMDRIVE|PROCESSOR_ARCHITECTURE|NUMBER_OF_PROCESSORS|LANG|LC_ALL)$/iu.test(key)))
  return { ...env, HOME: profile, USERPROFILE: profile, HOMEDRIVE: parse(profile).root.replace(/[\\/]$/u, ''),
    HOMEPATH: profile.slice(parse(profile).root.length - 1), APPDATA: join(profile, 'AppData/Roaming'),
    LOCALAPPDATA: join(profile, 'AppData/Local'), XDG_CONFIG_HOME: join(profile, '.config'),
    XDG_CACHE_HOME: join(profile, '.cache'), XDG_DATA_HOME: join(profile, '.local/share'),
    TMP: scratch, TEMP: scratch, TMPDIR: scratch, CLAUDE_CONFIG_DIR: claude, CODEX_HOME: codex,
    DSH_HOME: home, DSH_DESKTOP_USER_DATA: userData, DSH_AGENTS_HOME: join(profile, '.agents'),
    DSH_DESKTOP_DISABLE_UPDATES: '1', DSH_DESKTOP_DISABLE_PROTOCOL_REGISTRATION: '1', DSH_TELEMETRY_DISABLED: '1',
    DSH_IMPORT_FIXTURE_KEY: 'unused-synthetic-key' }
}

let app, server, probe, phase = 'seed', ok = false
async function launch() {
  const [{ default: executablePath }, { _electron }] = await Promise.all([import('electron'), import('playwright')])
  app = await _electron.launch({ executablePath, args: [join(appDir, 'src/main.mjs')], cwd: appDir, env: environment(), timeout: 180_000 })
  const page = await app.firstWindow()
  await page.waitForURL(/^dsh-runtime:\/\/app\//u, { timeout: 150_000 })
  await dismissFirstRunModelChooserWhenShown(page)
  // The renderer can only reach the real import IPC after main-process startup.
  await page.waitForFunction(() => typeof window.dshDesktop?.confirmConversationImport === 'function')
  return page
}
async function close() {
  const owned = await ownedProcessIds(app.process().pid)
  await closeIsolatedElectron(app)
  app = undefined
  const deadline = Date.now() + 60_000
  while (!await ownedProcessesStopped(owned)) {
    if (Date.now() >= deadline) throw new Error('The previous Electron/Runtime process tree did not exit.')
    await new Promise(done => setTimeout(done, 200))
  }
}

async function verifyHandoffRetry(page) {
  const sourceProject = join(root, 'moved-retry-project')
  const targetProject = join(root, 'selected-retry-workspace')
  await mkdir(targetProject)
  const target = await realpath(targetProject)
  const writeCase = (name, message, cwd = sourceProject) => writeFile(join(codex, 'sessions', name + '.jsonl'), [
    { type: 'session_meta', payload: { cwd } },
    { type: 'event_msg', payload: { type: 'user_message', message } },
  ].map(row => JSON.stringify(row)).join('\n'))
  await writeCase('retry-unchanged', 'Unchanged fixture message')
  await writeCase('retry-updated', 'Fixture message before confirmation')
  const sharedProject = join(claude, 'projects', 'shared-source-path')
  await mkdir(sharedProject)
  await writeFile(join(sharedProject, 'shared-claude.jsonl'),
    JSON.stringify({ cwd: sharedProject, role: 'user', content: 'Claude fixture from the shared path' }) + '\n')
  await writeCase('shared-codex', 'Codex fixture from the shared path', sharedProject)
  await app.evaluate(({ dialog }, folder) => {
    globalThis.importFixtureDirectoryPicker = { original: dialog.showOpenDialog, calls: 0 }
    dialog.showOpenDialog = async () => {
      globalThis.importFixtureDirectoryPicker.calls++
      return { canceled: false, filePaths: [folder] }
    }
  }, target)
  try {
    const [handoff] = await Promise.all([
      app.waitForEvent('window', { timeout: 20_000 }),
      page.evaluate(() => window.dshDesktop.openConversationImport()),
    ])
    await handoff.waitForURL(/handoff\.html(?:\?|$)/u, { timeout: 20_000 })
    const filter = handoff.locator('#project-select')
    const groups = handoff.locator('.project-group')
    const sharedOptions = filter.locator('option').filter({ hasText: 'shared-source-path' })
    await sharedOptions.nth(1).waitFor({ state: 'attached', timeout: 20_000 })
    const values = await sharedOptions.evaluateAll(options => options.map(option => [option.textContent, option.value]))
    assert.equal(new Set(values.map(([, value]) => value)).size, 2, 'the same path in two sources needs two filter values')
    for (const [label, value] of values) {
      await filter.selectOption(value)
      assert.equal(await groups.count(), 1)
      assert.ok((await groups.locator('.project-title-main').textContent()).startsWith(label.split(' (')[0]))
    }
    const codexOption = values.find(([label]) => label.startsWith('[Codex]'))
    await filter.selectOption(codexOption[1])
    const confirmScoped = handoff.waitForEvent('dialog', { timeout: 20_000 })
    const startScoped = groups.getByRole('button', { name: '导入此工作区' }).click({ timeout: 20_000 })
    const scopedDialog = await confirmScoped
    assert.match(scopedDialog.message(), /将导入 1 个会话/u)
    await scopedDialog.dismiss()
    await startScoped
    await filter.selectOption('all')
    const group = handoff.locator('.project-group').filter({ hasText: 'moved-retry-project' })
    const confirmFirst = handoff.waitForEvent('dialog', { timeout: 20_000 })
    const start = group.getByRole('button', { name: '导入此工作区' }).click({ timeout: 20_000 })
    const firstDialog = await confirmFirst
    assert.match(firstDialog.message(), /将导入 2 个会话/u)
    assert.ok(firstDialog.message().includes(target))
    await writeCase('retry-updated', 'Fixture message changed before confirmation')
    await writeCase('retry-unselected', 'Fixture message added after preview')
    await firstDialog.accept()
    await start
    const retry = handoff.getByRole('button', { name: '重试失败会话' })
    await retry.waitFor({ timeout: 30_000 })
    await handoff.getByText('批量导入完成：成功 1，失败 1', { exact: true }).waitFor({ timeout: 15_000 })
    await handoff.locator('#rescan-btn').click()
    await group.getByText('3 会话', { exact: true }).waitFor({ timeout: 15_000 })

    let retryDialogs = 0
    handoff.on('dialog', dialog => {
      if (++retryDialogs > 1) void dialog.dismiss()
    })
    const confirmRetry = handoff.waitForEvent('dialog', { timeout: 20_000 })
    await retry.evaluate(button => { button.click(); button.click() })
    const retryDialog = await confirmRetry
    assert.match(retryDialog.message(), /将导入 1 个会话/u)
    assert.ok(retryDialog.message().includes(target), 'retry must keep the selected target')
    const closed = handoff.waitForEvent('close', { timeout: 30_000 })
    await retryDialog.accept()
    await closed
    assert.equal(retryDialogs, 1, 'duplicate clicks must share a single retry preview')
  } finally {
    const calls = await app.evaluate(({ dialog }) => {
      const fixture = globalThis.importFixtureDirectoryPicker
      dialog.showOpenDialog = fixture.original
      delete globalThis.importFixtureDirectoryPicker
      return fixture.calls
    })
    assert.equal(calls, 1, 'the selected directory should only be requested once')
  }
}

async function verifyHandoffSearchScope(page) {
  const sharedRoot = join(claude, 'projects', 'sessions')
  const transcript = join(sharedRoot, 'shared-session.jsonl')
  const needle = 'scoped-deep-fixture-match'
  await mkdir(sharedRoot)
  const rows = [
    { type: 'session_meta', payload: { cwd: sharedRoot } },
    { type: 'event_msg', payload: { type: 'user_message', message: 'Codex shared transcript preview' } },
    { cwd: sharedRoot, role: 'user', content: 'Claude shared transcript preview' },
    { role: 'assistant', content: needle },
  ]
  await writeFile(transcript, rows.map(row => JSON.stringify(row)).join('\n'))
  const setCodexRoot = rootDir => page.evaluate(root => window.dshDesktop.previewConversationImportBatch({
    sourceKind: 'codex', sourceRoots: { codex: root },
  }), rootDir)
  await setCodexRoot(sharedRoot)
  const [handoff] = await Promise.all([
    app.waitForEvent('window', { timeout: 20_000 }),
    page.evaluate(() => window.dshDesktop.openConversationImport()),
  ])
  await handoff.waitForURL(/handoff\.html(?:\?|$)/u, { timeout: 20_000 })
  try {
    const claudeRow = handoff.locator('.session-item').filter({ hasText: 'Claude shared transcript preview' })
    const codexRow = handoff.locator('.session-item').filter({ hasText: 'Codex shared transcript preview' })
    await codexRow.waitFor({ timeout: 20_000 })
    await claudeRow.click()
    assert.equal(await handoff.locator('.session-item.selected').count(), 1, 'selection must keep its source')

    // The open handoff window still shows the original scan after the root changes in the main window.
    await setCodexRoot(codex)
    assert.deepEqual(await page.evaluate(query => window.dshDesktop.searchConversationContent(query), needle), [transcript])
    await handoff.locator('#search-input').fill(needle)
    await claudeRow.waitFor({ timeout: 20_000 })
    assert.equal(await handoff.locator('.session-item').count(), 1)
    assert.equal(await codexRow.count(), 0)
  } finally {
    await handoff.close()
  }
}

try {
  await seed()
  if (fixtureOnly) {
    const service = new ConversationImportService({ dshHome: home, currentWorkspaceDir: workspace, allowedRoots: [profile],
      claudeRootDir: claude, codexRootDir: codex })
    const scan = await service.discoverAll()
    for (const item of cases) {
      const options = discoveredSource(scan, item)
      const preview = await service.createPreviewPlan(options)
      assert.equal(preview.canImport, true)
      assert.equal(preview.messageCount, 2)
      const parsed = await service.discovery.getAdapter(item.kind).readConversation(item.path)
      assert.deepEqual(parsed.messages.map(message => message.role), ['user', 'assistant'])
      for (const expected of [item.user, item.assistant]) assert.ok(JSON.stringify(parsed.messages).includes(expected))
    }
  } else {
    probe = createImportProviderProbe(() => phase, cases.flatMap(item => [item.user, item.assistant]),
      { classify: process.argv.includes('--classify-provider') })
    server = probe.server
    await new Promise((ready, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', ready) })
    await writeFile(join(home, 'settings.yaml'), JSON.stringify({
      'agent-default-model': { provider: 'import-fixture', model: 'offline' },
      'llm-deepseek': { baseURL: 'http://127.0.0.1:' + server.address().port, apiKeyEnv: 'DSH_IMPORT_FIXTURE_KEY' },
      'llm-pi-ai': { providers: { 'import-fixture': { baseURL: 'http://127.0.0.1:' + server.address().port,
        apiKeyEnv: 'DSH_IMPORT_FIXTURE_KEY', api: 'openai-completions', models: [{ id: 'offline', name: 'Offline Fixture', input: ['text'] }] } } },
    }))
    phase = 'first launch'
    let page = await launch()
    phase = 'scan sources'
    const scan = await page.evaluate(() => window.dshDesktop.scanConversationSources())
    for (const item of cases) {
      phase = 'preview ' + item.kind
      const options = discoveredSource(scan, item)
      const plan = await page.evaluate(input => window.dshDesktop.previewConversationImport(input), options)
      assert.equal(plan.canImport, true)
      assert.equal(plan.alreadyImported, false)
      assert.equal(plan.messageCount, 2)
      phase = 'confirm ' + item.kind
      const result = await page.evaluate(planId => window.dshDesktop.confirmConversationImport(planId), plan.planId)
      assert.equal(result.ok, true)
      assert.ok(result.sessionId && result.workspaceId)
      assert.equal(resolve(result.projectPath), resolve(workspace))
      item.sessionId = result.sessionId
      item.workspaceId = result.workspaceId
      item.importId = result.importId
      assert.ok(item.importId)
      assert.notEqual(result.reused, true)
    }
    assert.notEqual(cases[0].sessionId, cases[1].sessionId)
    phase = 'exit first process'
    await close()
    phase = 'relaunch same profile'
    page = await launch()
    for (const item of cases) {
      phase = 'restore ' + item.kind
      await reopenNativeSession({ page, sessionId: item.sessionId, workspaceId: item.workspaceId,
        listSessions: () => rpc(page, 'session.list', {}), timeoutMs: 60_000 })
      const chat = page.locator('[data-conversation-content][data-conversation-session=' + JSON.stringify(item.sessionId) + ']')
      for (const expected of [item.user, item.assistant]) {
        await chat.getByText(expected, { exact: true }).first().waitFor({ state: 'visible', timeout: 60_000 })
      }
      const other = cases.find(candidate => candidate !== item)
      assert.equal(await chat.getByText(other.user, { exact: true }).count(), 0)
    }
    phase = 'replay unchanged sources after restart'
    const ids = async () => (await rpc(page, 'session.list', {})).items.map(row => row.id ?? row.sessionId).sort()
    const beforeReplay = await ids()
    const secondScan = await page.evaluate(() => window.dshDesktop.scanConversationSources())
    for (const item of cases) {
      const options = discoveredSource(secondScan, item)
      const preview = await page.evaluate(input => window.dshDesktop.previewConversationImport(input), options)
      assert.equal(preview.canImport, true)
      assert.equal(preview.alreadyImported, true)
      assert.equal(preview.reusableSessionId, item.sessionId)
      const reused = await page.evaluate(planId => window.dshDesktop.confirmConversationImport(planId), preview.planId)
      assert.equal(reused.ok, true)
      assert.equal(reused.reused, true)
      assert.equal(reused.importId, item.importId)
      assert.equal(reused.sessionId, item.sessionId)
      assert.equal(reused.workspaceId, item.workspaceId)
    }
    assert.deepEqual(await ids(), beforeReplay, 'replaying import must not add or replace a session')
    phase = 'confirm the same batch twice'
    const manualMappings = Object.fromEntries(secondScan.projects.map(project => [project.projectRef, workspace]))
    const batch = await page.evaluate(options => window.dshDesktop.previewConversationImportBatch(options), {
      sessionRefs: cases.map(item => item.path),
      manualMappings,
    })
    assert.equal(batch.totalSessions, cases.length)
    assert.equal(batch.alreadyImportedCount, cases.length)
    const [batchResult, repeatedResult] = await page.evaluate(planId => Promise.all([
      window.dshDesktop.confirmConversationImportBatch(planId),
      window.dshDesktop.confirmConversationImportBatch(planId),
    ]), batch.planId)
    assert.deepEqual(repeatedResult, batchResult)
    assert.equal(batchResult.failedCount, 0, batchResult.results.filter(item => !item.ok).map(item => item.error).join('\n'))
    assert.equal(batchResult.reusedCount, cases.length)
    assert.deepEqual(await ids(), beforeReplay, 'confirming the same batch twice must preserve the original sessions')
    phase = 'retry the failed conversation from the handoff window'
    await verifyHandoffRetry(page)
    const afterHandoff = await ids()
    assert.equal(afterHandoff.length, beforeReplay.length + 2)
    assert.ok(beforeReplay.every(sessionId => afterHandoff.includes(sessionId)))
    phase = 'search two sources that scanned the same transcript'
    await verifyHandoffSearchScope(page)
    phase = 'exit second process'
    await close()
    await new Promise(done => server.close(done))
    probe.assertNoUnexpectedRequests()
  }
  ok = true
  console.log(JSON.stringify({ passed: true, mode: fixtureOnly ? 'fixture-preflight' : 'source-electron-restart', sources: cases.map(item => item.kind) }))
} catch (error) {
  console.error('Import restart check failed during ' + phase + '. Synthetic profile retained at ' + root)
  throw error
} finally {
  try { if (app) await close() } finally {
    if (server?.listening) await new Promise(done => server.close(done))
    if (probe) console.log(JSON.stringify({ providerRequests: probe.records }))
    if (ok && within(parent, root) && await realpath(root) === root) await rm(root, { recursive: true, force: true })
  }
}
