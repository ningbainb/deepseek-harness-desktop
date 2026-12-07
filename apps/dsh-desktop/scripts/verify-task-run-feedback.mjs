import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { glob, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import electronPath from 'electron'
import { _electron as electron } from 'playwright'
import { STAR_PROMPT_VERSION } from '../src/star-prompt.mjs'
import { parseSkillFrontmatter } from '../src/extensions/skills.mjs'
import { createFixtureWorkspace } from './agent-workspace-navigation-fixture.mjs'
import { waitForAsyncPageFunction } from './async-page-predicate.mjs'
import { writeFixtureCompletion } from './chat-completion-fixture.mjs'
import { dismissKnownStartupNotices } from './dismiss-onboarding-fixture.mjs'
import { dismissFirstRunModelChooserWhenShown, openDockSetting, openDockTools, useChineseFixtureLocale } from './dock-settings-fixture.mjs'
import { closeIsolatedElectron } from './electron-cleanup-fixture.mjs'
import { navigateNativeBrowserSession } from './native-browser-session-fixture.mjs'
import { seedPrimaryRuntimePermissionForTest } from './primary-runtime-permission-fixture.mjs'
import { rpc } from './runtime-rpc-fixture.mjs'

const root = await realpath(await mkdtemp(join(await realpath(tmpdir()), 'dsh-task-run-feedback-')))
const appDir = join(import.meta.dirname, '..')
const home = join(root, 'dsh-home')
const userData = join(root, 'user-data')
const userHome = join(root, 'user-home')
const appData = join(root, 'app-data')
const localAppData = join(root, 'local-app-data')
const workspace = join(root, 'workspace')
const title = 'Synthetic result review'
const prompt = 'Return the synthetic result for the result-review fixture.'
const provider = 'task-review-fixture'
const key = 'synthetic-task-review-key'
const feedbackPath = '/api/dsh-task-board/v3/run-feedback'
const statsPath = '/api/dsh-task-board/v3/review-stats'
const candidatePath = '/api/dsh-task-board/v3/skill-candidates'
const withDeviceGate = process.argv.includes('--verify-device-gate')
const withRecap = withDeviceGate || process.argv.includes('--local-recap')
const withRepeatedReviews = process.argv.includes('--verify-repeated-reviews')
const rendererErrors = []
let modelTurns = 0
let stage = 'setup'
let app
let fixtureError
const server = createServer(async (request, response) => {
  if (request.method !== 'POST' || request.url !== '/v1/chat/completions') return response.writeHead(404).end()
  try {
    assert.equal(request.headers.authorization, 'Bearer ' + key)
    const chunks = []
    for await (const chunk of request) chunks.push(chunk)
    const body = JSON.parse(Buffer.concat(chunks).toString())
    if (body.tools?.length && body.messages.some(message => message.role === 'user' && JSON.stringify(message.content).includes(prompt))) modelTurns++
    writeFixtureCompletion(response, { id: randomUUID(), model: provider },
      { role: 'assistant', content: 'Synthetic result ready for review.' }, 'stop')
  } catch (error) {
    fixtureError = error
    response.writeHead(400).end()
  }
})

async function setReviewDeviceState(idleState, onBattery) {
  return app.evaluate(({ powerMonitor }, state) => {
    let nativeState
    if (!globalThis.reviewDeviceFixture) {
      try { nativeState = { idle: powerMonitor.getSystemIdleState(15), onBattery: powerMonitor.isOnBatteryPower() } }
      catch { nativeState = { unavailable: true } }
      powerMonitor.isOnBatteryPower = () => {
        const fixture = globalThis.reviewDeviceFixture
        if (fixture.onBattery) fixture.read.resolve('battery')
        return fixture.onBattery
      }
      powerMonitor.getSystemIdleState = seconds => {
        const fixture = globalThis.reviewDeviceFixture
        fixture.read.resolve(`${fixture.idleState}:${seconds}`)
        return fixture.idleState
      }
    }
    globalThis.reviewDeviceFixture = { ...state, read: Promise.withResolvers() }
    return nativeState
  }, { idleState, onBattery })
}

async function expectDeferredReview(page, reason) {
  const decision = await app.evaluate(async () => {
    let timer
    try {
      return await Promise.race([
        globalThis.reviewDeviceFixture.read.promise,
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('No local review device check')), 95_000) }),
      ])
    } finally { clearTimeout(timer) }
  })
  assert.equal(decision, reason)
  const recap = await page.evaluate(async path => {
    const response = await fetch(path)
    if (!response.ok) throw new Error('Task review stats are unavailable')
    return (await response.json()).lastRecap
  }, statsPath)
  assert.equal(recap, undefined)
}

