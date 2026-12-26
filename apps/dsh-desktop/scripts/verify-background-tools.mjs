import assert from 'node:assert/strict'
import { glob, lstat, mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as delay } from 'node:timers/promises'
import electronPath from 'electron'
import { _electron as electron } from 'playwright'
import { STAR_PROMPT_VERSION } from '../src/star-prompt.mjs'
import { createFixtureWorkspace } from './agent-workspace-navigation-fixture.mjs'
import { waitForAsyncPageFunction } from './async-page-predicate.mjs'
import { writeFixtureCompletion } from './chat-completion-fixture.mjs'
import { dismissFirstRunModelChooserWhenShown, useChineseFixtureLocale } from './dock-settings-fixture.mjs'
import { closeIsolatedElectron } from './electron-cleanup-fixture.mjs'
import { navigateNativeBrowserSession } from './native-browser-session-fixture.mjs'
import { openNativeSettings } from './native-settings-fixture.mjs'
import { seedPrimaryRuntimePermissionForTest } from './primary-runtime-permission-fixture.mjs'
import { rpc } from './runtime-rpc-fixture.mjs'

const root = await realpath(await mkdtemp(join(await realpath(tmpdir()), 'dsh-background-tools-e2e-')))
const appDir = join(import.meta.dirname, '..')
const home = join(root, 'dsh-home')
const userData = join(root, 'user-data')
const userHome = join(root, 'user-home')
const appData = join(root, 'app-data')
const localAppData = join(root, 'local-app-data')
const workspace = join(root, 'workspace')
const incoming = join(workspace, 'incoming')
const archive = join(workspace, 'archive')
const restoredIncoming = join(workspace, 'restored-incoming')
const provider = 'background-tools-fixture'
const fixtureKey = 'synthetic-background-tools-key'
const routineTool = 'schedule_personal_routine'
const folderTool = 'watcher_folder_rule'
const webTool = 'watcher_webpage_rule'
const routine = { title: 'Fixture daily summary', prompt: 'Write a short synthetic morning summary.', time: '', timezone: 'UTC' }
const routineUsage = { prompt_tokens: 11, completion_tokens: 6, total_tokens: 17 }
const folders = { action: 'create', source: 'incoming', archive: 'archive' }
const web = { action: 'create', url: 'https://example.invalid/status', intervalMinutes: 60 }
const blocked = /rejected|denied|not approved/u
const verifyAutomationGrowth = process.argv.includes('--verify-growth-automation')
const verifyRoutineExecution = verifyAutomationGrowth || process.argv.includes('--verify-routine-execution')
const checks = new Set()
const fixtureFailure = Promise.withResolvers()
let app, page, attempt, routineId, folderId, webpageId
let routineRequests = 0
let routineTitleRequests = 0

const attempts = [
  { id: 'routine-deny', tool: routineTool, args: routine, choice: '拒绝', approval: /每日后台例行任务|daily background routine/u },
  { id: 'routine-create', tool: routineTool, args: routine, choice: '允许一次', approval: /每日后台例行任务|daily background routine/u },
  { id: 'folder-create', tool: folderTool, args: folders, choice: '允许一次', approval: /自动归档|Archive new files/u, details: [incoming, archive] },
  { id: 'web-deny', tool: webTool, args: web, choice: '拒绝', approval: /本地保存文本变更记录|text change history locally/u, details: [web.url, '60'] },
  { id: 'web-empty', tool: webTool, args: { action: 'list' } },
  { id: 'web-create', tool: webTool, args: web, choice: '允许一次', approval: /本地保存文本变更记录|text change history locally/u, details: [web.url, '60'] },
  { id: 'web-list', tool: webTool, args: { action: 'list' } },
  { id: 'folder-collision', tool: folderTool, args: { action: 'list' } },
]

function send(res, delta, finish, usage) {
  writeFixtureCompletion(res, { id: provider, model: provider }, delta, finish, usage)
}

function verifyResult(id, text) {
  if (id === 'routine-deny' || id === 'web-deny') { assert.match(text, blocked); return }
  const result = JSON.parse(text)
  if (id === 'routine-create') {
    assert.match(result.taskId, /^[0-9a-f-]{36}$/u)
    assert.equal(result.timezone, 'UTC')
    assert.ok(result.nextRunAt > Date.now() && result.nextRunAt <= Date.now() + 16 * 60_000)
    routineId = result.taskId
  } else if (id === 'folder-create' || id === 'folder-collision') {
    assert.equal(result.rules.length, 1)
    const [rule] = result.rules
    assert.equal(rule.source, 'incoming')
    assert.equal(rule.archive, 'archive')
    if (id === 'folder-create') folderId = rule.id
    else {
      assert.equal(rule.id, folderId)
      assert.match(rule.problem, /archive name already exists/u)
    }
  } else if (id === 'web-empty') assert.deepEqual(result.rules, [])
  else {
    const item = id === 'web-create' ? result.rule : result.rules[0]
    if (id === 'web-create') webpageId = item.id
    else assert.equal(result.rules.length, 1)
    assert.equal(item.id, webpageId)
    assert.equal(item.url, web.url)
    assert.equal(item.intervalMinutes, web.intervalMinutes)
    assert.equal(item.baselineReady, false)
  }
}

const server = createServer(async (req, res) => {
  try {
    if (req.method !== 'POST' || req.url !== '/v1/chat/completions') { res.writeHead(404).end(); return }
    assert.equal(req.headers.authorization, 'Bearer ' + fixtureKey)
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const body = JSON.parse(Buffer.concat(chunks).toString())
    const tools = body.tools?.map(entry => entry.function?.name) ?? []
    if (verifyRoutineExecution && body.messages.some(message => message.role === 'user'
      && JSON.stringify(message.content).includes(routine.prompt))) {
      assert.deepEqual(tools, [], 'the approved personal routine must run without tools')
      if (body.messages.some(message => message.role === 'user'
        && JSON.stringify(message.content).includes('Generate the session title from this JSON array of human messages:'))) {
        routineTitleRequests += 1
        return send(res, { role: 'assistant', content: 'Routine fixture title' }, 'stop')
      }
      routineRequests += 1
      return send(res, { role: 'assistant', content: 'Verified scheduled routine output.' }, 'stop', routineUsage)
    }
    const triggered = attempt && tools.length && body.messages.some(message => message.role === 'user'
      && JSON.stringify(message.content).includes('Run the fixture check ' + attempt.id))
    if (!triggered) return send(res, { role: 'assistant', content: 'Test provider ready.' }, 'stop')
    for (const name of [routineTool, folderTool, webTool]) assert.ok(tools.includes(name), name + ' must be mounted in the live local owner session')
    const callId = 'call-' + attempt.id
    const result = body.messages.find(message => message.role === 'tool' && message.tool_call_id === callId)
    if (!result) return send(res, {
      role: 'assistant',
      tool_calls: [{ index: 0, id: callId, type: 'function', function: { name: attempt.tool, arguments: JSON.stringify(attempt.args) } }],
    }, 'tool_calls')
    verifyResult(attempt.id, typeof result.content === 'string' ? result.content : result.content.map(part => part.text ?? '').join(''))
    checks.add(attempt.id)
    send(res, { role: 'assistant', content: 'Verified ' + attempt.id + '.' }, 'stop')
  } catch (error) {
    fixtureFailure.resolve(error)
    if (!res.headersSent) res.writeHead(500)
    res.end()
  }
})

function watch(action) {
  return Promise.race([action, fixtureFailure.promise.then(error => { throw error })])
}

async function ledgerTask() {
  const result = await page.evaluate(async taskTitle => {
    const res = await fetch('/api/dsh-task-board/v3')
    return { status: res.status, tasks: res.ok ? (await res.json()).tasks.filter(task => task.title === taskTitle) : [] }
  }, routine.title)
  assert.equal(result.status, 200)
  return result.tasks
}

function sharedRequestAllowance() {
  return page.evaluate(async () => {
    const response = await fetch('/api/dsh-task-board/v3/skill-evaluations?name=fixture-allowance&version=1')
    if (!response.ok) throw new Error('Model request allowance read failed: ' + response.status)
    return (await response.json()).budget
  })
}