async function launch() {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
    !/^(?:DSH_|ELECTRON_|DEEPSEEK|OPENAI|ANTHROPIC|CLAUDE|CODEX|OPENCODE|XDG_|HOME|USERPROFILE|APPDATA|LOCALAPPDATA|NODE_OPTIONS$|NODE_PATH$)/iu.test(name)
    && !/(?:API_KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL)/iu.test(name)))
  app = await electron.launch({
    executablePath: electronPath, args: [join(appDir, 'src/main.mjs')], cwd: appDir, timeout: 120_000,
    env: { ...env, HOME: userHome, USERPROFILE: userHome, APPDATA: appData, LOCALAPPDATA: localAppData,
      DSH_HOME: home, DSH_DESKTOP_USER_DATA: userData, DSH_AGENTS_HOME: join(root, 'agents'),
      DSH_DESKTOP_DISABLE_UPDATES: '1', DSH_DESKTOP_DISABLE_PROTOCOL_REGISTRATION: '1', DSH_TELEMETRY_DISABLED: '1',
      DSH_TASK_REVIEW_FIXTURE_KEY: key },
  })
  assert.equal(await realpath(await app.evaluate(() => process.getBuiltinModule('node:os').homedir())), userHome)
  await useChineseFixtureLocale(app)
  const page = await app.firstWindow()
  page.on('pageerror', error => rendererErrors.push(error.message))
  page.setDefaultTimeout(30_000)
  await page.waitForURL(/^dsh-runtime:\/\/app\//u, { timeout: 120_000 })
  await dismissFirstRunModelChooserWhenShown(page)
  await dismissKnownStartupNotices(page)
  return page
}

async function showBoard(page) {
  const dock = await openDockTools(app, page)
  const board = page.locator('[data-dsh-taskboard-board]')
  await Promise.all([
    board.waitFor(),
    // The Dock hides when navigation succeeds. The native pointer call can
    // lose its acknowledgement as the window hides, after opening the board.
    dock.locator('#task-board-tool').click({ timeout: 8_000 }).catch(async error => {
      if (error.name !== 'TimeoutError' || !await board.isVisible()) throw error
    }),
  ])
  return board
}

async function verifyGrowthContents(growth, taskStatus, recap, firstPass, durationText) {
  const summary = growth.locator('summary')
  if (await growth.evaluate(element => element.open)) await growth.getByRole('button', { name: '刷新成长概览' }).click()
  else await summary.press('Enter')
  const memory = growth.getByRole('region', { name: '记忆复盘', exact: true })
  await memory.getByRole('status').filter({ hasText: /^已关闭$/u }).waitFor()
  const tasks = growth.getByRole('region', { name: '任务复盘', exact: true })
  await tasks.getByRole('status').filter({ hasText: taskStatus }).waitFor()
  const latest = tasks.getByRole('region', { name: '最近任务复盘', exact: true })
  if (recap) {
    await latest.locator('time').waitFor()
    assert.equal(await latest.locator('time').getAttribute('datetime'), new Date(recap.completedAt).toISOString())
    assert.deepEqual(await latest.locator('dd').allTextContents(), ['0', '1'])
  } else {
    assert.equal(await latest.count(), 0)
    if (firstPass === undefined) assert.equal(await tasks.locator('dl').count(), 0)
  }
  if (firstPass !== undefined) {
    const metric = tasks.locator('dl > div').filter({ hasText: '首次验收通过' })
    await metric.getByText(firstPass, { exact: true }).waitFor()
  }
  const duration = tasks.locator('dl > div').filter({ hasText: '已验收执行的中位耗时' })
  if (durationText !== undefined) await duration.getByText(durationText, { exact: true }).waitFor()
  else if (taskStatus === '已关闭') assert.equal(await duration.count(), 0)
}