async function changeTaskReviewMode(mode) {
  return page.evaluate(async mode => {
    const path = '/api/dsh-task-board/v3/review-stats'
    const current = await fetch(path, { cache: 'no-store' })
    if (!current.ok) throw new Error('Task review settings read failed: ' + current.status)
    const before = await current.json()
    const updated = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode, revision: before.revision }) })
    if (!updated.ok) throw new Error('Task review settings update failed: ' + updated.status)
    const after = await updated.json()
    return { before: before.mode, after: after.mode }
  }, mode)
}

function readAutomationGrowth(period) {
  return page.evaluate(async period => {
    const response = await fetch('/api/dsh-task-board/v3/growth-report?period=' + period, { cache: 'no-store' })
    if (!response.ok) throw new Error('Growth report read failed: ' + response.status)
    return (await response.json()).automation
  }, period)
}

async function verifyAutomationGrowthReport(scheduledRoutine) {
  const expected = { succeeded: 1, failed: 0 }
  assert.deepEqual(await readAutomationGrowth('day'), expected)
  assert.deepEqual(await readAutomationGrowth('week'), expected)

  const settings = await openNativeSettings(page)
  await settings.locator(':scope > nav').getByRole('button', { name: '个人偏好', exact: true }).click()
  const growth = settings.locator('[data-dsh-native-settings="personal"] [data-dsh-local-growth]')
  await growth.locator(':scope > summary').press('Enter')
  const report = growth.locator('[data-dsh-growth-report]')
  await report.locator(':scope > summary').press('Enter')
  const body = report.locator('[data-dsh-growth-report-content]')
  await body.getByText('已核验的后台定时执行', { exact: true }).waitFor({ state: 'visible' })
  await body.getByText('执行成功', { exact: true }).locator('..').getByText('1', { exact: true }).waitFor({ state: 'visible' })
  await body.getByText('执行失败', { exact: true }).locator('..').getByText('0', { exact: true }).waitFor({ state: 'visible' })
  await page.keyboard.press('Escape')
  await settings.waitFor({ state: 'hidden' })

  assert.deepEqual(await changeTaskReviewMode('paused'), { before: 'active', after: 'paused' })
  assert.deepEqual(await readAutomationGrowth('day'), expected, 'Pausing retains the authorized outcome')
  assert.deepEqual(await changeTaskReviewMode('off'), { before: 'paused', after: 'off' })
  assert.equal(await readAutomationGrowth('day'), undefined, 'Revocation removes the report outcome')
  assert.equal(await readAutomationGrowth('week'), undefined)
  const [routine] = await ledgerTask()
  assert.equal(routine.runs[0].finishedAt, scheduledRoutine.originalCompletionTime, 'Revocation leaves the actual run in the user ledger')
  return { day: expected, week: expected, seenInNativeSettings: true, retainedWhilePaused: true, removedOnRevocation: true }
}

async function verifyRoutineReceipt(task, run) {
  const paths = await Array.fromAsync(glob('profiles/*/state/task-board/tasks-v3.sqlite', { cwd: home }))
  assert.equal(paths.length, 1)
  const db = new DatabaseSync(join(home, paths[0]), { readOnly: true })
  try {
    const rows = db.prepare(`SELECT principal_id AS owner, execution_key AS executionKey, provider, model, outcome, usage
      FROM task_routine_model_requests_v1 WHERE session_id = ?`).all(run.sessionId)
    assert.equal(rows.length, 1)
    const row = rows[0]
    const usage = JSON.parse(row.usage)
    assert.deepEqual({ ...row, usage }, {
      owner: task.personalRoutineOwner, executionKey: run.runId,
      provider, model: provider, outcome: 'completed',
      usage: { inputTokens: 11, outputTokens: 6, totalTokens: 17 },
    })
    return { provider: row.provider, model: row.model, outcome: row.outcome, usage }
  } finally { db.close() }
}