async function verifyLocalGrowth(page, taskStatus, recap, firstPass, durationText) {
  const opened = await page.evaluate(() => window.dshDesktop.openExtensionDock())
  assert.equal(opened.opened, true)
  const { dock, settings } = await openDockSetting(app, page, 'personal-prompt')
  const nativeDock = await app.browserWindow(dock)
  await nativeDock.evaluate(window => window.setSize(680, 530))
  await settings.waitForFunction(() => innerWidth < 600, undefined, { polling: 100 })
  const growth = settings.locator('[data-dsh-local-growth]')
  await verifyGrowthContents(growth, taskStatus, recap, firstPass, durationText)
  const layout = await growth.evaluate(element => ({
    width: innerWidth,
    overflow: element.scrollWidth > element.clientWidth,
  }))
  assert.ok(layout.width >= 300 && layout.width < 600 && !layout.overflow)
  if (recap && process.env.DSH_DESKTOP_KEEP_E2E_ARTIFACTS === '1') {
    await settings.screenshot({ path: join(root, 'local-growth-narrow.png') })
  }
  if (recap || firstPass !== undefined) {
    await dock.locator('#dock-search').fill('记忆')
    const personal = page.locator('[data-dsh-native-settings="personal"]')
    await Promise.all([
      personal.waitFor({ timeout: 30_000 }),
      dock.locator('#dock-search-results').getByRole('button', { name: '记忆', exact: true }).click({ timeout: 8_000 }).catch(async error => {
        if (error.name !== 'TimeoutError' || !await personal.isVisible()) throw error
      }),
    ])
    await personal.locator('[data-memory-card]').waitFor()
    const nativeGrowth = personal.locator('[data-dsh-local-growth]')
    await verifyGrowthContents(nativeGrowth, taskStatus, recap, firstPass, durationText)
    if (process.env.DSH_DESKTOP_KEEP_E2E_ARTIFACTS === '1') {
      await nativeGrowth.screenshot({ path: join(root, 'local-growth-native.png') })
    }
    await page.keyboard.press('Escape')
    await personal.waitFor({ state: 'hidden' })
  }
  await nativeDock.evaluate(window => window.hide())
  await page.bringToFront()
  return layout.width
}

async function ledger(page) {
  const result = await page.evaluate(async () => {
    const response = await fetch('/api/dsh-task-board/v3')
    return { status: response.status, value: response.ok ? await response.json() : null }
  })
  assert.equal(result.status, 200)
  return result.value
}

async function postDecision(page, review, button, state, decision, revision) {
  const [response] = await Promise.all([
    page.waitForResponse(item => new URL(item.url()).pathname === feedbackPath && item.request().method() === 'POST'),
    review.getByRole('button', { name: button, exact: true }).click(),
  ])
  assert.equal(response.status(), 200)
  const receipt = await response.json()
  assert.equal(receipt.decision, decision)
  assert.equal(receipt.revision, revision)
  await review.getByRole('status').getByText(state, { exact: true }).waitFor()
  return receipt
}

async function openReviewSettings(board, expectedMode) {
  await board.getByRole('button', { name: '本机任务复盘', exact: true }).click()
  const dialog = board.getByRole('dialog', { name: '本机任务复盘' })
  const mode = dialog.getByRole('combobox', { name: '复盘状态', exact: true })
  await mode.waitFor()
  assert.equal(await mode.inputValue(), expectedMode)
  return { dialog, mode }
}

async function setReviewMode(page, control, mode, revision, accepted, needsWork, expectedRecap) {
  const [response] = await Promise.all([
    page.waitForResponse(item => new URL(item.url()).pathname === statsPath && item.request().method() === 'POST'),
    control.mode.selectOption(mode),
  ])
  assert.equal(response.status(), 200)
  const { lastRecap, hasSkillCandidates, canSaveSkillCandidate, ...settings } = await response.json()
  assert.deepEqual(settings, { mode, revision, accepted, needsWork })
  assert.deepEqual(lastRecap, expectedRecap)
  assert.equal(hasSkillCandidates, true)
  assert.equal(canSaveSkillCandidate, true)
  if (mode !== 'off') {
    await control.dialog.getByText(`验收通过 ${accepted} · 待修改 ${needsWork}`, { exact: true }).waitFor()
  }
  await control.dialog.getByRole('button', { name: '关闭', exact: true }).click()
}

async function prepareSkillDownload(page, filename) {
  const destination = join(root, filename)
  const native = await app.browserWindow(page)
  await native.evaluate((window, { filename, destination }) => {
    globalThis.taskSkillArchiveDownload = new Promise(resolve => {
      const finish = state => { clearTimeout(timeout); resolve(state) }
      const timeout = setTimeout(() => finish('timed-out'), 25_000).unref()
      window.webContents.session.once('will-download', (_event, item) => {
        if (item.getFilename() !== filename) { finish(item.getFilename()); return }
        item.setSavePath(destination)
        item.once('done', (_done, state) => finish(state))
      })
    })
  }, { filename, destination })
  return destination
}