function waitForRoutineState(state, timeout) {
  return watch(waitForAsyncPageFunction(page, async ({ taskId, state }) => {
    const response = await fetch('/api/dsh-task-board/v3')
    if (!response.ok) throw new Error('Scheduled routine ledger read failed: ' + response.status)
    const row = (await response.json()).tasks.find(item => item.id === taskId)
    if (state === 'idle-lease') return row?.schedule?.lease && !row.runs?.length ? row : undefined
    return row?.runs?.some(run => run.finishedAt !== undefined) ? row : undefined
  }, { taskId: routineId, state }, { timeout, polling: 1_000 }))
}

async function verifyScheduledRoutine(initialLease, before) {
  const task = await waitForRoutineState('settled', 180_000)
  assert.equal(task.runs.length, 1, 'the approved slot must produce one run')
  const [run] = task.runs
  assert.equal(run.resultStatus, 'awaiting-review', JSON.stringify(task.schedule.lastFailure ?? run))
  assert.equal(run.runId, task.schedule.lastRunId)
  assert.match(run.sessionId, /^task-board-[a-f0-9]{64}$/u)
  assert.equal(routineRequests, 1)
  assert.equal(routineTitleRequests, 0, 'the approved title must avoid an auxiliary model call')
  const { items } = await rpc(page, 'session/list', {})
  const sessionTitle = items.find(session => session.sessionId === run.sessionId)?.projections?.values?.title
  assert.equal(sessionTitle, routine.title, 'the approved title must be readable from the official session projection')
  const { records } = await rpc(page, 'session/events', { address: { kind: 'session', sessionId: run.sessionId }, maxMessages: 4 })
  const terminal = records.findLast(entry => entry.event?.type === 'turn/end' && entry.event.data.reason.kind === 'completed')?.event
  assert.ok(terminal, 'the official session history must contain the completed scheduled turn')
  const execution = task.executions.find(item => item.sessionId === run.sessionId)
  assert.equal(run.finishedAt, terminal.time, 'the run must retain the original session completion time')
  assert.equal(execution?.finishedAt, terminal.time)
  const after = await sharedRequestAllowance()
  assert.deepEqual(after, { ...before, remaining: before.remaining - 1 },
    'exactly one scheduled model request must reduce the allowance shown to skill evaluations')
  const receipt = await verifyRoutineReceipt(task, run)
  checks.add('routine-executed')
  checks.add('routine-shares-evaluation-allowance')
  checks.add('routine-records-reported-usage')
  return { resultStatus: run.resultStatus, executionRequests: routineRequests, automaticTitleRequests: routineTitleRequests,
    sessionTitle, initialLease, originalCompletionTime: terminal.time, durationMs: terminal.time - run.startedAt,
    sharedRequestAllowance: { before, after }, receipt }
}

async function waitForArchive(source, name, contents) {
  const deadline = Date.now() + 45_000
  const original = join(source, name)
  while (await lstat(original).then(() => true, error => {
    if (error.code !== 'ENOENT') throw error
    return false
  })) {
    assert.ok(Date.now() < deadline, 'The folder watch did not move ' + name)
    await delay(150)
  }
  assert.equal(await readFile(join(archive, name), 'utf8'), contents)
}

async function archiveOutcome() {
  await waitForArchive(incoming, 'after-approval.txt', 'new work item')
  assert.equal(await readFile(join(incoming, 'preexisting.txt'), 'utf8'), 'already here')
  assert.equal(await readFile(join(incoming, 'collision.txt'), 'utf8'), 'new item with existing name')
  assert.equal(await readFile(join(archive, 'collision.txt'), 'utf8'), 'original archive item')
}