async function readDownloadedSkill(destination, name) {
  assert.equal(await app.evaluate(() => globalThis.taskSkillArchiveDownload), 'completed')
  const utilityRequire = createRequire(createRequire(import.meta.url).resolve('@ningbainb/dsh-utility-kit/package.json'))
  const { unzipSync, strFromU8 } = utilityRequire('fflate')
  const archive = unzipSync(await readFile(destination))
  const expectedPath = name + '/SKILL.md'
  assert.deepEqual(Object.keys(archive), [expectedPath])
  return strFromU8(archive[expectedPath])
}

async function verifySkillDraftArchive(page, candidates) {
  const name = 'fixture-verified-review'
  const description = 'Use for independently reviewed fixture reports'
  const body = '## Steps\nRead the approved report.\n\n## Acceptance\nCheck the two totals.'
  const destination = await prepareSkillDownload(page, name + '-draft.zip')
  await candidates.getByRole('button', { name: '创建技能草案', exact: true }).click()
  const editor = page.getByRole('region', { name: '创建技能草案', exact: true })
  await editor.getByRole('textbox', { name: /^技能名称/u }).fill(name)
  await editor.getByRole('textbox', { name: '触发描述', exact: true }).fill(description)
  const bodyInput = editor.getByRole('textbox', { name: '执行步骤和验收条件', exact: true })
  await bodyInput.fill(body)
  const confirmations = []
  const dismiss = async dialog => {
    confirmations.push([dialog.type(), dialog.message()])
    await dialog.dismiss()
  }
  page.on('dialog', dismiss)
  try {
    await editor.getByRole('button', { name: '关闭', exact: true }).click()
  } finally {
    page.off('dialog', dismiss)
  }
  assert.deepEqual(confirmations, [['confirm', '放弃尚未导出的技能草案？']])
  assert.equal(await bodyInput.inputValue(), body)
  const [response] = await Promise.all([
    page.waitForResponse(reply => new URL(reply.url()).pathname === '/api/dsh-task-board/v3/skill-draft'),
    editor.getByRole('button', { name: '导出草案 ZIP', exact: true }).click(),
  ])
  assert.equal(response.status(), 200)
  const instructions = await readDownloadedSkill(destination, name)
  assert.deepEqual(parseSkillFrontmatter(instructions), { name, description })
  assert.ok(instructions.endsWith(body + '\n') && !instructions.includes(prompt))
  await assert.rejects(readFile(join(home, 'skills', name, 'SKILL.md')), { code: 'ENOENT' })
}

async function verifySkillCandidateVersions(page, dialog, repeats, executions, sessionId) {
  const name = 'fixture-owned-candidate'
  const description = 'Reconcile one report after an approved review'
  const body = '## Steps\nRead the report.\n\n## Acceptance\nVerify its total.'
  const updatedBody = `${body}\nVerify the subtotal independently.`
  const editor = dialog.getByRole('region', { name: '创建技能草案', exact: true })
  const history = dialog.getByRole('region', { name: '技能候选版本', exact: true })
  async function save(reason, version) {
    await editor.getByRole('textbox', { name: '保存候选版本的说明' }).fill(reason)
    const [reply] = await Promise.all([
      page.waitForResponse(item => new URL(item.url()).pathname === candidatePath && item.request().method() === 'POST'),
      editor.getByRole('button', { name: '保存候选版本', exact: true }).click(),
    ])
    assert.equal(reply.status(), 200)
    assert.deepEqual(await reply.json(), { version })
    await dialog.getByRole('status').getByText(`已保存候选版本 v${version}`, { exact: true }).waitFor()
  }
  await repeats.getByRole('button', { name: '创建技能草案', exact: true }).click()
  await editor.getByRole('textbox', { name: /^技能名称/u }).fill(name)
  await editor.getByRole('textbox', { name: '触发描述' }).fill(description)
  const instructions = editor.getByRole('textbox', { name: '执行步骤和验收条件' })
  await instructions.fill(body)
  await save('Record the repeatable checks', 1)
  await history.getByRole('button', { name: `${name} v1`, exact: true }).click()
  await history.getByText('有效验收来源 2', { exact: true }).waitFor()
  await history.getByRole('button', { name: '修订此版本', exact: true }).click()
  assert.equal(await instructions.inputValue(), body)
  await instructions.fill(updatedBody)
  await save('Require the independent subtotal check', 2)
  await history.getByRole('button', { name: `${name} v2`, exact: true }).click()
  await history.getByRole('button', { name: '对照上一版', exact: true }).click()
  const earlier = history.locator('pre[aria-label="SKILL.md v1"]')
  const current = history.locator('pre[aria-label="SKILL.md v2"]')
  assert.ok((await earlier.textContent()).endsWith(body + '\n'))
  const manifest = await current.textContent()
  assert.ok(manifest.endsWith(updatedBody + '\n') && !manifest.includes(prompt))
  assert.deepEqual(parseSkillFrontmatter(manifest), { name, description })
  const detail = await page.evaluate(async url => {
    const reply = await fetch(url)
    if (!reply.ok) throw new Error('Missing skill candidate version')
    return reply.json()
  }, `${candidatePath}?name=${name}&version=2`)
  assert.equal(detail.digest, createHash('sha256').update(manifest).digest('hex'))
  assert.deepEqual(detail.sources.map(source => source.executionId), executions)
  const destination = await prepareSkillDownload(page, `${name}-v2.zip`)
  await history.getByRole('link', { name: '导出草案 ZIP', exact: true }).click()
  assert.equal(await readDownloadedSkill(destination, name), manifest)
  await assert.rejects(readFile(join(home, 'skills', name, 'SKILL.md')), { code: 'ENOENT' })
  const catalog = await rpc(page, 'skills/list', { sessionId })
  assert.ok(Array.isArray(catalog.skills) && catalog.skills.every(skill => skill.name !== name))
  return name
}

async function verifyRepeatedReviews(page, board, completed, task) {
  const closed = await openReviewSettings(board, 'off')
  await setReviewMode(page, closed, 'active', 4, 0, 0)
  const freshExecutions = []
  const durations = []
  let latestSession
  for (let index = 1; index <= 2; index++) {
    await completed().click()
    await board.getByRole('dialog').getByRole('button', { name: '重新执行', exact: true }).click()
    const next = await waitForAsyncPageFunction(page, async ({ taskId, total }) => {
      const response = await fetch('/api/dsh-task-board/v3')
      if (!response.ok) throw new Error('Task Board read failed during rerun')
      const document = await response.json()
      const match = document.tasks.find(item => item.id === taskId)
      const execution = match?.executions.at(-1)
      const evidenceId = match?.runs?.at(-1)?.evidenceId
      return match?.executions.length === total && execution?.result === 'succeeded' && evidenceId
        && document.evidences.some(item => item.evidenceId === evidenceId) ? execution : undefined
    }, { taskId: task.id, total: task.executions.length + index }, { timeout: 45_000, polling: 300 })
    const review = board.getByRole('region', { name: '成果验收' })
    const feedbackReads = []
    const observeFeedback = reply => {
      const url = new URL(reply.url())
      if (url.pathname === feedbackPath && reply.request().method() === 'GET' && url.searchParams.get('taskId') === task.id) {
        feedbackReads.push({ executionId: url.searchParams.get('executionId'), status: reply.status() })
      }
    }
    page.on('response', observeFeedback)
    try {
      await completed().click()
      await review.getByText('待验收', { exact: true }).waitFor()
    } catch (error) {
      const current = await page.evaluate(async ({ path, taskId, executionId }) => {
        const dialog = document.querySelector('[data-dsh-taskboard-board] [role="dialog"]')
        const reply = await fetch(`${path}?${new URLSearchParams({ taskId, executionId })}`, { signal: AbortSignal.timeout(3_000) })
        return { visibleDetail: dialog?.textContent?.trim().slice(0, 2000), status: reply.status, receipt: await reply.json() }
      }, { path: feedbackPath, taskId: task.id, executionId: next.id }).catch(cause => ({ error: cause.message }))
      console.error(JSON.stringify({ generation: index, settledExecution: next, feedbackReads, current }))
      throw error
    } finally { page.off('response', observeFeedback) }
    if (index === 2) await postDecision(page, review, '仍需修改', '待修改', 'needs-work', 1)
    const decision = await postDecision(page, review, '验收通过', '已验收通过', 'accepted', index)
    assert.equal(decision.sessionId, next.sessionId)
    assert.equal(decision.startedAt, next.startedAt)
    assert.equal(decision.finishedAt, next.finishedAt ?? next.endedAt)
    freshExecutions.push(next.id)
    latestSession = next.sessionId
    durations.push(decision.finishedAt - decision.startedAt)
    await board.getByRole('dialog').getByRole('button', { name: '关闭', exact: true }).click()
  }
  assert.equal(new Set(freshExecutions).size, 2)
  const active = await openReviewSettings(board, 'active')
  await active.dialog.getByText('首次验收通过 1/2', { exact: true }).waitFor()
  const medianMs = Math.round((durations[0] + durations[1]) / 2)
  const durationText = await page.evaluate(ms => `${(ms / 1_000).toLocaleString(undefined, { maximumFractionDigits: 3 })} s`, medianMs)
  await active.dialog.getByText(`已验收执行的中位耗时 ${durationText}`, { exact: true }).waitFor()
  const stats = await page.evaluate(async path => {
    const response = await fetch(path)
    if (!response.ok) throw new Error('Could not read the active review summary')
    return response.json()
  }, statsPath)
  assert.deepEqual(stats.acceptedDuration, { medianMs, samples: 2 })
  const candidates = active.dialog.getByRole('region', { name: '多次获验收的任务', exact: true })
  await candidates.getByText('验收通过 2', { exact: true }).waitFor()
  await verifySkillDraftArchive(page, candidates)
  const savedCandidate = await verifySkillCandidateVersions(page, active.dialog, candidates, freshExecutions, latestSession)
  await candidates.getByRole('button', { name: task.title, exact: true }).click()
  await board.getByRole('region', { name: '成果验收' }).getByText('已验收通过', { exact: true }).waitFor()
  await board.getByRole('dialog').getByRole('button', { name: '关闭', exact: true }).click()
  await verifyLocalGrowth(page, '已启用', undefined, '1/2', durationText)
  const currentBoard = await showBoard(page)
  await setReviewMode(page, await openReviewSettings(currentBoard, 'active'), 'off', 5, 0, 0)
  const revoked = await openReviewSettings(currentBoard, 'off')
  assert.equal(await revoked.dialog.getByRole('region', { name: '多次获验收的任务' }).count(), 0)
  assert.equal(await revoked.dialog.getByText(/首次验收通过/u).count(), 0)
  assert.equal(await revoked.dialog.locator('[data-task-review-duration]').count(), 0)
  await revoked.dialog.getByRole('button', { name: '技能候选版本', exact: true }).click()
  await revoked.dialog.getByRole('button', { name: `${savedCandidate} v2`, exact: true }).click()
  await revoked.dialog.getByText('有效验收来源 0', { exact: true }).waitFor()
  assert.equal(await revoked.dialog.getByRole('button', { name: '修订此版本', exact: true }).count(), 0)
  await revoked.dialog.getByRole('button', { name: '关闭', exact: true }).click()
  console.log(JSON.stringify({ acceptedExecutionDuration: stats.acceptedDuration, verifiedIn: ['task-review', 'dock-growth', 'native-growth'] }))
  return freshExecutions.length
}