async function restoreFolderRule() {
  const files = await Array.fromAsync(glob('profiles/*/state/task-board/folder-watch.json', { cwd: home }))
  assert.equal(files.length, 1)
  const file = join(home, files[0])
  const stored = JSON.parse(await readFile(file, 'utf8'))
  const rule = stored.find(item => item.id === folderId)
  assert.ok(rule)
  const { dev, ino } = await lstat(restoredIncoming, { bigint: true })
  Object.assign(rule, { source: 'restored-incoming', sourceIdentity: `${dev}:${ino}`, ignored: ['keep.txt'] })
  const temp = file + '.restore'
  await writeFile(temp, JSON.stringify(stored))
  await writeFile(join(restoredIncoming, 'keep.txt'), 'excluded by restored rule')
  await writeFile(join(restoredIncoming, 'after-restore.txt'), 'first restored directory item')
  await rename(temp, file)
  await waitForArchive(restoredIncoming, 'after-restore.txt', 'first restored directory item')
  assert.equal(await readFile(join(restoredIncoming, 'keep.txt'), 'utf8'), 'excluded by restored rule')
  assert.equal(await readFile(join(incoming, 'collision.txt'), 'utf8'), 'new item with existing name')
  checks.add('folder-state-restore')
}

try {
  await Promise.all([home, userData, userHome, appData, localAppData, incoming, archive, restoredIncoming].map(path => mkdir(path, { recursive: true })))
  await Promise.all([
    writeFile(join(incoming, 'preexisting.txt'), 'already here'),
    writeFile(join(archive, 'collision.txt'), 'original archive item'),
    writeFile(join(userData, 'desktop-preferences.json'), JSON.stringify({ closeBehavior: 'minimize-to-tray' })),
    writeFile(join(userData, 'star-prompt-state.json'), JSON.stringify({ schemaVersion: 1, shownVersions: [STAR_PROMPT_VERSION] })),
    seedPrimaryRuntimePermissionForTest({ userData }),
  ])
  await new Promise((ready, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', ready) })
  const route = { baseURL: 'http://127.0.0.1:' + server.address().port + '/v1', apiKeyEnv: 'DSH_BACKGROUND_TOOLS_FIXTURE_KEY' }
  await writeFile(join(home, 'settings.yaml'), JSON.stringify({
    'agent-default-model': { provider, model: provider },
    'llm-deepseek': { ...route, baseURL: 'http://127.0.0.1:9/unused' },
    'llm-pi-ai': { providers: { [provider]: { ...route, api: 'openai-completions', displayName: 'Background Tools Test',
      models: [{ id: provider, name: 'Background Tools Test' }] } } },
  }))
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    !/^(?:DSH_|ELECTRON_|DEEPSEEK|OPENAI|ANTHROPIC|CLAUDE|CODEX|OPENCODE|XDG_|HOME|USERPROFILE|APPDATA|LOCALAPPDATA|NODE_OPTIONS$|NODE_PATH$)/iu.test(key)
      && !/(?:API_KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL)/iu.test(key)))
  app = await electron.launch({
    executablePath: electronPath, args: [join(appDir, 'src/main.mjs')], cwd: appDir, timeout: 180_000,
    env: { ...env, HOME: userHome, USERPROFILE: userHome, APPDATA: appData, LOCALAPPDATA: localAppData,
      DSH_HOME: home, DSH_DESKTOP_USER_DATA: userData, DSH_AGENTS_HOME: join(root, 'agents'),
      DSH_DESKTOP_DISABLE_UPDATES: '1', DSH_DESKTOP_DISABLE_PROTOCOL_REGISTRATION: '1', DSH_TELEMETRY_DISABLED: '1',
      DSH_BACKGROUND_TOOLS_FIXTURE_KEY: fixtureKey },
  })
  assert.equal(await realpath(await app.evaluate(() => process.getBuiltinModule('node:os').homedir())), userHome)
  await useChineseFixtureLocale(app)
  page = await app.firstWindow()
  await page.waitForURL(/^dsh-runtime:\/\/app\//u, { timeout: 120_000 })
  await waitForAsyncPageFunction(page, async () => (await window.dshDesktop.getStatus()).background.enabled)
  await dismissFirstRunModelChooserWhenShown(page)
  const initialAllowance = verifyRoutineExecution ? await sharedRequestAllowance() : undefined
  if (initialAllowance) assert.deepEqual(initialAllowance, { limit: 48, remaining: 48, windowMs: 86_400_000 })
  if (verifyAutomationGrowth) {
    assert.deepEqual(await changeTaskReviewMode('active'), { before: 'off', after: 'active' })
    assert.equal(await readAutomationGrowth('day'), undefined, 'Consent alone does not create an outcome')
  }
  const nudge = page.locator('#dsh-extension-dock-nudge button')
  if (await nudge.isVisible()) await nudge.click()
  const workspaceId = await createFixtureWorkspace(page, workspace)
  const { sessionId, agentPreset } = await rpc(page, 'session/create', { workspaceId, agentPreset: 'work-office' })
  assert.equal(agentPreset, 'work-office')
  await rpc(page, 'session/selectModel', { sessionId, provider, model: provider })
  await navigateNativeBrowserSession(await app.browserWindow(page), sessionId)
  const conversation = page.locator('[data-conversation-content][data-conversation-session="' + sessionId + '"]')
  const composer = conversation.locator('[data-composer-card]')
  let initialLease
  for (const check of attempts) {
    attempt = check
    if (check.tool === routineTool) {
      const minutes = verifyRoutineExecution && check.id === 'routine-create' ? 2 : 15
      routine.time = new Date(Date.now() + minutes * 60_000).toISOString().slice(11, 16)
    }
    if (check.id === 'folder-collision') await archiveOutcome()
    await composer.getByRole('textbox').fill('Run the fixture check ' + check.id)
    await composer.locator('button[aria-busy]').click({ timeout: 60_000 })
    if (check.choice) {
      const pending = page.locator('[data-approval-key]').filter({ hasText: check.approval })
      await watch(pending.waitFor({ timeout: 45_000 }))
      if (check.details) {
        const detail = await pending.innerText()
        for (const text of check.details) assert.ok(detail.includes(text), 'Approval must show the exact rule scope')
      }
      if (check.id === 'routine-create') assert.deepEqual(await ledgerTask(), [])
      await pending.getByRole('button', { name: check.choice, exact: true }).click()
    }
    await watch(conversation.getByText('Verified ' + check.id + '.', { exact: true }).waitFor({ timeout: 45_000 }))
    if (check.id === 'routine-deny') assert.deepEqual(await ledgerTask(), [])
    if (check.id === 'routine-create') {
      const stored = await ledgerTask()
      assert.equal(stored.length, 1)
      assert.equal(stored[0].id, routineId)
      assert.equal(stored[0].prompt, routine.prompt)
      assert.equal(stored[0].schedule.timezone, 'UTC')
      assert.equal(stored[0].schedule.enabled, true)
      if (verifyRoutineExecution) {
        const waiting = await waitForRoutineState('idle-lease', 75_000)
        const leaseRenewedAt = waiting.schedule.lease.renewedAt
        assert.ok(leaseRenewedAt > waiting.createdAt, 'the Host changed the lease after task creation')
        assert.equal(waiting.updatedAt, waiting.createdAt, 'a lease-only write does not refresh the task modification time')
        initialLease = { leaseRenewedAt, taskUpdatedAt: waiting.updatedAt }
      }
    }
    if (check.id === 'folder-create') {
      await Promise.all([
        writeFile(join(incoming, 'after-approval.txt'), 'new work item'),
        writeFile(join(incoming, 'collision.txt'), 'new item with existing name'),
      ])
    }
  }
  await restoreFolderRule()
  const scheduledRoutine = verifyRoutineExecution ? await verifyScheduledRoutine(initialLease, initialAllowance) : undefined
  const automationGrowth = verifyAutomationGrowth ? await verifyAutomationGrowthReport(scheduledRoutine) : undefined
  assert.deepEqual([...checks], [...attempts.map(check => check.id), 'folder-state-restore',
    ...(verifyRoutineExecution ? ['routine-executed', 'routine-shares-evaluation-allowance', 'routine-records-reported-usage'] : [])])
  console.log(JSON.stringify({ passed: true, mode: 'source-electron', checks: [...checks], scheduledRoutine, automationGrowth }))
} catch (error) {
  console.error('Background tools fixture stage ' + (attempt?.id ?? 'startup'))
  throw error
} finally {
  try { await closeIsolatedElectron(app) }
  finally {
    server.closeAllConnections()
    await new Promise(resolve => server.close(resolve))
    await rm(root, { recursive: true, force: true, maxRetries: 3 })
  }
}