try {
  await Promise.all([home, userData, userHome, appData, localAppData, workspace].map(path => mkdir(path, { recursive: true })))
  await seedPrimaryRuntimePermissionForTest({ userData })
  if (withRecap) await writeFile(join(userData, 'desktop-preferences.json'), JSON.stringify({ closeBehavior: 'minimize-to-tray' }))
  await writeFile(join(userData, 'star-prompt-state.json'), JSON.stringify({ schemaVersion: 1, shownVersions: [STAR_PROMPT_VERSION] }))
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve) })
  await writeFile(join(home, 'settings.yaml'), JSON.stringify({
    'agent-default-model': { provider, model: provider },
    'llm-deepseek': { baseURL: 'http://127.0.0.1:9/unused', apiKeyEnv: 'DSH_TASK_REVIEW_FIXTURE_KEY' },
    'llm-pi-ai': { providers: { [provider]: {
      baseURL: 'http://127.0.0.1:' + server.address().port + '/v1', api: 'openai-completions',
      apiKeyEnv: 'DSH_TASK_REVIEW_FIXTURE_KEY', displayName: 'Task Review Fixture', models: [{ id: provider, name: 'Task Review Fixture' }],
    } } },
  }))
  stage = 'create and execute'
  let page = await launch()
  const settlementWrites = []
  page.on('request', request => {
    if (request.method() !== 'PUT' || new URL(request.url()).pathname !== '/api/dsh-task-board/v3') return
    const document = request.postDataJSON()
    const task = document?.tasks?.find(candidate => candidate.title === title)
    const execution = task?.executions.at(-1)
    if (execution?.result !== 'succeeded') return
    const run = task.runs?.find(candidate => candidate.runId === (execution.runId ?? execution.id))
    settlementWrites.push({ linked: run?.evidenceId, saved: document.evidences?.find(entry => entry.runId === run?.runId)?.evidenceId })
  })
  const workspaceId = await createFixtureWorkspace(page, workspace)
  const { sessionId } = await rpc(page, 'session/create', { workspaceId, agentPreset: 'standard' })
  await navigateNativeBrowserSession(await app.browserWindow(page), sessionId)
  let board = await showBoard(page)
  await board.getByRole('button', { name: /新建任务/u }).click()
  const create = board.getByRole('dialog', { name: '新建任务' })
  await create.getByRole('textbox', { name: '标题', exact: true }).fill(title)
  await create.getByRole('textbox', { name: '执行 Prompt', exact: true }).fill(prompt)
  await create.getByRole('button', { name: '创建', exact: true }).click()
  await board.getByRole('button', { name: new RegExp(title, 'u') }).click()
  await board.getByRole('dialog').getByRole('button', { name: '执行', exact: true }).click()
  const completed = () => board.locator('button[data-status="done"]').filter({ hasText: title })
  await completed().waitFor({ timeout: 45_000 })
  assert.equal(fixtureError, undefined)
  assert.equal(modelTurns, 1)
  const settled = await waitForAsyncPageFunction(page, async taskTitle => {
    const response = await fetch('/api/dsh-task-board/v3')
    if (!response.ok) throw new Error('Task Board read failed with ' + response.status)
    const document = await response.json()
    const evidenceId = document.tasks.find(task => task.title === taskTitle)?.runs?.at(-1)?.evidenceId
    // The card moves to Done before the existing Evidence attachment commits.
    return evidenceId && document.evidences.some(entry => entry.evidenceId === evidenceId) ? document : null
  }, title)
  const run = settled.tasks.find(task => task.title === title)?.executions.at(-1)
  assert.equal(run?.result, 'succeeded')
  assert.equal(typeof run.sessionId, 'string')
  const evidenceId = settled.tasks.find(task => task.title === title)?.runs?.at(-1)?.evidenceId
  assert.equal(typeof evidenceId, 'string')
  assert.deepEqual(settlementWrites, [{ linked: evidenceId, saved: evidenceId }])

  stage = 'explicit acceptance'
  await completed().click()
  let review = board.getByRole('region', { name: '成果验收' })
  await review.getByText('待验收', { exact: true }).waitFor()
  const accepted = await postDecision(page, review, '验收通过', '已验收通过', 'accepted', 1)
  assert.equal(accepted.sessionId, run.sessionId)
  assert.equal(accepted.finishedAt, run.finishedAt)
  assert.deepEqual(await ledger(page), settled)
  await closeIsolatedElectron(app)
  app = undefined

  stage = 'restart and task review opt-in'
  page = await launch()
  const nativeDevice = withDeviceGate ? await setReviewDeviceState('active', false) : undefined
  if (withRecap) await waitForAsyncPageFunction(page, async () => (await window.dshDesktop.getStatus()).background.enabled)
  board = await showBoard(page)
  const disabled = await openReviewSettings(board, 'off')
  await setReviewMode(page, disabled, 'active', 1, 0, 0)
  await completed().click()
  review = board.getByRole('region', { name: '成果验收' })
  await review.getByText('已验收通过', { exact: true }).waitFor()
  await postDecision(page, review, '仍需修改', '待修改', 'needs-work', 2)
  await board.getByRole('dialog').getByRole('button', { name: '关闭', exact: true }).click()

  let recap
  let growthWidth
  if (withRecap) {
    stage = 'automatic recap in background mode'
    if (withDeviceGate) {
      stage = 'recap deferred during system activity'
      await expectDeferredReview(page, 'active:15')
      stage = 'recap deferred on battery'
      await setReviewDeviceState('idle', true)
      await expectDeferredReview(page, 'battery')
      stage = 'recap resumes when the device is idle on AC'
      await setReviewDeviceState('idle', false)
    }
    recap = await waitForAsyncPageFunction(page, async path => {
      const result = await fetch(path)
      return result.ok ? (await result.json()).lastRecap : undefined
    }, statsPath, { timeout: 95_000, polling: 2_000 })
    assert.equal(recap.accepted, 0)
    assert.equal(recap.needsWork, 1)
    stage = 'automatic recap persistence after restart'
    await closeIsolatedElectron(app)
    app = undefined
    page = await launch()
    board = await showBoard(page)
    const restored = await page.evaluate(async path => {
      const response = await fetch(path)
      return response.ok ? (await response.json()).lastRecap : undefined
    }, statsPath)
    assert.deepEqual(restored, recap)
    stage = 'growth summary for the restored recap'
    growthWidth = await verifyLocalGrowth(page, '已启用', recap)
  }
  stage = 'pause and review replacement'
  const active = await openReviewSettings(board, 'active')
  await active.dialog.getByText('验收通过 0 · 待修改 1', { exact: true }).waitFor()
  if (withRecap) await active.dialog.getByText(/最近复盘/u).waitFor()
  await setReviewMode(page, active, 'paused', 2, 0, 1, recap)
  await completed().click()
  review = board.getByRole('region', { name: '成果验收' })
  await postDecision(page, review, '撤销验收', '待验收', null, 3)
  await board.getByRole('dialog').getByRole('button', { name: '关闭', exact: true }).click()
  const paused = await openReviewSettings(board, 'paused')
  await paused.dialog.getByText('验收通过 0 · 待修改 0', { exact: true }).waitFor()
  await setReviewMode(page, paused, 'off', 3, 0, 0)
  if (withRecap) {
    stage = 'growth summary after review revocation'
    await verifyLocalGrowth(page, '已关闭')
  }
  assert.deepEqual(await ledger(page), settled)
  let repeatedReviews
  if (withRepeatedReviews) {
    stage = 'repeated task acceptance and revocation'
    repeatedReviews = await verifyRepeatedReviews(page, board, completed, settled.tasks.find(item => item.title === title))
  }
  assert.deepEqual(rendererErrors, [])
  assert.equal(modelTurns, 1 + (repeatedReviews ?? 0))
  await closeIsolatedElectron(app)
  app = undefined

  const rows = []
  const authorizations = []
  const skillVersions = []
  let reviewSources = 0
  let reviewRecaps = 0
  let skillSources = 0
  for await (const path of glob('profiles/*/state/task-board/tasks-v3.sqlite', { cwd: home })) {
    const db = new DatabaseSync(join(home, path), { readOnly: true })
    try {
      rows.push(...db.prepare('SELECT revision, decision, reviewed_at FROM task_run_feedback').all())
      authorizations.push(...db.prepare('SELECT revision, mode FROM task_review_mode_v1').all())
      reviewSources += db.prepare('SELECT count(*) AS count FROM task_review_sources_v1').get().count
      reviewRecaps += db.prepare('SELECT count(*) AS count FROM task_review_recap_v1').get().count
      skillVersions.push(...db.prepare('SELECT version FROM task_skill_candidates_v1 ORDER BY version').all().map(row => row.version))
      skillSources += db.prepare('SELECT count(*) AS count FROM task_skill_candidate_sources_v1').get().count
    }
    finally { db.close() }
  }
  assert.deepEqual(rows.filter(row => row.decision === null).map(row => ({ ...row })), [{ revision: 3, decision: null, reviewed_at: null }])
  assert.equal(rows.length, 1 + (repeatedReviews ?? 0))
  const reviewed = rows.filter(row => row.decision !== null)
  assert.ok(reviewed.every(row => row.decision === 'accepted' && row.reviewed_at > 0))
  assert.deepEqual(reviewed.map(row => row.revision).sort(), withRepeatedReviews ? [1, 2] : [])
  assert.deepEqual(authorizations.map(row => ({ ...row })), [{ revision: withRepeatedReviews ? 5 : 3, mode: 'off' }])
  assert.equal(reviewSources, 0)
  assert.equal(reviewRecaps, 0)
  assert.deepEqual(skillVersions, withRepeatedReviews ? [1, 2] : [])
  assert.equal(skillSources, 0)
  assert.equal(settlementWrites.length, 1)
  console.log(JSON.stringify({ passed: true, mode: 'source-electron', outcome: run.result, modelTurns,
    paidRequests: 0, readAfterRestart: true, ledgerUnchanged: true, feedbackRevisions: [1, 2, 3],
    reviewModes: ['off', 'active', 'paused', 'off'], reviewSources, automaticRecap: recap !== undefined,
    reviewRecaps, settlementWrites: settlementWrites.length, growthWidth,
    nativeGrowthSummary: withRecap || withRepeatedReviews, repeatedReviews, skillDraftArchive: withRepeatedReviews,
    privateSkillVersions: skillVersions.length, skillSourcesAfterRevocation: skillSources, pageErrors: 0,
    ...(withRepeatedReviews ? { firstReviewRatio: '1/2', skillDraftDiscardProtected: true } : {}),
    ...(withDeviceGate ? { deviceGate: { nativeDevice, deferred: ['active', 'battery'], resumed: 'idle-on-ac' } } : {}) }))
} catch (error) {
  console.error('Task result review fixture stage: ' + stage)
  throw error
} finally {
  try { await closeIsolatedElectron(app) }
  finally {
    server.closeAllConnections()
    await new Promise(resolve => server.close(resolve))
    if (process.env.DSH_DESKTOP_KEEP_E2E_ARTIFACTS === '1') console.error('Task result review artifacts: ' + root)
    else await rm(root, { recursive: true, force: true, maxRetries: 3 })
  }
}
