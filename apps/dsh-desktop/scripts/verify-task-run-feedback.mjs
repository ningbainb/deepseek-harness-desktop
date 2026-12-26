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
import { stringify } from 'yaml'
import { STAR_PROMPT_VERSION } from '../src/star-prompt.mjs'
import { parseSkillFrontmatter } from '../src/extensions/skills.mjs'
import { createFixtureWorkspace } from './agent-workspace-navigation-fixture.mjs'
import { waitForAsyncPageFunction } from './async-page-predicate.mjs'
import { writeFixtureCompletion } from './chat-completion-fixture.mjs'
import { dismissKnownStartupNotices } from './dismiss-onboarding-fixture.mjs'
import { dismissFirstRunModelChooserWhenShown, openDockSetting, openDockTools, useChineseFixtureLocale } from './dock-settings-fixture.mjs'
import { closeIsolatedElectron } from './electron-cleanup-fixture.mjs'
import { navigateNativeBrowserSession } from './native-browser-session-fixture.mjs'
import { openNativeSettings } from './native-settings-fixture.mjs'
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
const runCostPath = '/api/dsh-task-board/v3/run-cost'
const withTaskModelCost = process.argv.includes('--verify-task-model-cost')
const taskModelUsage = { prompt_tokens: 11, completion_tokens: 6, total_tokens: 17 }
const taskModelTariff = {
  provider, model: provider, currency: 'USD',
  uncachedInputPerMillion: '2', cacheReadPerMillion: '1', cacheWritePerMillion: '4', outputPerMillion: '3',
}
const taskModelEstimates = [{ currency: 'USD', amount: '0.00004' }]
const expectedTaskModelCost = {
  controller: { requestCount: 1, pricedRequests: 1, unknownRequests: 0, estimates: taskModelEstimates },
  estimates: taskModelEstimates,
}
const statsPath = '/api/dsh-task-board/v3/review-stats'
const growthReportPath = '/api/dsh-task-board/v3/growth-report'
const memoryReviewPath = '/api/dsh-memory/review-stats'
const candidatePath = '/api/dsh-task-board/v3/skill-candidates'
const evaluationPath = '/api/dsh-task-board/v3/skill-evaluations'
const releasePath = '/api/dsh-task-board/v3/skill-releases'
const distillationPath = '/api/dsh-task-board/v3/skill-distillation'
const skillAutomationPath = '/api/dsh-task-board/v3/skill-automation'
const skillOptimizationPath = '/api/dsh-task-board/v3/skill-optimization'
const trialName = 'fixture-owned-candidate'
const initialEvaluationPrompt = 'Return the evaluation marker for the original synthetic report.'
const evaluationPrompt = 'Return the paired evaluation marker for the synthetic report.'
const initialAnswer = 'Verified the approved total.'
const heldOutAnswer = 'Independently verified subtotal.'
const secondEvaluationPrompt = evaluationPrompt + ' Check a second independently selected worksheet.'
const withIdleSkillOptimization = process.argv.includes('--verify-idle-skill-optimization')
const withCalendarReflection = withIdleSkillOptimization || process.argv.includes('--verify-calendar-reflection')
const calendarEventDetails = { description: 'Bring agenda.\nConfirm owners.', location: 'Building A, Room 2' }
const calendarEvaluationCases = [
  {
    input: 'Make a review.ics export for 项目复核, 中文日历 from 10:00 to 11:00 at UTC+8 on 6 January 2027. ' +
      'Location is Building A, Room 2. Add the description Bring agenda. then Confirm owners. on a separate line.',
    sample: { summary: '项目复核, 中文日历', start: '2027-01-06T10:00:00+08:00', end: '2027-01-06T11:00:00+08:00', ...calendarEventDetails },
    expected: { summary: '项目复核, 中文日历', start: '2027-01-06T02:00:00Z', end: '2027-01-06T03:00:00Z', ...calendarEventDetails },
    baseline: { summary: '项目复核, 中文日历', start: '2027-01-06T10:00:00Z', end: '2027-01-06T11:00:00Z', ...calendarEventDetails },
  },
  {
    input: 'Export an all-day preview for Review weekend on 9 and 10 January 2027, including both days.',
    sample: { summary: 'Review weekend', start: '2027-01-09', end: '2027-01-11' },
    expected: { summary: 'Review weekend', start: '2027-01-09', end: '2027-01-11' },
    baseline: { summary: 'Review weekend', start: '2027-01-09', end: withCalendarReflection ? '2027-01-11' : '2027-01-10' },
  },
]
const calendarReflectionCases = [
  {
    input: 'Preview a Budget training event on 4 July 2027 at 15:15 to 15:35 with offset +05:30.',
    expected: { summary: 'Budget training', start: '2027-07-04T09:45:00Z', end: '2027-07-04T10:05:00Z' },
    baseline: { summary: 'Budget training', start: '2027-07-04T15:15:00Z', end: '2027-07-04T15:35:00Z' },
  },
  {
    input: 'Preview a Migration training event on 4 May 2027 at 08:30 to 09:15 with offset -04:00.',
    expected: { summary: 'Migration training', start: '2027-05-04T12:30:00Z', end: '2027-05-04T13:15:00Z' },
    baseline: { summary: 'Migration training', start: '2027-05-04T08:30:00Z', end: '2027-05-04T09:15:00Z' },
  },
]
const expectedCalendar = event => JSON.stringify({ events: [event] })
const withEpubEvaluation = process.argv.includes('--verify-epub-evaluation')
const epubSkillLine = 'Use Utility Kit to turn the source material into an EPUB.'
const epubRevisionLine = 'Keep each chapter in its intended reading order.'
const workshopBook = { title: '研究 & 实践', author: 'Ada', language: 'zh-Hans', chapters: [
  { title: '准备', body: 'Read <row> & notes.\nNext line.\n\nContinue.' },
  { title: '记录', body: 'Save a copy.' },
] }
const fieldBook = { title: 'Field notes', chapters: [{ title: 'Entry', body: 'Record the actual result.' }] }
const epubEvaluationCases = [
  { input: 'Prepare the workshop publication from the first synthetic source.',
    expected: workshopBook, baseline: { ...workshopBook, chapters: [...workshopBook.chapters].reverse() }, candidate: workshopBook },
  { input: 'Make the field notes booklet using the second synthetic source and the standard metadata.',
    expected: fieldBook, baseline: fieldBook, candidate: { ...fieldBook, chapters: [{ title: 'Entry', body: 'Record only a summary.' }] } },
]
const epubExpected = book => JSON.stringify({ book })
const epubFixtures = epubEvaluationCases.map(({ input, expected }) => ({ input, expected: epubExpected(expected) }))
const epubDigest = ({ title, author = 'Anonymous', language = 'zh-CN', chapters }) =>
  createHash('sha256').update(JSON.stringify({ title, author, language, chapters })).digest('hex')
const epubFilename = 'fixture-skill-evaluation.epub'
const originalSkillLine = 'Verify its total.'
const updatedSkillLine = withIdleSkillOptimization ? 'Convert each endpoint to UTC using the offset in effect at that time.'
  : withCalendarReflection ? '按用户指定的时区和每个端点适用的 UTC 偏移换算' : 'Verify the subtotal independently.'
const calendarSkillLine = 'Call `utility_kit` with `operation` set to `ics` and the prepared `events` array.'
const collisionLine = 'Follow the existing workspace skill.'
const withDeviceGate = process.argv.includes('--verify-device-gate')
const withAutomaticDistillation = process.argv.includes('--verify-automatic-distillation')
const withRecap = withDeviceGate || withAutomaticDistillation || process.argv.includes('--local-recap')
const withGrowthReport = process.argv.includes('--verify-growth-report')
const withEvaluationBudget = process.argv.includes('--verify-evaluation-budget')
const withCalendarEvaluation = withCalendarReflection || process.argv.includes('--verify-calendar-evaluation')
const withAutomaticSkill = withCalendarEvaluation || process.argv.includes('--verify-automatic-skill')
const withSkillDistillation = withAutomaticDistillation || process.argv.includes('--verify-skill-distillation')
if (withEvaluationBudget && withAutomaticSkill) throw new Error('Run the allowance and automatic lifecycle cases separately')
const withRepeatedReviews = withEvaluationBudget || withAutomaticSkill || withEpubEvaluation || process.argv.includes('--verify-repeated-reviews')
const rendererErrors = []
let modelTurns = 0
let providerRequests = 0
const evaluationCalls = []
const calendarEvaluationControls = []
const epubEvaluationCalls = []
const reflectionEvaluationCalls = []
const trialCalls = []
const calendarTitle = 'Synthetic calendar handoff'
const calendarPrompt = 'Create the local ICS for the synthetic schedule in this fixture.'
const calendarOperation = { operation: 'ics', filename: 'private-handoff-calendar.ics', events: [
  { summary: 'Private synthetic handoff', start: '2027-04-15T13:30:00+08:00', end: '2027-04-15T14:15:00+08:00' },
] }
let calendarResults = 0
let trialPrompt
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
    providerRequests++
    const userMessages = body.messages.filter(message => message.role === 'user')
    const contentText = content => typeof content === 'string' ? content : content.map(block => block.text).join('')
    const epubCaseIndex = withEpubEvaluation
      ? epubEvaluationCases.findIndex(row => userMessages.some(message => contentText(message.content) === row.input)) : -1
    if (epubCaseIndex >= 0) {
      assert.equal(userMessages.length, 1)
      assert.equal(body.max_completion_tokens ?? body.max_tokens, 384)
      assert.deepEqual(body.tools?.map(tool => tool.function?.name), ['utility_kit'])
      const schema = body.tools[0].function.parameters
      assert.deepEqual(schema.properties.operation.enum, ['epub'])
      assert.deepEqual(Object.keys(schema.properties).sort(), ['book', 'filename', 'operation'])
      assert.equal(schema.properties.book.properties.chapters.maxItems, 4)
      assert.ok(body.messages.every(message => ['system', 'developer', 'user'].includes(message.role)))
      const system = body.messages.filter(message => ['system', 'developer'].includes(message.role)).map(message => contentText(message.content))
      assert.ok(system.some(text => text.includes(epubSkillLine)))
      const variant = system.some(text => text.includes(epubRevisionLine)) ? 'candidate' : 'baseline'
      const fixture = epubEvaluationCases[epubCaseIndex]
      const wire = JSON.stringify(body.messages)
      assert.ok(!wire.includes(fixture.expected.title) && fixture.expected.chapters.every(chapter => !wire.includes(chapter.body.split('\n')[0])))
      epubEvaluationCalls.push({ caseIndex: epubCaseIndex, variant, tools: JSON.stringify(body.tools) })
      return writeFixtureCompletion(response, { id: randomUUID(), model: provider }, {
        role: 'assistant', tool_calls: [{ index: 0, id: 'epub-preview-fixture', type: 'function',
          function: { name: 'utility_kit', arguments: JSON.stringify({ operation: 'epub', filename: epubFilename, book: fixture[variant] }) } }],
      }, 'tool_calls', { prompt_tokens: 11, completion_tokens: 6, total_tokens: 17 })
    }
    const findCalendarCase = rows => rows.find(row => userMessages.some(message => contentText(message.content) === row.input))
    const reflectionCase = withCalendarReflection && findCalendarCase(calendarReflectionCases)
    const calendarCase = reflectionCase || withCalendarEvaluation && findCalendarCase(calendarEvaluationCases)
    if (calendarCase) {
      assert.equal(userMessages.length, 1)
      assert.equal(body.max_completion_tokens ?? body.max_tokens, 384)
      assert.deepEqual(body.tools?.map(tool => tool.function?.name), ['utility_kit'])
      const schema = body.tools[0].function.parameters
      assert.deepEqual(schema.properties.operation.enum, ['ics'])
      assert.ok(!('path' in schema.properties) && !('destination' in schema.properties))
      assert.ok(body.messages.every(message => ['system', 'developer', 'user'].includes(message.role)))
      assert.ok(!JSON.stringify(body.messages).includes(calendarCase.expected.start), 'The reference must remain local')
      const system = body.messages.filter(message => ['system', 'developer'].includes(message.role)).map(message => contentText(message.content))
      if (reflectionCase) {
        assert.ok(system.every(text => !text.includes(updatedSkillLine)), 'A reflection must follow its training run')
        reflectionEvaluationCalls.push(system)
      } else {
        assert.ok(system.some(text => text.includes(calendarSkillLine)), 'Both versions should carry normal Utility Kit instructions')
        evaluationCalls.push(system)
        calendarEvaluationControls.push(JSON.stringify(body.tools))
      }
      const event = !reflectionCase && system.some(text => text.includes(updatedSkillLine)) ? calendarCase.sample : calendarCase.baseline
      const args = JSON.stringify({ operation: 'ics', filename: 'review.ics', events: [event] })
      return writeFixtureCompletion(response, { id: randomUUID(), model: provider }, {
        role: 'assistant', tool_calls: [{ index: 0, id: 'calendar-preview-fixture', type: 'function',
          function: { name: 'utility_kit', arguments: args } }],
      }, 'tool_calls', { prompt_tokens: 11, completion_tokens: 6, total_tokens: 17 })
    }
    if (withSkillDistillation && body.tools?.length && userMessages.some(message => JSON.stringify(message.content).includes(calendarPrompt))) {
      assert.ok(body.tools.some(tool => tool.function?.name === 'utility_kit'), 'The live task session must provide Utility Kit')
      const callId = 'calendar-fixture-call'
      const result = body.messages.find(message => message.role === 'tool' && message.tool_call_id === callId)
      if (!result) return writeFixtureCompletion(response, { id: randomUUID(), model: provider }, {
        role: 'assistant', tool_calls: [{ index: 0, id: callId, type: 'function', function: { name: 'utility_kit', arguments: JSON.stringify(calendarOperation) } }],
      }, 'tool_calls')
      const parts = typeof result.content === 'string' ? [result.content] : result.content.map(part => part.text ?? '')
      const summary = parts.flatMap(text => {
        try { return [JSON.parse(text.split('\n', 1)[0])] } catch { return [] }
      }).find(item => item?.operation === 'ics')
      assert.equal(summary?.files?.[0]?.name, calendarOperation.filename)
      assert.ok(summary.files[0].bytes > 0)
      ++calendarResults
      return writeFixtureCompletion(response, { id: randomUUID(), model: provider }, { role: 'assistant', content: 'The calendar attachment is ready.' }, 'stop')
    }
    const initial = userMessages.some(message => JSON.stringify(message.content).includes(initialEvaluationPrompt))
    if (initial || userMessages.some(message => JSON.stringify(message.content).includes(evaluationPrompt))) {
      assert.ok(!body.tools?.length)
      assert.equal(body.max_completion_tokens ?? body.max_tokens, 384)
      assert.ok(!JSON.stringify(body).includes(heldOutAnswer) && !JSON.stringify(body).includes(initialAnswer))
      assert.ok(!JSON.stringify(body).includes(prompt))
      const system = body.messages.filter(message => ['system', 'developer'].includes(message.role)).map(message => contentText(message.content))
      const evaluationInputs = userMessages.map(message => contentText(message.content))
      assert.equal(evaluationInputs.length, 1)
      assert.ok(initial ? evaluationInputs[0] === initialEvaluationPrompt
        : evaluationInputs[0] === evaluationPrompt || withAutomaticSkill && evaluationInputs[0] === secondEvaluationPrompt)
      evaluationCalls.push(system)
      const marker = initial ? originalSkillLine : updatedSkillLine
      const answer = system.some(text => text.includes(marker)) ? (initial ? initialAnswer : heldOutAnswer) : 'Review complete.'
      return writeFixtureCompletion(response, { id: randomUUID(), model: provider }, { role: 'assistant', content: answer }, 'stop',
        { prompt_tokens: 11, completion_tokens: 6, total_tokens: 17 })
    }
    if (trialPrompt && body.tools?.some(tool => tool.function?.name === 'skill')
      && userMessages.some(message => JSON.stringify(message.content).includes(trialPrompt))) {
      const wire = JSON.stringify(body.messages)
      trialCalls.push([originalSkillLine, updatedSkillLine, collisionLine].filter(line => wire.includes(line)))
    }
    const isReviewTask = body.tools?.length && userMessages.some(message => JSON.stringify(message.content).includes(prompt))
    if (isReviewTask) modelTurns++
    writeFixtureCompletion(response, { id: randomUUID(), model: provider },
      { role: 'assistant', content: 'Synthetic result ready for review.' }, 'stop',
      withTaskModelCost && isReviewTask ? taskModelUsage : undefined)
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

async function waitForReviewDeviceCheck(reason) {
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
}

async function expectDeferredReview(page, reason) {
  await waitForReviewDeviceCheck(reason)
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
  if (withIdleSkillOptimization) await setReviewDeviceState('active', false)
  return page
}

async function showBoard(page) {
  const dock = await openDockTools(app, page)
  const board = page.locator('[data-dsh-taskboard-board]')
  const history = []
  const navigation = frame => { if (frame === page.mainFrame()) history.push(['navigation', Date.now()]) }
  page.on('framenavigated', navigation)
  const watch = await page.evaluateHandle(() => {
    const changes = []
    const read = () => changes.push([Math.round(performance.now()), document.documentElement.hasAttribute('data-dsh-taskboard-active'),
      !!document.querySelector('[data-dsh-taskboard-view]'), !!document.querySelector('[data-conversation-session]')])
    const observer = new MutationObserver(read)
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-dsh-taskboard-active'] })
    read()
    return { changes, stop: () => observer.disconnect() }
  })
  await Promise.all([
    board.waitFor().catch(async error => {
      console.error('Task board navigation diagnostics', JSON.stringify({
        rendererErrors, history, changes: await watch.evaluate(state => state.changes).catch(() => null), main: await page.evaluate(() => {
          const view = document.querySelector('[data-dsh-taskboard-view]')
          return {
            active: document.documentElement.hasAttribute('data-dsh-taskboard-active'),
            view: view?.parentElement?.className, display: view && getComputedStyle(view).display,
            children: view?.childElementCount, board: !!document.querySelector('[data-dsh-taskboard-board]'),
            conversation: !!document.querySelector('[data-pane="conversation"]'),
          }
        }).catch(() => null),
        dock: await dock.evaluate(() => ({
          visibility: document.visibilityState, tool: document.querySelector('#task-board-tool')?.outerHTML,
          notices: [...document.querySelectorAll('[role="alert"],[role="status"],#notice,#toast')].map(el => el.textContent?.slice(0, 160)),
        })).catch(() => null),
      }))
      throw error
    }),
    // The Dock hides when navigation succeeds. The native pointer call can
    // lose its acknowledgement as the window hides, after opening the board.
    dock.locator('#task-board-tool').click({ timeout: 8_000 }).catch(async error => {
      if (error.name !== 'TimeoutError' || !await board.isVisible()) throw error
    }),
  ]).finally(async () => {
    page.off('framenavigated', navigation)
    await watch.evaluate(state => state.stop()).catch(() => {})
    await watch.dispose()
  })
  return board
}

async function verifyGrowthContents(growth, taskStatus, recap, firstPass, durationText, skillState) {
  const summary = growth.locator('summary')
  if (await growth.evaluate(element => element.open)) await growth.getByRole('button', { name: '刷新成长概览' }).click()
  else await summary.press('Enter')
  const memory = growth.getByRole('region', { name: '记忆复盘', exact: true })
  const memoryMode = memory.getByRole('combobox', { name: '记忆复盘状态', exact: true })
  await memoryMode.waitFor()
  await memoryMode.locator('option:checked').filter({ hasText: /^已关闭$/u }).waitFor({ state: 'attached' })
  const tasks = growth.getByRole('region', { name: '任务复盘', exact: true })
  const taskMode = tasks.getByRole('combobox', { name: '任务复盘状态', exact: true })
  await taskMode.waitFor()
  await taskMode.locator('option:checked').filter({ hasText: taskStatus }).waitFor({ state: 'attached' })
  assert.equal(await taskMode.locator('option:checked').textContent(), taskStatus)
  const latest = tasks.getByRole('region', { name: '最近任务复盘', exact: true })
  if (recap) {
    await latest.locator('time').waitFor()
    assert.equal(await latest.locator('time').getAttribute('datetime'), new Date(recap.completedAt).toISOString())
    assert.deepEqual(await latest.locator('dd').allTextContents(), [String(recap.accepted), String(recap.needsWork)])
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
  if (skillState) {
    const skills = growth.getByRole('region', { name: '技能动态', exact: true })
    const current = skills.getByRole('listitem').filter({ hasText: trialName })
    if (skillState === 'stable') {
      const stable = current.filter({ hasText: '稳定版 v2' })
      await stable.waitFor()
      assert.deepEqual(await stable.locator('dd').allTextContents(), ['2', '0'])
    } else {
      await current.getByText('试用中 v1', { exact: true }).waitFor()
      const recovery = skills.getByRole('region', { name: '近期恢复与暂停', exact: true })
      const restored = recovery.getByRole('listitem').filter({ hasText: trialName })
      await restored.getByText('从 v2 恢复至 v1', { exact: true }).waitFor()
      assert.ok(Number.isFinite(Date.parse(await restored.locator('time').getAttribute('datetime'))))
    }
  }
}

async function verifyLocalGrowth(page, taskStatus, recap, firstPass, durationText, skillState) {
  const opened = await page.evaluate(() => window.dshDesktop.openExtensionDock())
  assert.equal(opened.opened, true)
  const { dock, settings } = await openDockSetting(app, page, 'personal-prompt')
  const nativeDock = await app.browserWindow(dock)
  await nativeDock.evaluate(window => window.setSize(680, 530))
  await settings.waitForFunction(() => innerWidth < 600, undefined, { polling: 100 })
  const growth = settings.locator('[data-dsh-local-growth]')
  await verifyGrowthContents(growth, taskStatus, recap, firstPass, durationText, skillState)
  const layout = await growth.evaluate(element => ({
    width: innerWidth,
    overflow: element.scrollWidth > element.clientWidth,
  }))
  assert.ok(layout.width >= 300 && layout.width < 600 && !layout.overflow)
  if (recap && process.env.DSH_DESKTOP_KEEP_E2E_ARTIFACTS === '1') {
    await settings.screenshot({ path: join(root, 'local-growth-narrow.png') })
  }
  if (recap || firstPass !== undefined || skillState) {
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
    await verifyGrowthContents(nativeGrowth, taskStatus, recap, firstPass, durationText, skillState)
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

function writeTaskModelTariff(tariff) {
  return writeFile(join(home, 'cordis.patch.yml'), stringify([{
    id: 'ui-value-mode', config: { enabled: false, requestTariffs: [tariff] },
  }]))
}

async function readRunCost(page, taskId, executionId, { sourceVersion, revision }) {
  const search = new URLSearchParams({ taskId, executionId, sourceVersion, revision: String(revision) })
  return page.evaluate(async url => {
    const response = await fetch(url, { cache: 'no-store' })
    return { status: response.status, body: await response.json() }
  }, `${runCostPath}?${search}`)
}

async function assertRunCost(page, review, taskId, executionId, receipt) {
  assert.deepEqual(await readRunCost(page, taskId, executionId, receipt), { status: 200, body: expectedTaskModelCost })
  await review.getByTestId('task-run-cost').getByText('USD 0.00004', { exact: true }).waitFor()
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
  const { lastRecap, hasSkillCandidates, canSaveSkillCandidate, supportsSkillAutomation, ...settings } = await response.json()
  assert.deepEqual(settings, { mode, revision, accepted, needsWork })
  assert.deepEqual(lastRecap, expectedRecap)
  assert.equal(hasSkillCandidates, true)
  assert.equal(canSaveSkillCandidate, true)
  assert.ok(supportsSkillAutomation === true || supportsSkillAutomation === undefined)
  if (mode !== 'off') {
    await control.dialog.getByText(`验收通过 ${accepted} · 待修改 ${needsWork}`, { exact: true }).waitFor()
  }
  await control.dialog.getByRole('button', { name: '关闭', exact: true }).click()
}

async function assertGrowthReportPeriod(page, report, period, select, receipt, memoryReview) {
  const requestedAt = Date.now()
  const [{ response, body }] = await Promise.all([
    page.waitForResponse(item => {
      const url = new URL(item.url())
      return url.pathname === growthReportPath && url.searchParams.get('period') === period && item.request().method() === 'GET'
    }).then(async response => ({ response, body: await response.json() })),
    select(),
  ])
  assert.equal(response.status(), 200)
  assert.equal(await response.headerValue('cache-control'), 'no-store')
  const { window: { period: returnedPeriod, startAt, asOf }, tasks, memory, trends, failureAttribution, ...otherSources } = body
  assert.equal(returnedPeriod, period)
  assert.deepEqual(otherSources, {})
  assert.deepEqual(memory, memoryReview ? { decisions: { confirmed: 0, dismissed: 0 } } : undefined)
  assert.ok(Number.isSafeInteger(asOf) && asOf >= requestedAt && asOf <= Date.now())

  const expectedStart = new Date(asOf)
  expectedStart.setUTCHours(0, 0, 0, 0)
  if (period === 'week') expectedStart.setUTCDate(expectedStart.getUTCDate() - ((expectedStart.getUTCDay() + 6) % 7))
  if (period === 'month') expectedStart.setUTCDate(expectedStart.getUTCDate() - 29)
  assert.equal(startAt, expectedStart.getTime(), 'reports use the matching UTC calendar window')

  let counts
  // A genuine restart can straddle midnight UTC or the start of a week.
  if (receipt && receipt.reviewedAt >= startAt) {
    assert.ok(receipt.reviewedAt <= asOf)
    counts = { accepted: Number(receipt.decision === 'accepted'), needsWork: Number(receipt.decision === 'needs-work'),
      firstAccepted: 0, firstReviewed: 0 }
    if (counts.accepted > 0) counts.acceptedDuration = { medianMs: receipt.finishedAt - receipt.startedAt, samples: 1 }
  }
  assert.deepEqual(tasks, counts)
  assert.deepEqual(trends, counts ? [{
    day: new Date(receipt.reviewedAt).toISOString().slice(0, 10),
    accepted: counts.accepted, needsWork: counts.needsWork, confirmedMemories: 0, skillReused: 0,
  }] : undefined)
  assert.deepEqual(failureAttribution, counts?.needsWork ? [{ category: 'task-needs-work', count: 1 }] : undefined)

  const content = report.locator('[data-dsh-growth-report-content]')
  const empty = report.getByRole('status').filter({ hasText: /^本周期暂无已验证的成长进展$/u })
  if (!counts?.accepted) {
    await empty.waitFor()
    assert.equal(await content.count(), 0)
    return
  }

  await content.waitFor()
  const expectedDates = [startAt, asOf].map(value => {
    const iso = new Date(value).toISOString()
    return [iso, `${iso.slice(0, 19).replace('T', ' ')} UTC`]
  })
  await content.locator(`time[datetime="${expectedDates[1][0]}"]`).waitFor()
  assert.equal(await empty.count(), 0)
  const tasksSection = content.getByRole('region', { name: '任务复盘', exact: true })
  const metrics = await tasksSection.locator('dl > div').evaluateAll(items => Object.fromEntries(
    items.map(item => [item.querySelector('dt')?.textContent, item.querySelector('dd')?.textContent]),
  ))
  assert.equal(metrics['验收通过'], '1')
  assert.equal(metrics['待修改'], '0')
  assert.equal(metrics['首次验收通过'], undefined)
  const dates = await content.locator('time').evaluateAll(items => items.map(item => [item.dateTime, item.textContent]))
  assert.deepEqual(dates, expectedDates)
  if (memoryReview) {
    const memorySection = content.getByRole('region', { name: '记忆复盘', exact: true })
    assert.deepEqual(await memorySection.locator('dd').allTextContents(), ['0', '0'])
  }
}

async function verifyNativeGrowthReport(page, receipt, { switchPeriods = false, screenshot, memoryReview = false, enableMemoryReview = false } = {}) {
  const settings = await openNativeSettings(page)
  await settings.locator(':scope > nav').getByRole('button', { name: '个人偏好', exact: true }).click()
  const personal = settings.locator('[data-dsh-native-settings="personal"]')
  const growth = personal.locator('[data-dsh-local-growth]')
  await growth.locator(':scope > summary').press('Enter')
  const report = growth.locator('details[data-dsh-growth-report]')
  const summary = report.locator(':scope > summary')
  assert.equal(await summary.innerText(), '成长报告')
  assert.equal(await report.getAttribute('open'), null)
  const period = report.getByRole('combobox', { name: '报告周期', exact: true })
  await assertGrowthReportPeriod(page, report, 'day', () => summary.press('Enter'), receipt, memoryReview)
  assert.equal(await period.inputValue(), 'day')
  assert.deepEqual(await period.locator('option').allTextContents(), ['今天', '本周', '近 30 天'])
  await report.getByText('按日汇总本机已核验的成长进展。', { exact: true }).waitFor()
  if (switchPeriods) {
    await assertGrowthReportPeriod(page, report, 'week', () => period.selectOption('week'), receipt, memoryReview)
    assert.equal(await period.inputValue(), 'week')
    await assertGrowthReportPeriod(page, report, 'month', () => period.selectOption('month'), receipt, memoryReview)
    assert.equal(await period.inputValue(), 'month')
    await assertGrowthReportPeriod(page, report, 'day', () => period.selectOption('day'), receipt, memoryReview)
    assert.equal(await period.inputValue(), 'day')
  }
  if (screenshot && process.env.DSH_DESKTOP_KEEP_E2E_ARTIFACTS === '1') await report.screenshot({ path: join(root, screenshot) })
  await growth.locator(':scope > summary').press('Enter')
  if (enableMemoryReview) {
    await personal.getByRole('tab', { name: '记忆', exact: true }).click()
    const memoryMode = personal.locator('[data-memory-card]').getByRole('combobox', { name: '本机记忆复盘', exact: true })
    await memoryMode.waitFor()
    assert.equal(await memoryMode.inputValue(), 'off')
    const [response] = await Promise.all([
      page.waitForResponse(item => new URL(item.url()).pathname === memoryReviewPath && item.request().method() === 'POST'),
      memoryMode.selectOption('active'),
    ])
    assert.equal(response.status(), 200)
    assert.deepEqual(await response.json(), { ok: true, review: { mode: 'active', revision: 1, confirmed: 0, dismissed: 0 } })
  }
  await page.keyboard.press('Escape')
  await settings.waitFor({ state: 'hidden' })
}

async function closeBoardForGrowthReport(board) {
  await board.getByRole('button', { name: '返回对话', exact: true }).click()
  await board.waitFor({ state: 'hidden' })
}

async function verifyGrowthReportWorkflow(page, board, completed, feedbackUrl, settled) {
  const requestsAfterExecution = providerRequests
  const closeRun = () => board.getByRole('dialog').getByRole('button', { name: '关闭', exact: true }).click()

  stage = 'growth report excludes a real approval made without consent'
  await closeRun()
  await closeBoardForGrowthReport(board)
  await verifyNativeGrowthReport(page)

  stage = 'growth report with an authorized needs-work review only'
  await showBoard(page)
  await setReviewMode(page, await openReviewSettings(board, 'off'), 'active', 1, 0, 0)
  await completed().click()
  const review = board.getByRole('region', { name: '成果验收' })
  const needsWork = await postDecision(page, review, '仍需修改', '待修改', 'needs-work', 2)
  assert.ok(Number.isSafeInteger(needsWork.reviewedAt))
  await closeRun()
  await closeBoardForGrowthReport(board)
  await verifyNativeGrowthReport(page, needsWork, { enableMemoryReview: true })

  stage = 'daily and weekly growth report from the current accepted receipt'
  await showBoard(page)
  await completed().click()
  const accepted = await postDecision(page, review, '验收通过', '已验收通过', 'accepted', 3)
  assert.ok(Number.isSafeInteger(accepted.reviewedAt))
  await closeRun()
  await closeBoardForGrowthReport(board)
  await verifyNativeGrowthReport(page, accepted, { switchPeriods: true, memoryReview: true })

  stage = 'growth report reread after restarting Electron'
  await closeIsolatedElectron(app)
  app = undefined
  const restored = await launch()
  await verifyNativeGrowthReport(restored, accepted, { switchPeriods: true, memoryReview: true, screenshot: 'native-growth-report.png' })

  stage = 'growth report stops reading evidence when task review consent is withdrawn'
  const restoredBoard = await showBoard(restored)
  await setReviewMode(restored, await openReviewSettings(restoredBoard, 'active'), 'off', 2, 0, 0)
  await closeBoardForGrowthReport(restoredBoard)
  await verifyNativeGrowthReport(restored, undefined, { memoryReview: true })
  const restoredReceipt = await restored.evaluate(async url => {
    const response = await fetch(url, { cache: 'no-store' })
    if (!response.ok) throw new Error('Task feedback read failed with ' + response.status)
    return response.json()
  }, feedbackUrl)
  assert.deepEqual(restoredReceipt, accepted)
  assert.deepEqual(await ledger(restored), settled)
  assert.equal(modelTurns, 1)
  assert.equal(providerRequests, requestsAfterExecution)
  assert.equal(fixtureError, undefined)
  assert.deepEqual(rendererErrors, [])
  console.log(JSON.stringify({ passed: true, mode: 'source-electron', growthReport: {
    periods: ['day', 'week', 'month', 'day'], utcWindow: true, excludesUnconsentedApproval: true, needsWorkOnlyHidden: true,
    accepted: 1, needsWork: 0, readAfterRestart: true, consentRevoked: true, authorizedMemoryCounts: true,
  }, ledgerUnchanged: true, modelTurns, paidRequests: 0, pageErrors: 0 }))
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

async function verifyPairedEvaluations(page, history, candidate, baseline) {
  stage = 'candidate paired evaluation'
  const firstRequest = evaluationCalls.length
  const isInitial = baseline === undefined
  const fixtureInput = isInitial ? initialEvaluationPrompt : evaluationPrompt
  const fixtureAnswer = isInitial ? initialAnswer : heldOutAnswer
  const baselineVersions = isInitial ? [0] : [0, baseline.version]
  await history.getByRole('button', { name: '候选评测', exact: true }).click()
  const panel = history.getByRole('region', { name: '候选评测' })
  await panel.getByRole('combobox', { name: '评测服务商' }).selectOption(provider)
  await panel.getByRole('combobox', { name: '评测模型' }).selectOption(provider)
  await panel.getByRole('textbox', { name: '评测输入' }).fill(fixtureInput)
  await panel.getByRole('textbox', { name: '预期答案' }).fill(fixtureAnswer)
  const start = panel.getByRole('button', { name: '开始配对评测', exact: true })
  const consent = panel.getByRole('checkbox', { name: '同意向所选模型发起以上请求' })
  for (const [index, baselineVersion] of baselineVersions.entries()) {
    stage = `candidate paired evaluation, baseline v${baselineVersion}: user confirmation`
    await panel.getByRole('combobox', { name: '基线', exact: true }).selectOption(String(baselineVersion))
    const automatic = withAutomaticSkill && baselineVersion !== 0
    const calendar = withCalendarEvaluation && automatic
    if (baselineVersion !== 0) await panel.getByRole('checkbox', { name: '使用该基线的冻结用例' }).check()
    if (calendar) {
      const format = panel.getByRole('combobox', { name: '评测格式' })
      assert.equal(await format.inputValue(), 'calendar-ics')
      assert.equal(await format.isDisabled(), true)
      await panel.getByRole('textbox', { name: '评测输入' }).fill(calendarEvaluationCases[0].input)
      await panel.getByRole('textbox', { name: '预期日历事件（JSON）' }).fill(expectedCalendar(calendarEvaluationCases[0].expected))
    }
    if (automatic) {
      await panel.getByRole('button', { name: '添加用例', exact: true }).click()
      await panel.getByRole('textbox', { name: '评测输入' }).nth(1).fill(calendar ? calendarEvaluationCases[1].input : secondEvaluationPrompt)
      await panel.getByRole('textbox', { name: calendar ? '预期日历事件（JSON）' : '预期答案' }).nth(1)
        .fill(calendar ? expectedCalendar(calendarEvaluationCases[1].expected) : heldOutAnswer)
      await panel.getByRole('combobox', { name: '每个用例的配对次数' }).selectOption('2')
      const consent = panel.getByRole('checkbox', { name: /自动试用/u })
      assert.equal(await consent.isChecked(), false)
      await consent.check()
    }
    assert.equal(await start.isDisabled(), true)
    assert.equal(evaluationCalls.length, firstRequest + index * 2)
    await consent.check()
    stage = `candidate paired evaluation, baseline v${baselineVersion}: response headers`
    const [reply] = await Promise.all([
      page.waitForResponse(item => new URL(item.url()).pathname === evaluationPath && item.request().method() === 'POST'),
      start.click(),
    ])
    if (fixtureError) throw fixtureError
    assert.equal(reply.status(), 200)
    stage = `candidate paired evaluation, baseline v${baselineVersion}: response body`
    let timer
    const { report, automaticRelease } = await Promise.race([
      reply.json(),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Evaluation response body did not finish')), 10_000) }),
    ]).finally(() => clearTimeout(timer))
    assert.equal(report.status, 'completed')
    assert.equal(report.plan.candidateDigest, candidate.digest)
    assert.equal(report.plan.baselineVersion, baselineVersion)
    assert.equal(report.plan.baselineDigest, baselineVersion === 0 ? null : baseline.digest)
    assert.equal(report.plan.grader, calendar ? 'calendar-ics' : undefined)
    assert.deepEqual(automaticRelease, automatic ? { kind: 'transitioned' } : undefined)
    if (baselineVersion !== 0) {
      const frozen = report.plan.holdout
      assert.ok(frozen && frozen.frozenAt > 0)
      assert.deepEqual([frozen.baselineVersion, frozen.baselineDigest, frozen.frozenAfterVersion, frozen.caseCount],
        [baseline.version, baseline.digest, 1, automatic ? 2 : 1])
      assert.equal(frozen.grader, report.plan.grader)
    } else assert.equal(report.plan.holdout, undefined)
    assert.equal(report.unsettled, false)
    const observed = report.observations.map(({ variant, outcome, matched, usage }) => [variant, outcome, matched, usage.totalTokens])
    const pairedCount = automatic ? 4 : 1
    assert.deepEqual(observed.filter(([variant]) => variant === 'baseline'),
      Array.from({ length: pairedCount }, (_, index) =>
        ['baseline', 'stop', calendar && withCalendarReflection && index % calendarEvaluationCases.length === 1, 17]))
    assert.deepEqual(observed.filter(([variant]) => variant === 'candidate'), Array(pairedCount).fill(['candidate', 'stop', true, 17]))
    assert.ok(/^[a-f0-9]{64}$/u.test(report.observations[0].controlsDigest))
    assert.equal(report.observations[0].controlsDigest, report.observations[1].controlsDigest)
    assert.ok(!JSON.stringify(report).includes(fixtureAnswer) && !JSON.stringify(report).includes(fixtureInput))
    if (calendar) {
      const artifacts = new Set()
      assert.equal(calendarEvaluationControls.length, 8, 'One SDK request must cover each preview')
      assert.equal(new Set(calendarEvaluationControls).size, 1, 'Both versions must receive the same preview tool')
      for (const { caseIndex, variant, artifactDigest, outputDigest } of report.observations) {
        const event = calendarEvaluationCases[caseIndex][variant === 'candidate' ? 'expected' : 'baseline']
        assert.equal(outputDigest, createHash('sha256').update(JSON.stringify([event])).digest('hex'), `${caseIndex} ${variant}`)
        assert.match(artifactDigest, /^[a-f0-9]{64}$/u)
        artifacts.add(artifactDigest)
      }
      assert.equal(artifacts.size, 8)
      assert.ok(report.observations.every(sample => sample.reflection === undefined), 'Frozen observations must omit reflection evidence')
      assert.ok(!JSON.stringify(report).includes('项目复核') && !JSON.stringify(report).includes('Review weekend'))
    }
  }
  const expectedCalls = [[], [candidate.body]]
  if (baseline && !withAutomaticSkill) expectedCalls.push([baseline.body], [candidate.body])
  if (baseline && withAutomaticSkill) {
    const additional = evaluationCalls.slice(firstRequest + 2)
    assert.equal(additional.length, 8)
    assert.deepEqual(additional.filter(system => system.includes(baseline.body)), Array(4).fill([baseline.body]))
    assert.deepEqual(additional.filter(system => system.includes(candidate.body)), Array(4).fill([candidate.body]))
  }
  assert.deepEqual(evaluationCalls.slice(firstRequest, firstRequest + expectedCalls.length), expectedCalls)
  stage = 'candidate paired evaluation: rendered receipts'
  const summaries = panel.locator('summary').filter({ hasText: '评测已完成' })
  await summaries.nth(baselineVersions.length - 1).waitFor()
  assert.equal(await summaries.count(), baselineVersions.length)
  if (withCalendarEvaluation && baseline) assert.equal(await summaries.filter({ hasText: '日历文件（.ics）' }).count(), 1)
  for (const [index, summary] of (await summaries.all()).entries()) {
    await summary.click()
    const receipt = summary.locator('..')
    const sample = withAutomaticSkill && baseline && index === 0 ? 4 : 1
    const baselineMatches = withCalendarReflection && sample === 4 ? 2 : 0
    await receipt.getByText('基线匹配 ' + baselineMatches + ' / ' + sample + '，候选匹配 ' + sample + ' / ' + sample, { exact: true }).waitFor()
    await receipt.getByText('已报告输入 ' + (22 * sample) + ' / 输出 ' + (12 * sample) + ' Token', { exact: true }).waitFor()
  }
  stage = 'repeated task acceptance and revocation'
}

async function readSkillCandidate(page, version) {
  return page.evaluate(async url => {
    const reply = await fetch(url)
    if (!reply.ok) throw new Error('Missing skill candidate version')
    return reply.json()
  }, `${candidatePath}?name=${trialName}&version=${version}`)
}

async function evaluationWire(page, input) {
  return page.evaluate(async ({ path, input }) => {
    const reply = await fetch(path, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(input),
    })
    return { status: reply.status, payload: await reply.json() }
  }, { path: evaluationPath, input })
}

async function assertExhaustedEvaluationBudget(page, probe, replay, receipt) {
  const before = providerRequests
  const budget = { limit: 48, remaining: 0, windowMs: 86_400_000 }
  const listing = await page.evaluate(async path => {
    const reply = await fetch(path)
    if (!reply.ok) throw new Error('Missing evaluation budget')
    return reply.json()
  }, `${evaluationPath}?name=${probe.name}&version=${probe.version}`)
  assert.deepEqual(listing.budget, budget)
  assert.deepEqual(await evaluationWire(page, probe), {
    status: 429, payload: { code: 'skill-evaluation-budget-exhausted', budget: { ...budget, requested: 2 } },
  })
  assert.deepEqual(await evaluationWire(page, replay), { status: 200, payload: { report: receipt } })
  assert.equal(providerRequests, before, 'A budget rejection or an idempotent retry must not call the provider')
}

async function exhaustEvaluationBudget(page) {
  stage = 'candidate evaluation: exhaust the rolling request allowance'
  assert.equal(evaluationCalls.length, 6)
  const [first, second] = await Promise.all([readSkillCandidate(page, 1), readSkillCandidate(page, 2)])
  const common = { name: trialName, provider, model: provider, repetitions: 3, approved: true }
  const firstRun = { ...common, id: randomUUID(), version: 1, digest: first.digest, baselineVersion: 0,
    cases: Array.from({ length: 4 }, () => ({ input: initialEvaluationPrompt, expected: initialAnswer })) }
  const replay = { ...common, id: randomUUID(), version: 2, digest: second.digest, baselineVersion: 1,
    cases: Array.from({ length: 3 }, () => ({ input: evaluationPrompt, expected: heldOutAnswer })) }
  const firstResult = await evaluationWire(page, firstRun)
  assert.equal(firstResult.status, 200)
  assert.equal(firstResult.payload.report.status, 'completed')
  assert.equal(firstResult.payload.report.observations.length, 24)
  const replayResult = await evaluationWire(page, replay)
  assert.equal(replayResult.status, 200)
  const receipt = replayResult.payload.report
  assert.equal(receipt.status, 'completed')
  assert.equal(receipt.observations.length, 18)
  assert.equal(evaluationCalls.length, 48)
  const probe = { ...replay, id: randomUUID(), repetitions: 1, cases: replay.cases.slice(0, 1) }
  await assertExhaustedEvaluationBudget(page, probe, replay, receipt)
  return { probe, replay, receipt }
}

async function freezeSkillHoldout(page, history, baseline) {
  stage = 'freeze the v1 evaluation suite before creating v2'
  const requests = providerRequests
  const panel = history.getByRole('region', { name: '候选评测' })
  await panel.getByRole('button', { name: '冻结用例供后续版本使用', exact: true }).click()
  if (withCalendarEvaluation) await panel.getByRole('combobox', { name: '评测格式' }).selectOption('calendar-ics')
  const expectedField = withCalendarEvaluation ? '预期日历事件（JSON）' : '预期答案'
  await panel.getByRole('textbox', { name: '评测输入' }).fill(withCalendarEvaluation ? calendarEvaluationCases[0].input : evaluationPrompt)
  await panel.getByRole('textbox', { name: expectedField }).fill(withCalendarEvaluation ? expectedCalendar(calendarEvaluationCases[0].sample) : heldOutAnswer)
  if (withAutomaticSkill) {
    await panel.getByRole('button', { name: '添加用例', exact: true }).click()
    await panel.getByRole('textbox', { name: '评测输入' }).nth(1).fill(withCalendarEvaluation ? calendarEvaluationCases[1].input : secondEvaluationPrompt)
    await panel.getByRole('textbox', { name: expectedField }).nth(1).fill(withCalendarEvaluation ? expectedCalendar(calendarEvaluationCases[1].sample) : heldOutAnswer)
  }
  await panel.getByRole('checkbox', { name: '同意冻结这些用例' }).check()
  const [reply] = await Promise.all([
    page.waitForResponse(item => new URL(item.url()).pathname === evaluationPath && item.request().method() === 'POST'),
    panel.getByRole('button', { name: '冻结这组用例', exact: true }).click(),
  ])
  assert.equal(reply.status(), 200)
  const { holdout } = await reply.json()
  assert.deepEqual([holdout.baselineVersion, holdout.baselineDigest, holdout.frozenAfterVersion, holdout.caseCount],
    [baseline.version, baseline.digest, 1, withAutomaticSkill ? 2 : 1])
  assert.equal(holdout.grader, withCalendarEvaluation ? 'calendar-ics' : undefined)
  assert.equal(providerRequests, requests, 'Freezing the existing suite must not call a provider')
}

async function fillEpubCases(panel) {
  await panel.getByRole('button', { name: '添加用例', exact: true }).click()
  for (const [index, fixture] of epubFixtures.entries()) {
    await panel.getByRole('textbox', { name: '评测输入' }).nth(index).fill(fixture.input)
    await panel.getByRole('textbox', { name: '预期电子书（JSON）' }).nth(index).fill(fixture.expected)
  }
}

async function freezeEpubHoldout(page, history, baseline) {
  stage = 'freeze the EPUB references before the revision'
  const before = providerRequests
  await history.getByRole('button', { name: '候选评测', exact: true }).click()
  const panel = history.getByRole('region', { name: '候选评测' })
  await panel.getByRole('button', { name: '冻结用例供后续版本使用', exact: true }).click()
  await panel.getByRole('combobox', { name: '评测格式' }).selectOption('book-epub')
  await fillEpubCases(panel)
  const freeze = panel.getByRole('button', { name: '冻结这组用例', exact: true })
  assert.equal(await freeze.isDisabled(), true)
  await panel.getByRole('checkbox', { name: '同意冻结这些用例' }).check()
  const [reply] = await Promise.all([
    page.waitForResponse(item => new URL(item.url()).pathname === evaluationPath && item.request().method() === 'POST'),
    freeze.click(),
  ])
  assert.equal(reply.status(), 200)
  const { holdout } = await reply.json()
  assert.deepEqual([holdout.baselineVersion, holdout.baselineDigest, holdout.frozenAfterVersion, holdout.caseCount, holdout.grader],
    [baseline.version, baseline.digest, baseline.version, epubFixtures.length, 'book-epub'])
  assert.equal(providerRequests, before)
  return holdout
}

async function verifyEpubPairedEvaluation(page, history, candidate, baseline, holdout) {
  stage = 'compare the two frozen book cases with the real EPUB preview'
  const before = providerRequests
  await history.getByRole('button', { name: '候选评测', exact: true }).click()
  const panel = history.getByRole('region', { name: '候选评测' })
  await panel.getByRole('combobox', { name: '评测服务商' }).selectOption(provider)
  await panel.getByRole('combobox', { name: '评测模型' }).selectOption(provider)
  await panel.getByRole('combobox', { name: '基线', exact: true }).selectOption(String(baseline.version))
  await panel.getByRole('checkbox', { name: '使用该基线的冻结用例' }).check()
  const format = panel.getByRole('combobox', { name: '评测格式' })
  assert.equal(await format.inputValue(), 'book-epub')
  assert.equal(await format.isDisabled(), true)
  await fillEpubCases(panel)
  const start = panel.getByRole('button', { name: '开始配对评测', exact: true })
  assert.equal(await start.isDisabled(), true)
  assert.equal(providerRequests, before)
  await panel.getByRole('checkbox', { name: '同意向所选模型发起以上请求' }).check()
  const [reply] = await Promise.all([
    page.waitForResponse(item => new URL(item.url()).pathname === evaluationPath && item.request().method() === 'POST'),
    start.click(),
  ])
  if (fixtureError) throw fixtureError
  assert.equal(reply.status(), 200)
  const request = reply.request().postDataJSON()
  const { report, automaticRelease } = await reply.json()
  assert.equal(report.status, 'completed')
  assert.equal(report.unsettled, false)
  assert.equal(automaticRelease, undefined)
  assert.equal(report.plan.candidateDigest, candidate.digest)
  assert.equal(report.plan.baselineDigest, baseline.digest)
  assert.equal(report.plan.repetitions, 1)
  assert.equal(report.plan.grader, 'book-epub')
  assert.deepEqual(report.plan.holdout, holdout)
  const expectedOrder = [[0, 'baseline', false], [0, 'candidate', true], [1, 'candidate', false], [1, 'baseline', true]]
  assert.deepEqual(report.observations.map(({ caseIndex, variant, matched }) => [caseIndex, variant, matched]), expectedOrder)
  assert.deepEqual(epubEvaluationCalls.map(({ caseIndex, variant }) => [caseIndex, variant]),
    expectedOrder.map(([caseIndex, variant]) => [caseIndex, variant]))
  assert.equal(new Set(epubEvaluationCalls.map(call => call.tools)).size, 1)
  assert.equal(new Set(report.observations.map(sample => sample.controlsDigest)).size, 1)
  assert.equal(new Set(report.observations.map(sample => sample.artifactDigest)).size, 4)
  for (const sample of report.observations) {
    assert.equal(sample.outcome, 'stop')
    assert.equal(sample.usage.totalTokens, 17)
    assert.match(sample.controlsDigest, /^[0-9a-f]{64}$/u)
    assert.match(sample.artifactDigest, /^[0-9a-f]{64}$/u)
    assert.equal(sample.outputDigest, epubDigest(epubEvaluationCases[sample.caseIndex][sample.variant]))
    assert.equal(sample.reflection, undefined)
  }
  assert.deepEqual(await evaluationWire(page, { ...request, approved: false }), {
    status: 400, payload: { code: 'invalid-skill-evaluation' },
  })
  const swapped = { ...request, id: randomUUID(), cases: [...request.cases].reverse() }
  assert.deepEqual(await evaluationWire(page, swapped), { status: 409, payload: { code: 'skill-evaluation-holdout-conflict' } })
  assert.deepEqual(await evaluationWire(page, request), { status: 200, payload: { report } })
  assert.equal(providerRequests, before + 4)
  const summary = panel.locator('summary').filter({ hasText: /评测已完成.*电子书（\.epub）/u })
  await summary.waitFor()
  await summary.click()
  await summary.locator('..').getByText('基线匹配 1 / 2，候选匹配 1 / 2', { exact: true }).waitFor()
  return { request, report, holdout }
}

async function verifyRestoredEpubEvaluation(page, board, { request, report, holdout }) {
  stage = 'read the frozen EPUB receipt and budget after restart'
  const before = providerRequests
  const listing = await page.evaluate(async path => {
    const reply = await fetch(path)
    if (!reply.ok) throw new Error('Missing restarted EPUB evaluation history')
    return reply.json()
  }, `${evaluationPath}?name=${request.name}&version=${request.version}`)
  assert.deepEqual(listing.reports, [report])
  assert.deepEqual(listing.eligibleHoldouts, [holdout])
  assert.deepEqual(listing.budget, { limit: 48, remaining: 44, windowMs: 86_400_000 })
  assert.deepEqual(await evaluationWire(page, request), { status: 200, payload: { report } })
  const { settings, history } = await openTrialDetails(page, board, request.version)
  await history.getByRole('button', { name: '候选评测', exact: true }).click()
  await history.getByRole('region', { name: '候选评测' }).locator('summary').filter({ hasText: '电子书（.epub）' }).waitFor()
  await settings.dialog.getByRole('button', { name: '关闭', exact: true }).click()
  assert.equal(providerRequests, before)
}

async function openCalendarReflection(page, history, candidate) {
  stage = 'run two training inputs distinct from the frozen calendar suite'
  const panel = history.getByRole('region', { name: '候选评测' })
  await panel.getByRole('button', { name: '返回配对评测', exact: true }).click()
  await panel.getByRole('combobox', { name: '评测服务商' }).selectOption(provider)
  await panel.getByRole('combobox', { name: '评测模型' }).selectOption(provider)
  await panel.getByRole('combobox', { name: '评测格式' }).selectOption('calendar-ics')
  await panel.getByRole('button', { name: '添加用例', exact: true }).click()
  for (const [index, row] of calendarReflectionCases.entries()) {
    await panel.getByRole('textbox', { name: '评测输入' }).nth(index).fill(row.input)
    await panel.getByRole('textbox', { name: '预期日历事件（JSON）' }).nth(index).fill(expectedCalendar(row.expected))
  }
  const revise = panel.getByRole('button', { name: '按评测建议修订', exact: true })
  assert.equal(await revise.count(), 0)
  const open = panel.getByRole('button', { name: '开始配对评测', exact: true })
  assert.equal(await open.isDisabled(), true)
  await panel.getByRole('checkbox', { name: '同意向所选模型发起以上请求' }).check()
  const [reply] = await Promise.all([
    page.waitForResponse(item => new URL(item.url()).pathname === evaluationPath && item.request().method() === 'POST'),
    open.click(),
  ])
  if (fixtureError) throw fixtureError
  assert.equal(reply.status(), 200)
  const { report } = await reply.json()
  assert.equal(report.status, 'completed')
  assert.equal(report.plan.holdout, undefined)
  assert.equal(report.plan.version, 1)
  assert.equal(report.plan.grader, 'calendar-ics')
  assert.equal(report.observations.length, 4)
  const diagnosed = report.observations.filter(sample => sample.variant === 'candidate')
  assert.deepEqual(diagnosed.map(sample => [sample.matched, sample.reflection?.failure]), [
    [false, 'calendar-utc-offset'], [false, 'calendar-utc-offset'],
  ])
  assert.deepEqual(reflectionEvaluationCalls.filter(system => system.length > 0), [[candidate.body], [candidate.body]])
  assert.deepEqual(reflectionEvaluationCalls.filter(system => system.length === 0), [[], []])
  await revise.waitFor()
  if (withIdleSkillOptimization) return report.id
  stage = 'open the evidence-backed edit in the existing candidate form'
  const requests = providerRequests
  await revise.click()
  assert.equal(providerRequests, requests, 'Opening the local revision must not dispatch another model request')
  assert.equal(await history.getByRole('button', { name: trialName + ' v2', exact: true }).count(), 0)
  return report.id
}

function skillOptimizationUrl() {
  return `${skillOptimizationPath}?${new URLSearchParams({ name: trialName, version: '1' })}`
}

async function readIdleSkillOptimization(page) {
  return page.evaluate(async path => {
    const response = await fetch(path, { cache: 'no-store', signal: AbortSignal.timeout(5_000) })
    if (!response.ok) throw new Error('Idle skill optimization status: HTTP ' + response.status)
    return response.json()
  }, skillOptimizationUrl())
}

async function verifyIdleSkillOptimization(page, history, baseline) {
  stage = 'authorize one idle experiment for the frozen calendar cases'
  const panel = history.getByRole('region', { name: '候选评测' })
  assert.deepEqual(await readIdleSkillOptimization(page), { status: null, available: true })
  await panel.getByTestId('skill-idle-optimization').click()
  await panel.getByRole('combobox', { name: '评测服务商' }).selectOption(provider)
  await panel.getByRole('combobox', { name: '评测模型' }).selectOption(provider)
  const cases = calendarEvaluationCases.map(({ input, sample }) => ({ input, expected: expectedCalendar(sample) }))
  for (const [index, row] of cases.entries()) {
    await panel.getByRole('textbox', { name: '评测输入' }).nth(index).fill(row.input)
    await panel.getByRole('textbox', { name: '预期日历事件（JSON）' }).nth(index).fill(row.expected)
  }
  const submit = panel.getByRole('button', { name: '授权一次空闲优化', exact: true })
  const consent = panel.getByRole('checkbox', { name: '同意在空闲时发起以上请求' })
  assert.equal(await consent.isChecked(), false)
  assert.equal(await submit.isDisabled(), true)
  const beforeOptimization = providerRequests
  await consent.check()
  const [reply] = await Promise.all([
    page.waitForResponse(item => new URL(item.url()).pathname === skillOptimizationPath && item.request().method() === 'POST'),
    submit.click(),
  ])
  assert.equal(reply.status(), 200)
  const approval = reply.request().postDataJSON()
  assert.deepEqual(approval, {
    kind: 'arm', id: approval.id, name: baseline.name, version: baseline.version, digest: baseline.digest,
    provider, model: provider, cases, approved: true,
  })
  const armed = await reply.json()
  assert.equal(armed.available, true)
  assert.deepEqual(
    [armed.status.id, armed.status.name, armed.status.version, armed.status.state, armed.status.maxRequests],
    [approval.id, baseline.name, baseline.version, 'queued', 8],
  )
  assert.ok(!JSON.stringify(armed).includes(cases[0].input) && !Object.hasOwn(armed.status, 'authorizationKey'))
  await panel.getByTestId('skill-idle-optimization-status').getByText('等待空闲', { exact: true }).waitFor()

  const replay = await page.evaluate(async ({ path, approval }) => {
    const response = await fetch(path, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(approval),
      signal: AbortSignal.timeout(5_000),
    })
    return { status: response.status, body: await response.json() }
  }, { path: skillOptimizationPath, approval })
  assert.deepEqual(replay, { status: 200, body: armed })
  assert.equal(providerRequests, beforeOptimization, 'Approving or replaying an idle plan must not dispatch inline')

  stage = 'idle optimization stays queued while the system is active'
  await setReviewDeviceState('active', false)
  await waitForReviewDeviceCheck('active:15')
  assert.equal((await readIdleSkillOptimization(page)).status.state, 'queued')
  assert.equal(providerRequests, beforeOptimization)

  stage = 'idle optimization stays queued on battery'
  await setReviewDeviceState('idle', true)
  await waitForReviewDeviceCheck('battery')
  assert.equal((await readIdleSkillOptimization(page)).status.state, 'queued')
  assert.equal(providerRequests, beforeOptimization)

  stage = 'idle on AC runs one frozen comparison, then activates the verified candidate'
  await setReviewDeviceState('idle', false)
  await waitForReviewDeviceCheck('idle:15')
  const completed = await waitForAsyncPageFunction(page, async ({ url, id }) => {
    const response = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(5_000) })
    if (!response.ok) throw new Error('Idle skill optimization status: HTTP ' + response.status)
    const { status } = await response.json()
    return status?.id === id && status.state !== 'running' && status.state !== 'queued' ? status : undefined
  }, { url: skillOptimizationUrl(), id: approval.id }, { timeout: 95_000, polling: 1_000 })
  await setReviewDeviceState('active', false)
  if (fixtureError) throw fixtureError
  assert.deepEqual(
    [completed.state, completed.candidateVersion, completed.release, completed.maxRequests],
    ['completed', 2, 'transitioned', 8],
  )
  assert.equal(providerRequests, beforeOptimization + 8, 'One authorization must dispatch exactly eight fixture requests')
  await panel.getByRole('button', { name: '刷新记录', exact: true }).click()
  await panel.getByTestId('skill-idle-optimization-status').getByText('空闲优化已完成', { exact: true }).waitFor()
  return completed
}

async function changeTrial(page, history, action, revision, fromVersion, toVersion, trackUsage = false) {
  stage = `skill trial: ${action}, revision ${revision}`
  const label = { enable: '启用试用', restore: '恢复此版本', disable: '停用试用' }[action]
  const region = history.getByRole('region', { name: '技能试用', exact: true })
  await region.getByRole('button', { name: label, exact: true }).click()
  const confirm = history.getByRole('alertdialog', { name: new RegExp(label, 'u') })
  if (action !== 'disable') {
    const consent = confirm.getByRole('checkbox', { name: /在本机记录该次试用/u })
    assert.equal(await consent.isChecked(), false)
    if (trackUsage) await consent.check()
  }
  const [reply] = await Promise.all([
    page.waitForResponse(item => new URL(item.url()).pathname === releasePath && item.request().method() === 'POST'),
    confirm.getByRole('button', { name: label, exact: true }).click(),
  ])
  assert.equal(reply.status(), 200)
  const { event } = await reply.json()
  assert.equal(event.revision, revision)
  assert.equal(event.action, action)
  assert.equal(event.fromVersion, fromVersion)
  assert.equal(event.toVersion, toVersion)
  if (action === 'enable') assert.equal(typeof event.evaluationId, 'string')
  await region.getByRole('status').getByText(toVersion === null ? '暂无试用版本' : `正在试用 v${toVersion}`, { exact: true }).waitFor()
}

async function verifyTrialInvocation(page, expected, {
  cwd = workspace, sessionId, invoke = true, visible = expected.length > 0, checkBefore = true,
} = {}) {
  stage = 'skill trial: official session catalog and invocation'
  sessionId ??= (await rpc(page, 'session/create', { cwd, agentPreset: 'standard' })).sessionId
  if (checkBefore) {
    const deadline = Date.now() + 10_000
    let listed
    do {
      const catalog = await rpc(page, 'skills/list', { sessionId })
      listed = catalog.skills.some(skill => skill.name === trialName)
      if (listed === visible) break
      await page.waitForTimeout(150)
    } while (Date.now() < deadline)
    assert.equal(listed, visible)
  }
  const before = await rpc(page, 'session/state', { sessionId })
  const offset = trialCalls.length
  const input = `${invoke ? `/${trialName} ` : ''}Check synthetic worksheet turn ${offset + 1}.`
  trialPrompt = input
  try {
    assert.equal((await rpc(page, 'session/prompt', {
      sessionId, requestId: randomUUID(), mode: 'queue', content: [{ type: 'text', text: input }],
    })).accepted, true)
    const completed = await rpc(page, 'session/wait', { sessionId, timeoutMs: 15_000, afterSeq: before.cursor })
    if (fixtureError) throw fixtureError
    assert.equal(completed.reason, 'idle')
    assert.deepEqual(trialCalls.slice(offset), [expected])
  } finally { trialPrompt = undefined }
  const history = await rpc(page, 'session/events', { address: { kind: 'session', sessionId }, maxMessages: 48 })
  const durable = JSON.stringify(history)
  assert.ok(durable.includes(input))
  assert.ok(!durable.includes(originalSkillLine) && !durable.includes(updatedSkillLine), 'Private trial instructions entered durable history')
  return sessionId
}

async function waitForTrialUsage(page, expected) {
  return waitForAsyncPageFunction(page, async ({ path, expected }) => {
    const response = await fetch(path, { cache: 'no-store' })
    if (!response.ok) return undefined
    const { state } = await response.json()
    return Object.entries(expected).every(([key, value]) => state.usage?.[key] === value) ? state.usage : undefined
  }, { path: `${releasePath}?name=${trialName}&version=1`, expected }, { timeout: 10_000, polling: 150 })
}

async function executeObservedBoardTask(page, board, observedTitle, expectedInstructions) {
  stage = 'trial evidence from Task Board execution ' + observedTitle
  const observedPrompt = `/${trialName} Check the authorized worksheet for ${observedTitle}.`
  const writes = []
  const recordWrite = (request, status) => {
    if (request.method() === 'PUT' && new URL(request.url()).pathname === '/api/dsh-task-board/v3') {
      writes.push({ status, revision: request.postDataJSON()?.revision })
    }
  }
  const onResponse = response => recordWrite(response.request(), response.status())
  const onRequestFailed = request => recordWrite(request, request.failure()?.errorText)
  page.on('response', onResponse).on('requestfailed', onRequestFailed)
  await board.getByRole('button', { name: /新建任务/u }).click()
  const create = board.getByRole('dialog', { name: '新建任务' })
  await create.getByRole('textbox', { name: '标题', exact: true }).fill(observedTitle)
  await create.getByRole('textbox', { name: '执行指令', exact: true }).fill(observedPrompt)
  await create.getByRole('button', { name: '创建', exact: true }).click()
  await board.getByRole('button', { name: new RegExp(observedTitle, 'u') }).click()
  const offset = trialCalls.length
  const completed = board.locator('button[data-status="done"]').filter({ hasText: observedTitle })
  const detail = board.getByRole('dialog')
  trialPrompt = observedPrompt
  let execution
  try {
    await detail.getByRole('button', { name: '执行', exact: true }).click().catch(async error => {
      const notices = await detail.locator('[data-persistence]').evaluateAll(elements => elements.map(element => ({
        state: element.getAttribute('data-persistence'), text: element.textContent,
      }))).catch(() => [])
      const ledger = await page.evaluate(async title => {
        const reply = await fetch('/api/dsh-task-board/v3', { cache: 'no-store' })
        if (!reply.ok) return { status: reply.status }
        const doc = await reply.json()
        const task = doc.tasks.find(row => row.title === title)
        return { revision: doc.revision, task: task?.status ?? null, executions: task?.executions.length ?? 0 }
      }, observedTitle).catch(() => undefined)
      console.error('Task execution fixture state', JSON.stringify({ notices, ledger, writes }))
      throw error
    })
    await completed.waitFor({ timeout: 45_000 })
    execution = await waitForAsyncPageFunction(page, async title => {
      const reply = await fetch('/api/dsh-task-board/v3')
      if (!reply.ok) return undefined
      const doc = await reply.json()
      const task = doc.tasks.find(row => row.title === title)
      const run = task?.executions.at(-1)
      const evidenceId = task?.runs?.at(-1)?.evidenceId
      return run?.result === 'succeeded' && doc.evidences.some(row => row.evidenceId === evidenceId) ? run : undefined
    }, observedTitle)
    assert.deepEqual(trialCalls.slice(offset), [expectedInstructions])
  } finally {
    trialPrompt = undefined
    page.off('response', onResponse).off('requestfailed', onRequestFailed)
  }
  const history = await rpc(page, 'session/events', { address: { kind: 'session', sessionId: execution.sessionId }, maxMessages: 48 })
  const inputs = history.records.filter(({ event }) => event.type === 'user/message' && event.data.source.kind === 'user')
  assert.ok(inputs.some(({ event }) => event.data.source.rpcId === execution.id && JSON.stringify(event.data.content).includes(observedPrompt)))
  assert.ok(!JSON.stringify(history).includes(originalSkillLine) && !JSON.stringify(history).includes(updatedSkillLine))
  return { execution, completed }
}

async function verifyObservedBoardTask(page, board) {
  const { execution, completed } = await executeObservedBoardTask(page, board, 'Synthetic observed trial task', [originalSkillLine])
  await waitForTrialUsage(page, { recording: true, calls: 4, completed: 4, accepted: 0, needsWork: 0 })
  await completed.click()
  const review = board.getByRole('region', { name: '成果验收' })
  await postDecision(page, review, '仍需修改', '待修改', 'needs-work', 1)
  await waitForTrialUsage(page, { calls: 4, accepted: 0, needsWork: 1 })
  await postDecision(page, review, '验收通过', '已验收通过', 'accepted', 2)
  await waitForTrialUsage(page, { calls: 4, accepted: 1, needsWork: 0 })
  await board.getByRole('dialog').getByRole('button', { name: '关闭', exact: true }).click()
  await verifyTrialInvocation(page, [originalSkillLine], { sessionId: execution.sessionId })
  await waitForTrialUsage(page, { calls: 5, accepted: 1, needsWork: 0 })
}

const trialVersionPath = version => `${releasePath}?name=${trialName}&version=${version}`

async function waitForAutomaticState(page, expected, status) {
  return waitForAsyncPageFunction(page, async ({ path, expected, status }) => {
    const reply = await fetch(path, { cache: 'no-store' })
    if (!reply.ok) return undefined
    const { state } = await reply.json()
    if (state.current?.version !== expected) return undefined
    if (status === 'rollback') return state.history.find(event => event.automatic === 'rollback' && event.fromVersion === 2 && event.toVersion === expected)
    return state.automatic?.status === status ? state : undefined
  }, { path: trialVersionPath(expected), expected, status }, { timeout: 10_000, polling: 150 })
}

async function openTrialDetails(page, board, version) {
  const settings = await openReviewSettings(board, 'off')
  await settings.dialog.getByRole('button', { name: '技能候选版本', exact: true }).click()
  const history = settings.dialog.getByRole('region', { name: '技能候选版本', exact: true })
  await history.getByRole('button', { name: trialName + ' v' + version, exact: true }).click()
  return { settings, history }
}

async function verifyAutomaticSkillLifecycle(page, board, sessionId) {
  const outcomes = ['accepted', 'accepted', 'needs-work', 'needs-work']
  for (const [index, decision] of outcomes.entries()) {
    const { completed } = await executeObservedBoardTask(page, board, 'Synthetic automatic trial task ' + (index + 1),
      [originalSkillLine, updatedSkillLine])
    await completed.click()
    const review = board.getByRole('region', { name: '成果验收' })
    await postDecision(page, review, decision === 'accepted' ? '验收通过' : '仍需修改',
      decision === 'accepted' ? '已验收通过' : '待修改', decision, 1)
    await board.getByRole('dialog').getByRole('button', { name: '关闭', exact: true }).click()
    if (index === 1) {
      stage = 'automatic trial becomes stable after its second accepted execution'
      const stable = await waitForAutomaticState(page, 2, 'stable')
      assert.deepEqual([stable.automatic.accepted, stable.automatic.needsWork], [2, 0])
      const { settings, history } = await openTrialDetails(page, board, 2)
      await history.getByRole('status').getByText('已启用稳定版 v2', { exact: true }).waitFor()
      await settings.dialog.getByRole('button', { name: '关闭', exact: true }).click()
      stage = 'stable skill with verified counts in both Growth Center entries'
      const beforeGrowth = providerRequests
      await verifyLocalGrowth(page, '已关闭', undefined, undefined, undefined, 'stable')
      assert.equal(providerRequests, beforeGrowth)
      board = await showBoard(page)
    }
  }
  stage = 'automatic rollback after the second separate needs-work execution'
  const rollback = await waitForAutomaticState(page, 1, 'rollback')
  assert.equal(rollback.revision, 3)
  stage = 'restored version and recovery in both Growth Center entries'
  const beforeGrowth = providerRequests
  await verifyLocalGrowth(page, '已关闭', undefined, undefined, undefined, 'rollback')
  assert.equal(providerRequests, beforeGrowth)
  await showBoard(page)
  await verifyTrialInvocation(page, [originalSkillLine], { sessionId })
}

async function verifySkillCandidateVersions(page, dialog, repeats, executions, sessionId) {
  const name = trialName
  const description = 'Reconcile one report after an approved review'
  const toolInstructions = withEpubEvaluation ? epubSkillLine : withCalendarEvaluation ? calendarSkillLine : undefined
  const body = `## Steps\nRead the report.\n\n## Acceptance\n${originalSkillLine}${toolInstructions ? '\n' + toolInstructions : ''}`
  let updatedBody = `${body}\n${withEpubEvaluation ? epubRevisionLine : updatedSkillLine}`
  const editor = dialog.getByRole('region', { name: '创建技能草案', exact: true })
  const history = dialog.getByRole('region', { name: '技能候选版本', exact: true })
  async function save(reason, version, reflectionEvaluationId) {
    await editor.getByRole('textbox', { name: '保存候选版本的说明' }).fill(reason)
    const [reply] = await Promise.all([
      page.waitForResponse(item => new URL(item.url()).pathname === candidatePath && item.request().method() === 'POST'),
      editor.getByRole('button', { name: '保存候选版本', exact: true }).click(),
    ])
    assert.equal(reply.status(), 200)
    assert.equal(reply.request().postDataJSON().reflectionEvaluationId, reflectionEvaluationId)
    assert.deepEqual(await reply.json(), { version })
    await dialog.getByRole('status').getByText(`已保存候选版本 v${version}`, { exact: true }).waitFor()
  }
  await repeats.getByRole('button', { name: '创建技能草案', exact: true }).click()
  await editor.getByRole('textbox', { name: /^技能名称/u }).fill(name)
  await editor.getByRole('textbox', { name: '触发描述' }).fill(description)
  const instructions = editor.getByRole('textbox', { name: '执行步骤和验收条件' })
  await instructions.fill(body)
  await save('Record the repeatable checks', 1)
  assert.equal(await repeats.locator('[data-task-skill-opportunity]').count(), 0)
  await history.getByRole('button', { name: `${name} v1`, exact: true }).click()
  await history.getByText('有效验收来源 2', { exact: true }).waitFor()
  const draftCatalog = await rpc(page, 'skills/list', { sessionId })
  assert.ok(Array.isArray(draftCatalog.skills) && draftCatalog.skills.every(skill => skill.name !== name))
  const initial = await readSkillCandidate(page, 1)
  assert.equal(initial.body, body)
  let epubHoldout
  let trialSessionId
  if (withEpubEvaluation) epubHoldout = await freezeEpubHoldout(page, history, initial)
  else {
    await verifyPairedEvaluations(page, history, initial)
    await freezeSkillHoldout(page, history, initial)
    await changeTrial(page, history, 'enable', 1, null, 1, true)
    trialSessionId = await verifyTrialInvocation(page, [originalSkillLine])
    await verifyTrialInvocation(page, [], { sessionId: trialSessionId, invoke: false, visible: true })
  }
  let idleOptimization
  if (withIdleSkillOptimization) {
    await openCalendarReflection(page, history, initial)
    idleOptimization = await verifyIdleSkillOptimization(page, history, initial)
    updatedBody = (await readSkillCandidate(page, 2)).body
    assert.ok(updatedBody.startsWith(body + '\n') && updatedBody.includes(updatedSkillLine))
  } else if (withCalendarReflection) {
    const evaluationId = await openCalendarReflection(page, history, initial)
    await instructions.waitFor()
    updatedBody = await instructions.inputValue()
    assert.ok(updatedBody.startsWith(body + '\n') && updatedBody.includes(updatedSkillLine))
    const beforeSave = providerRequests
    await save('Correct both UTC endpoints using the recorded failures', 2, evaluationId)
    assert.equal(providerRequests, beforeSave, 'Saving a local reflection must not dispatch model requests')
  } else {
    await history.getByRole('button', { name: '修订此版本', exact: true }).click()
    assert.equal(await instructions.inputValue(), body)
    await instructions.fill(updatedBody)
    await save(withEpubEvaluation ? 'Preserve the book chapter order' : 'Require the independent subtotal check', 2)
  }
  await history.getByRole('button', { name: `${name} v2`, exact: true }).click()
  await history.getByRole('button', { name: '对照上一版', exact: true }).click()
  const earlier = history.locator('pre[aria-label="SKILL.md v1"]')
  const current = history.locator('pre[aria-label="SKILL.md v2"]')
  assert.ok((await earlier.textContent()).endsWith(body + '\n'))
  const manifest = await current.textContent()
  assert.ok(manifest.endsWith(updatedBody + '\n') && !manifest.includes(prompt))
  assert.deepEqual(parseSkillFrontmatter(manifest), { name, description })
  const detail = await readSkillCandidate(page, 2)
  assert.equal(detail.digest, createHash('sha256').update(manifest).digest('hex'))
  assert.deepEqual(detail.sources.map(source => source.executionId), executions)
  assert.equal(initial.digest, createHash('sha256').update(await earlier.textContent()).digest('hex'))
  if (withEpubEvaluation) return { name, epubEvaluation: await verifyEpubPairedEvaluation(page, history, detail, initial, epubHoldout) }
  if (!withIdleSkillOptimization) await verifyPairedEvaluations(page, history, detail, initial)
  const destination = await prepareSkillDownload(page, `${name}-v2.zip`)
  await history.getByRole('link', { name: '导出草案 ZIP', exact: true }).click()
  assert.equal(await readDownloadedSkill(destination, name), manifest)
  await assert.rejects(readFile(join(home, 'skills', name, 'SKILL.md')), { code: 'ENOENT' })
  if (!withAutomaticSkill) await changeTrial(page, history, 'enable', 2, 1, 2)
  await verifyTrialInvocation(page, [originalSkillLine, updatedSkillLine], { sessionId: trialSessionId })
  const collisionWorkspace = join(root, 'existing-skill-workspace')
  const skillDirectory = join(collisionWorkspace, '.dsh', 'skills', name)
  await mkdir(skillDirectory, { recursive: true })
  const collisionManifest = `---\nname: ${name}\ndescription: Workspace instructions\n---\n\n${collisionLine}\n`
  await writeFile(join(skillDirectory, 'SKILL.md'), collisionManifest)
  await verifyTrialInvocation(page, [collisionLine], { cwd: collisionWorkspace })
  assert.equal(await readFile(join(skillDirectory, 'SKILL.md'), 'utf8'), collisionManifest)
  if (withAutomaticSkill) return { name, trialSessionId, idleOptimization }
  await history.getByRole('button', { name: `${name} v1`, exact: true }).click()
  await changeTrial(page, history, 'restore', 3, 2, 1, true)
  await verifyTrialInvocation(page, [originalSkillLine], { sessionId: trialSessionId })
  return { name, trialSessionId }
}

async function verifyRepeatedReviews(page, board, completed, task) {
  const closed = await openReviewSettings(board, 'off')
  await setReviewMode(page, closed, 'active', 4, 0, 0)
  const freshExecutions = []
  const durations = []
  let resolvedWorkspace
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
    assert.equal(next.promptDigest, createHash('sha256').update(task.prompt).digest('hex'))
    assert.ok(next.workspaceId)
    if (resolvedWorkspace === undefined) resolvedWorkspace = next.workspaceId
    else assert.equal(next.workspaceId, resolvedWorkspace)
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
  const firstReview = active.dialog.getByText('首次验收通过', { exact: true }).locator('..')
  await firstReview.getByText('1/2', { exact: true }).waitFor()
  const medianMs = Math.round((durations[0] + durations[1]) / 2)
  const durationText = await page.evaluate(ms => `${(ms / 1_000).toLocaleString(undefined, { maximumFractionDigits: 3 })} s`, medianMs)
  const durationCard = active.dialog.locator('[data-task-review-duration]')
  await durationCard.getByText('已验收执行的中位耗时', { exact: true }).waitFor()
  await durationCard.getByText(durationText, { exact: true }).waitFor()
  const stats = await page.evaluate(async path => {
    const response = await fetch(path)
    if (!response.ok) throw new Error('Could not read the active review summary')
    return response.json()
  }, `${statsPath}?opportunities=1`)
  assert.deepEqual(stats.acceptedDuration, { medianMs, samples: 2 })
  assert.deepEqual(stats.repeatedTasks, [{ taskId: task.id, accepted: 2, skillOpportunity: { accepted: 2 } }])
  const candidates = active.dialog.getByRole('region', { name: '多次获验收的任务', exact: true })
  await candidates.getByText('验收通过 2', { exact: true }).waitFor()
  await candidates.getByText('同一提示词在同一工作区通过 2 次验收，适合提炼为技能。', { exact: true }).waitFor()
  await verifySkillDraftArchive(page, candidates)
  const savedCandidate = await verifySkillCandidateVersions(page, active.dialog, candidates, freshExecutions, latestSession)
  await candidates.getByRole('button', { name: task.title, exact: true }).click()
  await board.getByRole('region', { name: '成果验收' }).getByText('已验收通过', { exact: true }).waitFor()
  await board.getByRole('dialog').getByRole('button', { name: '关闭', exact: true }).click()
  const idleRecap = withIdleSkillOptimization ? await page.evaluate(async path => (await (await fetch(path)).json()).lastRecap, statsPath) : undefined
  if (withIdleSkillOptimization) assert.deepEqual([idleRecap?.accepted, idleRecap?.needsWork], [2, 0])
  await verifyLocalGrowth(page, '已启用', idleRecap, '1/2', durationText)
  const currentBoard = await showBoard(page)
  await setReviewMode(page, await openReviewSettings(currentBoard, 'active'), 'off', 5, 0, 0)
  const revoked = await openReviewSettings(currentBoard, 'off')
  assert.equal(await revoked.dialog.getByRole('region', { name: '多次获验收的任务' }).count(), 0)
  assert.equal(await revoked.dialog.getByText(/首次验收通过/u).count(), 0)
  assert.equal(await revoked.dialog.locator('[data-task-review-duration]').count(), 0)
  await revoked.dialog.getByRole('button', { name: '技能候选版本', exact: true }).click()
  await revoked.dialog.getByRole('button', { name: `${savedCandidate.name} v2`, exact: true }).click()
  await revoked.dialog.getByText('有效验收来源 0', { exact: true }).waitFor()
  assert.equal(await revoked.dialog.getByRole('button', { name: '修订此版本', exact: true }).count(), 0)
  await revoked.dialog.getByRole('button', { name: '关闭', exact: true }).click()
  console.log(JSON.stringify({ acceptedExecutionDuration: stats.acceptedDuration, skillOpportunityDiscovery: { accepted: 2, providerCalls: 0 },
    verifiedIn: ['task-review', 'dock-growth', 'native-growth'] }))
  return { repeatedReviews: freshExecutions.length, trialSessionId: savedCandidate.trialSessionId,
    idleOptimization: savedCandidate.idleOptimization, epubEvaluation: savedCandidate.epubEvaluation }
}

async function captureJsonReply(page, path, action, method = 'POST') {
  await page.evaluate(({ path, method }) => {
    const original = window.fetch
    const capture = { reply: undefined }
    window.taskReviewFixtureCapture = capture
    window.fetch = function (input, init) {
      const result = original(input, init)
      const url = new URL(input?.url ?? String(input), location.href)
      if (url.pathname === path && (init?.method ?? input?.method ?? 'GET') === method
        && (method !== 'GET' || url.searchParams.has(path === '/api/dsh-task-board/v3/delivery' ? 'sourceVersion' : 'sourceProof'))) {
        window.fetch = original
        void result.then(async response => {
          capture.reply = { status: response.status, body: await response.clone().json(),
            ...(url.searchParams.has('sourceVersion') ? { sourceVersion: url.searchParams.get('sourceVersion') } : {}),
            request: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined }
        }).catch(error => { capture.reply = { error: String(error) } })
      }
      return result
    }
  }, { path, method })
  await action()
  const reply = await waitForAsyncPageFunction(page, async () => window.taskReviewFixtureCapture?.reply)
  if (reply.error) throw new Error(reply.error)
  return reply
}

async function readAutomaticDrafts(page) {
  return page.evaluate(async path => {
    const response = await fetch(path, { cache: 'no-store' })
    if (!response.ok) throw new Error('Automatic draft settings unavailable: ' + response.status)
    return response.json()
  }, skillAutomationPath)
}

async function verifyIdleDraftGeneration(page, board, taskId) {
  stage = 'enable automatic skill drafts while the desktop is active'
  const status = await waitForAsyncPageFunction(page, async path => {
    const response = await fetch(path, { cache: 'no-store' })
    const state = response.ok ? await response.json() : undefined
    return state?.available === true ? state : undefined
  }, skillAutomationPath)
  assert.deepEqual([status.enabled, status.revision, status.drafts], [false, 0, []])
  const { dialog } = await openReviewSettings(board, 'active')
  const checkbox = dialog.getByRole('checkbox', { name: '空闲时自动生成技能草案', exact: true })
  const enabled = await captureJsonReply(page, skillAutomationPath, () => checkbox.click())
  assert.equal(enabled.status, 200, JSON.stringify(enabled.body))
  assert.deepEqual(enabled.request, { kind: 'settings', enabled: true, revision: 0, locale: 'zh' })
  assert.deepEqual([enabled.body.enabled, enabled.body.revision, enabled.body.drafts], [true, 1, []])
  await dialog.getByRole('button', { name: '关闭', exact: true }).click()

  async function restartRuntime() {
    const dock = await openDockTools(app, page)
    const result = await dock.evaluate(() => window.dshDesktop.restartRuntime())
    assert.equal(result.restarted, true)
    await waitForAsyncPageFunction(page, async path => {
      try { return (await fetch(path, { cache: 'no-store' })).ok } catch { return false }
    }, skillAutomationPath, { timeout: 60_000 })
    await page.bringToFront()
  }

  stage = 'the active desktop defers automatic skill drafting'
  await setReviewDeviceState('active', false)
  await restartRuntime()
  await expectDeferredReview(page, 'active:15')
  assert.deepEqual((await readAutomaticDrafts(page)).drafts, [])

  stage = 'idle device generates a durable candidate draft without an editor or model call'
  await setReviewDeviceState('idle', false)
  // Keep the initialized Runtime running so this exercises a real device-state
  // transition instead of a second cold scheduler start.
  await waitForReviewDeviceCheck('idle:15')
  const pending = await waitForAsyncPageFunction(page, async path => {
    const response = await fetch(path, { cache: 'no-store' })
    const state = response.ok ? await response.json() : undefined
    return state?.drafts.length === 1 ? state : undefined
  }, skillAutomationPath, { timeout: 95_000, polling: 800 })
  assert.equal(pending.enabled, true)
  assert.equal(pending.drafts[0].taskId, taskId)
  assert.equal(pending.drafts[0].baseVersion, 0)
  assert.ok(Number.isSafeInteger(pending.drafts[0].createdAt))
  return pending
}

async function verifySkillDistillation() {
  stage = 'execute and accept two actual calendar exports from the board'
  let page = await launch()
  if (withAutomaticDistillation) await setReviewDeviceState('active', false)
  const workspaceId = await createFixtureWorkspace(page, workspace)
  const { sessionId } = await rpc(page, 'session/create', { workspaceId, agentPreset: 'work-office' })
  await navigateNativeBrowserSession(await app.browserWindow(page), sessionId)
  await page.locator(`[data-row-key="session:${sessionId}"][aria-selected="true"]`).waitFor({ state: 'visible', timeout: 30_000 })
  let board = await showBoard(page)
  await setReviewMode(page, await openReviewSettings(board, 'off'), 'active', 1, 0, 0)
  await board.getByRole('button', { name: /新建任务/u }).click()
  const create = board.getByRole('dialog', { name: '新建任务' })
  await create.getByRole('textbox', { name: '标题', exact: true }).fill(calendarTitle)
  await create.getByRole('textbox', { name: '执行指令', exact: true }).fill(calendarPrompt)
  await create.getByRole('button', { name: '创建', exact: true }).click()
  const card = board.getByRole('button', { name: new RegExp(calendarTitle, 'u') })
  const completed = board.locator('button[data-status="done"]').filter({ hasText: calendarTitle })
  const executions = []
  let taskId
  for (let index = 0; index < 2; index++) {
    await card.click()
    await board.getByRole('dialog').getByRole('button', { name: index ? '重新执行' : '执行', exact: true }).click()
    await completed.waitFor({ timeout: 45_000 })
    const task = await waitForAsyncPageFunction(page, async ({ title, count }) => {
      const response = await fetch('/api/dsh-task-board/v3', { cache: 'no-store' })
      if (!response.ok) return undefined
      const ledger = await response.json()
      const task = ledger.tasks.find(item => item.title === title)
      return task?.executions.length === count && task.executions.at(-1)?.result === 'succeeded'
        && ledger.evidences.some(item => item.evidenceId === task.runs?.at(-1)?.evidenceId) ? task : undefined
    }, { title: calendarTitle, count: index + 1 }, { timeout: 45_000 })
    if (fixtureError) throw fixtureError
    taskId = task.id
    const execution = task.executions.at(-1)
    assert.equal(execution.workspaceId, workspaceId)
    assert.equal(execution.promptDigest, createHash('sha256').update(calendarPrompt).digest('hex'))
    const history = await rpc(page, 'session/events', { address: { kind: 'session', sessionId: execution.sessionId }, maxMessages: 24 })
    const toolResult = history.records.find(({ event }) => event.type === 'tool/result' && event.data.message.toolCallId === 'calendar-fixture-call')?.event
    assert.ok(toolResult && toolResult.data.message.isError === false)
    const calendar = await page.evaluate(async ({ sessionId, seq }) => {
      const query = new URLSearchParams({ sessionId, seq: String(seq), file: '0' })
      const response = await fetch('/api/dsh-utility-file?' + query, { headers: { 'x-dsh-utility-file': '1' } })
      if (!response.ok) throw new Error('Fixture calendar attachment is unavailable: ' + response.status)
      return response.text()
    }, { sessionId: execution.sessionId, seq: toolResult.seq })
    assert.match(calendar, /^DTSTART:20270415T053000Z\r?$/mu)
    assert.match(calendar, /^DTEND:20270415T061500Z\r?$/mu)
    assert.ok(calendar.includes(calendarOperation.events[0].summary))
    executions.push(execution.id)
    await completed.click()
    const review = board.getByRole('region', { name: '成果验收' })
    await postDecision(page, review, '验收通过', '已验收通过', 'accepted', 1)
    await board.getByRole('dialog').getByRole('button', { name: '关闭', exact: true }).click()
  }
  assert.equal(calendarResults, 2)
  assert.equal(new Set(executions).size, 2)
  const beforeDistillation = providerRequests
  const pending = withAutomaticDistillation ? await verifyIdleDraftGeneration(page, board, taskId) : undefined

  stage = 'distill the two authorized cold execution records after restart'
  await closeIsolatedElectron(app)
  app = undefined
  page = await launch()
  if (withAutomaticDistillation) await setReviewDeviceState('active', false)
  board = await showBoard(page)
  const { dialog } = await openReviewSettings(board, 'active')
  const readiness = await page.evaluate(async path => (await fetch(path, { cache: 'no-store' })).json(), `${statsPath}?opportunities=1`)
  assert.deepEqual(readiness.repeatedTasks, [{ taskId, accepted: 2, skillOpportunity: { accepted: 2 } }])
  assert.equal(readiness.canDistillSkill, true)
  let preview
  if (pending) {
    stage = 'automatic drafts survive restart and can be reviewed after background opt-out'
    assert.equal(readiness.supportsSkillAutomation, true)
    const restored = await readAutomaticDrafts(page)
    assert.deepEqual(restored.drafts, pending.drafts)
    assert.equal(restored.enabled, true)
    const checkbox = dialog.getByRole('checkbox', { name: '空闲时自动生成技能草案', exact: true })
    const disabled = await captureJsonReply(page, skillAutomationPath, () => checkbox.click())
    assert.equal(disabled.status, 200, JSON.stringify(disabled.body))
    assert.equal(disabled.body.enabled, false)
    assert.deepEqual(disabled.body.drafts, pending.drafts)
    preview = await captureJsonReply(page, skillAutomationPath,
      () => dialog.getByRole('button', { name: '查看自动草案', exact: true }).click(), 'GET')
    assert.equal(preview.body.draft?.sourceProof, pending.drafts[0].sourceProof)
  } else {
    preview = await captureJsonReply(page, distillationPath,
      () => dialog.getByRole('button', { name: '从已验收记录生成草案', exact: true }).click())
  }
  const { status, body: generated } = preview
  assert.equal(status, 200, JSON.stringify(generated))
  assert.equal(generated.sources, 2)
  assert.equal(generated.draft.baseVersion, 0)
  assert.match(generated.draft.sourceProof, /^[a-f0-9]{64}$/u)
  assert.ok(generated.draft.body.includes('带明确 UTC 偏移') && generated.draft.body.includes('对应预期的 UTC 时刻'))
  assert.ok(generated.draft.body.includes('`utility_kit`') && generated.draft.body.includes('### 权限与依赖'))
  for (const value of [calendarPrompt, calendarOperation.filename, ...Object.values(calendarOperation.events[0]), workspace, ...executions]) {
    assert.ok(!JSON.stringify(generated).includes(value))
  }
  assert.equal(providerRequests, beforeDistillation)
  const editor = dialog.getByRole('region', { name: '创建技能草案', exact: true })
  await editor.getByRole('textbox', { name: '执行步骤和验收条件' }).waitFor()
  assert.equal(await editor.getByRole('textbox', { name: '执行步骤和验收条件' }).inputValue(), generated.draft.body)
  const candidatesBefore = await page.evaluate(async path => (await fetch(path)).json(), candidatePath)
  assert.deepEqual(candidatesBefore.versions, [])

  stage = 'confirm and save the inactive candidate with its exact sources'
  await editor.getByRole('textbox', { name: '保存候选版本的说明' }).fill('Keep the verified calendar checks')
  const saved = await captureJsonReply(page, candidatePath,
    () => editor.getByRole('button', { name: '保存候选版本', exact: true }).click())
  assert.equal(saved.request.sourceProof, generated.draft.sourceProof)
  assert.equal(saved.status, 200)
  assert.deepEqual(saved.body, { version: 1 })
  const candidate = await page.evaluate(async path => (await fetch(path)).json(), `${candidatePath}?name=${generated.draft.name}&version=1`)
  assert.equal(candidate.body, generated.draft.body)
  assert.equal(candidate.digest, createHash('sha256').update(candidate.manifest).digest('hex'))
  assert.deepEqual(candidate.sources.map(source => source.executionId).sort(), executions.sort())
  const fresh = await rpc(page, 'session/create', { workspaceId, agentPreset: 'standard' })
  const catalog = await rpc(page, 'skills/list', { sessionId: fresh.sessionId })
  assert.ok(catalog.skills.every(skill => skill.name !== candidate.name))
  assert.equal(providerRequests, beforeDistillation)
  assert.deepEqual(rendererErrors, [])
  console.log(JSON.stringify({ passed: true, mode: 'source-electron', completedCalendars: calendarResults,
    acceptedSources: candidate.sources.length, previewAfterRestart: true, generatedModelRequests: 0, paidRequests: 0, inactive: true, pageErrors: 0,
    ...(pending ? { automaticDraft: { explicitConsent: true, deferredWhileActive: true, oneDraft: true, previewAfterOptOut: true } } : {}) }))
}

async function verifyWorkHome(page, board, taskId) {
  stage = 'work home, project handoff and AI inbox'
  const capture = async (name, surface) => {
    if (!process.env.DSH_WORK_HOME_CAPTURE) return
    await page.screenshot({ path: join(process.env.DSH_WORK_HOME_CAPTURE, name + '.png'), scale: 'css' })
    if (!surface) return
    const native = await app.browserWindow(page)
    const geometry = await native.evaluate(win => ({ bounds: win.getBounds(), maximized: win.isMaximized() }))
    try {
      await native.evaluate(win => { if (win.isMaximized()) win.unmaximize(); win.setSize(960, 700) })
      await page.emulateMedia({ colorScheme: 'dark' })
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
      await page.screenshot({ path: join(process.env.DSH_WORK_HOME_CAPTURE, name + '-compact.png'), scale: 'css' })
      const overflow = await surface.evaluate(el => el.scrollWidth - el.clientWidth)
      assert.ok(overflow <= 1, name + ' has horizontal overflow of ' + overflow + ' px')
    } finally {
      await page.emulateMedia({ colorScheme: null })
      await native.evaluate((win, state) => {
        win.setBounds(state.bounds)
        if (state.maximized) win.maximize()
      }, geometry)
      await native.dispose()
    }
  }
  await board.getByRole('button', { name: '返回对话', exact: true }).click()
  await page.locator('[data-dsh-work-entry]').click()
  const home = board.locator('[data-dsh-work-home]')
  await home.waitFor()
  const note = 'Verify the second-quarter totals before publishing'
  await home.locator('[data-dsh-work-journal] input').fill(note)
  await home.getByRole('button', { name: '记录', exact: true }).click()
  await waitForAsyncPageFunction(page, async ({ id, text }) => {
    const data = await (await fetch('/api/dsh-task-board/v3')).json()
    return data.tasks.find(item => item.id === id)?.journal?.at(-1)?.text === text
  }, { id: taskId, text: note })
  const filter = board.getByRole('searchbox', { name: '筛选任务…' })
  await filter.fill('quarter totals')
  await home.locator('[data-dsh-note-results] button').filter({ hasText: note }).click()
  await home.locator('[data-dsh-note]:focus').waitFor()
  assert.equal(await filter.inputValue(), '')
  await capture('handoff', home)
  const field = home.locator('[data-dsh-work-journal] input')
  const edit = home.locator('[data-dsh-note]').getByRole('button', { name: '编辑', exact: true })
  await field.fill('Keep my unfinished note')
  await edit.click()
  assert.equal(await field.inputValue(), note)
  assert.ok(await field.evaluate(node => document.activeElement === node))
  await field.fill('Uncommitted revision')
  await capture('editing')
  await field.press('Escape')
  assert.ok(await edit.evaluate(node => document.activeElement === node))
  assert.equal(await field.inputValue(), 'Keep my unfinished note')
  await field.fill('')
  await home.getByRole('button', { name: '起草下一步' }).click()
  const draft = board.getByRole('dialog', { name: '新建任务' })
  assert.ok((await draft.getByRole('textbox', { name: '执行指令', exact: true }).inputValue()).includes(note))
  await capture('draft', draft)
  await draft.getByRole('button', { name: '取消', exact: true }).click()
  await home.locator('summary').click()
  await home.getByRole('button', { name: '填入当前任务' }).click()
  const template = await home.locator('textarea').inputValue()
  assert.deepEqual(JSON.parse(template), { format: 'ningbainb/workflow@1', title, prompt })
  const editTemplate = home.getByRole('button', { name: '编辑内容', exact: true })
  await editTemplate.click()
  const templateTitle = home.getByRole('textbox', { name: '任务标题', exact: true })
  assert.ok(await templateTitle.evaluate(node => document.activeElement === node))
  await templateTitle.fill('Do not save')
  await templateTitle.press('Escape')
  assert.ok(await editTemplate.evaluate(node => document.activeElement === node))
  assert.equal(await home.locator('textarea').inputValue(), template)
  await editTemplate.click()
  await templateTitle.press('Control+Enter')
  assert.ok(await editTemplate.evaluate(node => document.activeElement === node))
  await home.getByRole('button', { name: '预览为新任务' }).click()
  assert.equal(await draft.getByRole('textbox', { name: '执行指令', exact: true }).inputValue(), prompt)
  await draft.getByRole('button', { name: '取消', exact: true }).click()
  await capture('home', home)
  await home.getByRole('button', { name: 'AI 工作收件箱' }).click()
  const inbox = page.getByRole('dialog', { name: '审批收件箱' })
  await inbox.getByRole('button', { name: /^交付 ·/u }).click()
  await capture('inbox', inbox)
  await inbox.locator('li').filter({ hasText: title }).getByRole('button', { name: '任务详情' }).click()
  await board.getByRole('region', { name: '成果验收' }).waitFor()
  await capture('detail', board.getByRole('region', { name: '成果验收' }))
  stage = 'native schedule input, invalid trigger and discarded task draft'
  await board.getByRole('dialog', { name: '任务详情' }).getByRole('button', { name: '关闭', exact: true }).click()
  await board.getByRole('button', { name: /新建任务/u }).click()
  await draft.locator('summary > span').first().click()
  await draft.getByRole('button', { name: '每天早 9 点汇总', exact: true }).click()
  const expression = draft.getByRole('textbox', { name: 'Cron 表达式', exact: true })
  const time = draft.locator('input[type=time]')
  await time.fill('08:45')
  await time.press('Enter')
  assert.equal(await expression.inputValue(), '45 8 * * *')
  await draft.getByRole('combobox', { name: '需要我确认吗' }).selectOption('before-run')
  await draft.getByRole('status').filter({ hasText: '暂停' }).waitFor()
  await capture('schedule', draft)
  await expression.fill('0 9 31 2 *')
  await draft.getByRole('button', { name: '仅创建任务', exact: true }).click()
  await draft.locator('input[aria-invalid=true]:focus').waitFor()
  assert.equal(await expression.inputValue(), '0 9 31 2 *')
  await expression.press('Escape')
  await board.getByRole('alertdialog').getByRole('button', { name: '放弃草稿', exact: true }).click()
  await draft.waitFor({ state: 'hidden' })
  assert.equal((await ledger(page)).tasks.length, 1)
}

async function verifyTaskReview() {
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
  await create.getByRole('textbox', { name: '执行指令', exact: true }).fill(prompt)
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
  const settledTask = settled.tasks.find(task => task.title === title)
  const run = settledTask?.executions.at(-1)
  assert.equal(run?.result, 'succeeded')
  assert.equal(typeof run.sessionId, 'string')
  const evidenceId = settledTask.runs?.at(-1)?.evidenceId
  assert.equal(typeof evidenceId, 'string')
  assert.deepEqual(settlementWrites, [{ linked: evidenceId, saved: evidenceId }])

  stage = 'explicit acceptance'
  const feedbackUrl = `${feedbackPath}?${new URLSearchParams({ taskId: settledTask.id, executionId: run.id })}`
  const feedbackReads = []
  const observeFeedback = response => {
    if (new URL(response.url()).pathname !== feedbackPath || response.request().method() !== 'GET') return
    const entry = { search: new URL(response.url()).search, status: response.status() }
    feedbackReads.push(entry)
    void response.json().then(body => { entry.body = body }, error => { entry.failure = error.message })
  }
  const observeFailedFeedback = request => {
    if (new URL(request.url()).pathname !== feedbackPath || request.method() !== 'GET') return
    feedbackReads.push({ search: new URL(request.url()).search, failure: request.failure()?.errorText })
  }
  page.on('response', observeFeedback)
  page.on('requestfailed', observeFailedFeedback)
  let review = board.getByRole('region', { name: '成果验收' })
  try {
    await completed().click()
    await review.getByText('待验收', { exact: true }).waitFor()
  } catch (error) {
    const state = await page.evaluate(async url => {
      const board = document.querySelector('[data-dsh-taskboard-board]')
      const dialogs = Array.from(board?.querySelectorAll('[role="dialog"]') ?? [], dialog => ({
        title: dialog.querySelector('h2')?.textContent, status: dialog.querySelector('[data-status]')?.getAttribute('data-status'),
        persistence: dialog.querySelector('[data-persistence]')?.getAttribute('data-persistence'),
        review: dialog.querySelector('[aria-label="成果验收"]')?.textContent,
      }))
      const current = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(2_500) })
        .then(async response => ({ status: response.status, body: await response.json() }), failure => ({ failure: failure.message }))
      return { dialogs, current }
    }, feedbackUrl).catch(failure => ({ failure: failure.message }))
    console.error('Explicit acceptance state', JSON.stringify({ run, feedbackReads, state }))
    throw error
  } finally {
    page.off('response', observeFeedback)
    page.off('requestfailed', observeFailedFeedback)
  }
  if (withTaskModelCost) {
    stage = 'task model cost is private before acceptance'
    const awaiting = await page.evaluate(async url => (await fetch(url, { cache: 'no-store' })).json(), feedbackUrl)
    assert.equal(awaiting.decision, null)
    assert.equal(awaiting.revision, 0)
    // Request the future accepted revision using the real source key before a decision exists.
    const unavailable = await readRunCost(page, settledTask.id, run.id, { ...awaiting, revision: 1 })
    assert.equal(unavailable.status, 404)
    assert.equal(unavailable.body.estimates, undefined)
    await review.getByTestId('task-run-cost').waitFor({ state: 'detached' })
  }
  stage = 'explicit acceptance'
  const accepted = await postDecision(page, review, '验收通过', '已验收通过', 'accepted', 1)
  assert.equal(accepted.sessionId, run.sessionId)
  assert.equal(accepted.finishedAt, run.finishedAt)
  assert.deepEqual(await ledger(page), settled)
  stage = 'check the exact delivered text locally without sending a second prompt'
  const requestsBeforePreview = providerRequests
  const delivery = review.locator('[data-dsh-delivery-review]')
  const previewReply = await captureJsonReply(page, '/api/dsh-task-board/v3/delivery',
    () => delivery.locator(':scope > summary').click(), 'GET')
  assert.equal(previewReply.status, 200, 'Expected a private delivery preview for the accepted execution')
  assert.equal(previewReply.sourceVersion, accepted.sourceVersion)
  const { evidence, providers } = previewReply.body
  assert.equal(evidence.prompt, prompt)
  assert.equal(evidence.answer, 'Synthetic result ready for review.')
  assert.ok(providers.includes(provider))
  const terms = delivery.getByRole('textbox', { name: /必含文字/u })
  await terms.fill('ready for review\nmissing field')
  await delivery.getByText('缺少指定文字 · missing field', { exact: true }).waitFor()
  await terms.fill('ready for review')
  await delivery.getByText('所选本机检查已通过。', { exact: true }).waitFor()
  await delivery.getByRole('checkbox', { name: '要求输出纯 JSON' }).check()
  await delivery.getByText('原答复无法直接解析为 JSON。', { exact: true }).waitFor()
  assert.ok(await delivery.getByRole('button', { name: '授权并复核' }).isDisabled())
  const verifyChecklist = !withRepeatedReviews && !withRecap && !withTaskModelCost && !withGrowthReport
  if (verifyChecklist) {
    const file = delivery.locator('[data-dsh-delivery-file]')
    await file.locator(':scope > summary').click()
    const picker = file.locator('input[type=file]')
    const privateMarker = 'local-' + randomUUID()
    const leaks = []
    const onRequest = request => {
      if (request.url().includes(privateMarker) || request.postData()?.includes(privateMarker)) leaks.push(request.method())
    }
    page.on('request', onRequest)
    try {
      const selectFile = data => picker.setInputFiles({ name: privateMarker + '.json', mimeType: 'application/json', buffer: Buffer.from(data) })
      await selectFile('{"status":')
      await file.getByText('文件不是有效的 JSON。', { exact: true }).waitFor()
      await selectFile(JSON.stringify({ status: 'ready for review', privateMarker }))
      await file.locator('[data-passed=true]').waitFor()
      await file.getByRole('button', { name: '清除文件' }).click()
      await file.locator('[data-passed]').waitFor({ state: 'hidden' })
      assert.deepEqual(leaks, [])
    } finally { page.off('request', onRequest) }
    await delivery.getByRole('checkbox', { name: '要求输出纯 JSON' }).uncheck()
    await delivery.getByRole('button', { name: '记住检查项', exact: true }).click()
    await delivery.getByRole('button', { name: '已记住检查项', exact: true }).waitFor()
  }
  await delivery.locator(':scope > summary').click()
  assert.equal(providerRequests, requestsBeforePreview)
  assert.deepEqual(await page.evaluate(async path => (await fetch(path, { cache: 'no-store' })).json(), feedbackUrl), accepted)
  assert.deepEqual(await ledger(page), settled)
  if (withGrowthReport) return verifyGrowthReportWorkflow(page, board, completed, feedbackUrl, settled)
  if (withTaskModelCost) {
    stage = 'show the accepted task model cost'
    await assertRunCost(page, review, settledTask.id, run.id, accepted)
    const wrongExecution = await readRunCost(page, settledTask.id, randomUUID(), accepted)
    assert.equal(wrongExecution.status, 404)
  }
  await closeIsolatedElectron(app)
  app = undefined

  stage = 'restart and task review opt-in'
  if (withTaskModelCost) await writeTaskModelTariff({ ...taskModelTariff, uncachedInputPerMillion: '100', outputPerMillion: '100' })
  page = await launch()
  const nativeDevice = withDeviceGate ? await setReviewDeviceState('active', false) : undefined
  if (withRecap || withIdleSkillOptimization) await waitForAsyncPageFunction(page, async () => (await window.dshDesktop.getStatus()).background.enabled)
  board = await showBoard(page)
  const disabled = await openReviewSettings(board, 'off')
  await setReviewMode(page, disabled, 'active', 1, 0, 0)
  await completed().click()
  review = board.getByRole('region', { name: '成果验收' })
  await review.getByText('已验收通过', { exact: true }).waitFor()
  if (verifyChecklist) {
    const beforeRestore = providerRequests
    const reopened = review.locator('[data-dsh-delivery-review]')
    await reopened.locator(':scope > summary').click()
    await reopened.getByText('所选本机检查已通过。', { exact: true }).waitFor()
    assert.equal(await reopened.getByRole('textbox', { name: /必含文字/u }).inputValue(), 'ready for review')
    await reopened.getByRole('button', { name: '忘记检查项', exact: true }).click()
    await reopened.getByText('已清除保存的检查项。本次输入仍可使用。', { exact: true }).waitFor()
    await reopened.locator(':scope > summary').click()
    assert.equal(providerRequests, beforeRestore)
  }
  if (withTaskModelCost) {
    stage = 'restore the original accepted estimate after a tariff change'
    await assertRunCost(page, review, settledTask.id, run.id, accepted)
    assert.equal(modelTurns, 1, 'Reviewing the estimate after restart must not execute the task again')
  }
  const needsWork = await postDecision(page, review, '仍需修改', '待修改', 'needs-work', 2)
  if (withTaskModelCost) {
    stage = 'hide and invalidate the estimate when feedback changes'
    await review.getByTestId('task-run-cost').waitFor({ state: 'detached' })
    assert.equal((await readRunCost(page, settledTask.id, run.id, accepted)).status, 404)
    assert.equal((await readRunCost(page, settledTask.id, run.id, needsWork)).status, 404)
  }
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
  let idleOptimization
  let epubEvaluation
  if (withRepeatedReviews) {
    stage = 'repeated task acceptance and revocation'
    const result = await verifyRepeatedReviews(page, board, completed, settled.tasks.find(item => item.title === title))
    repeatedReviews = result.repeatedReviews
    idleOptimization = result.idleOptimization
    epubEvaluation = result.epubEvaluation
    const budgetProbe = withEvaluationBudget ? await exhaustEvaluationBudget(page) : undefined
    stage = 'skill trial: restart with restored version'
    await closeIsolatedElectron(app)
    app = undefined
    page = await launch()
    if (withIdleSkillOptimization) {
      stage = 'read the terminal optimization after restart without replay'
      assert.deepEqual((await readIdleSkillOptimization(page)).status, idleOptimization)
      assert.equal(calendarEvaluationControls.length, 8)
    }
    board = await showBoard(page)
    if (epubEvaluation) await verifyRestoredEpubEvaluation(page, board, epubEvaluation)
    else {
    const restored = await openReviewSettings(board, 'off')
    await restored.dialog.getByRole('button', { name: '技能候选版本', exact: true }).click()
    const history = restored.dialog.getByRole('region', { name: '技能候选版本', exact: true })
    await history.getByRole('button', { name: trialName + (withAutomaticSkill ? ' v2' : ' v1'), exact: true }).click()
    await history.getByRole('status').getByText(withAutomaticSkill ? '已自动启用试用版 v2' : '正在试用 v1', { exact: true }).waitFor()
    if (budgetProbe) {
      stage = 'candidate evaluation: read the exhausted allowance after restart'
      await assertExhaustedEvaluationBudget(page, budgetProbe.probe, budgetProbe.replay, budgetProbe.receipt)
    }
    stage = 'skill trial: first catalog for the restored cold session'
    const beforeCatalog = providerRequests
    const catalog = await rpc(page, 'skills/list', { sessionId: result.trialSessionId })
    assert.ok(catalog.skills.some(skill => skill.name === trialName), 'The first official catalog must include the restored trial')
    assert.ok(!JSON.stringify(catalog).includes(originalSkillLine), 'The catalog must return metadata only')
    assert.equal(providerRequests, beforeCatalog, 'Listing skills must not call a model')
    await verifyTrialInvocation(page, withAutomaticSkill ? [originalSkillLine, updatedSkillLine] : [originalSkillLine],
      { sessionId: result.trialSessionId, checkBefore: false })
    await restored.dialog.getByRole('button', { name: '关闭', exact: true }).click()
    if (withAutomaticSkill) {
      await verifyAutomaticSkillLifecycle(page, board, result.trialSessionId)
    } else {
      await waitForTrialUsage(page, { recording: true, calls: 3, completed: 3, accepted: 0, needsWork: 0 })
      await verifyObservedBoardTask(page, board)
    }
    const { history: updatedHistory } = await openTrialDetails(page, board, 1)
    if (withAutomaticSkill) {
      stage = 'automatic rollback shown in the summary and release history'
      const release = updatedHistory.getByRole('region', { name: '技能试用' })
      const reason = 'v2 达到待修改回滚阈值，已自动恢复 v1。'
      await release.getByText(reason, { exact: true }).waitFor()
      await release.getByText('启用与回滚记录', { exact: true }).click()
      await release.locator('details li').filter({ hasText: reason }).waitFor()
    } else await updatedHistory.getByText('关联任务验收通过 1，待修改 0。', { exact: false }).waitFor()
    await changeTrial(page, updatedHistory, 'disable', 4, 1, null)
    await verifyTrialInvocation(page, [], { sessionId: result.trialSessionId })
    if (!withAutomaticSkill) await waitForTrialUsage(page, { recording: false, calls: 5, accepted: 1, needsWork: 0 })
    }
  }
  if (!withRepeatedReviews && !withRecap && !withTaskModelCost) await verifyWorkHome(page, board, settledTask.id)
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
  const evaluationRows = []
  const optimizationRows = []
  const calendarHoldouts = []
  const epubHoldouts = []
  const epubAdmissions = []
  const reflectionRows = []
  const releaseRows = []
  for await (const path of glob('profiles/*/state/task-board/tasks-v3.sqlite', { cwd: home })) {
    const db = new DatabaseSync(join(home, path), { readOnly: true })
    try {
      rows.push(...db.prepare('SELECT revision, decision, reviewed_at FROM task_run_feedback').all())
      authorizations.push(...db.prepare('SELECT revision, mode FROM task_review_mode_v1').all())
      reviewSources += db.prepare('SELECT count(*) AS count FROM task_review_sources_v1').get().count
      reviewRecaps += db.prepare('SELECT count(*) AS count FROM task_review_recap_v1').get().count
      skillVersions.push(...db.prepare('SELECT version FROM task_skill_candidates_v1 ORDER BY version').all().map(row => row.version))
      skillSources += db.prepare('SELECT count(*) AS count FROM task_skill_candidate_sources_v1').get().count
      evaluationRows.push(...db.prepare('SELECT id, status, plan, observations FROM task_skill_evaluations_v1').all())
      if (withIdleSkillOptimization) {
        optimizationRows.push(...db.prepare('SELECT id, state, max_requests, plan, candidate_version, release FROM task_skill_optimizations_v1').all())
      }
      if (withCalendarEvaluation) {
        calendarHoldouts.push(...db.prepare('SELECT case_digests FROM task_skill_evaluation_holdouts_v1').all()
          .map(row => JSON.parse(row.case_digests)))
      }
      if (epubEvaluation) {
        epubHoldouts.push(...db.prepare('SELECT case_digests FROM task_skill_evaluation_holdouts_v1').all()
          .map(row => JSON.parse(row.case_digests)))
        epubAdmissions.push(...db.prepare(`SELECT ordinal, observed_at AS observedAt FROM task_skill_evaluation_admissions_v1
          WHERE evaluation_id = ? ORDER BY ordinal`).all(epubEvaluation.report.id))
      }
      if (withCalendarReflection) {
        reflectionRows.push(...db.prepare('SELECT name, version, base_version, evaluation_id, kind FROM task_skill_candidate_reflections_v1').all()
          .map(row => ({ ...row })))
      }
      releaseRows.push(...db.prepare('SELECT action, from_version, to_version, evaluation_id FROM task_skill_release_events_v1 ORDER BY revision').all())
    }
    finally { db.close() }
  }
  assert.deepEqual(rows.filter(row => row.decision === null).map(row => ({ ...row })), [{ revision: 3, decision: null, reviewed_at: null }])
  assert.equal(rows.length, 1 + (repeatedReviews ?? 0) + (withAutomaticSkill ? 4 : Number(withRepeatedReviews && !epubEvaluation)))
  const reviewed = rows.filter(row => row.decision === 'accepted')
  const rejected = rows.filter(row => row.decision === 'needs-work')
  assert.ok([...reviewed, ...rejected].every(row => row.reviewed_at > 0))
  assert.deepEqual(reviewed.map(row => row.revision).sort(), withAutomaticSkill ? [1, 1, 1, 2] : epubEvaluation ? [1, 2] : withRepeatedReviews ? [1, 2, 2] : [])
  assert.deepEqual(rejected.map(row => row.revision).sort(), withAutomaticSkill ? [1, 1] : [])
  assert.deepEqual(authorizations.map(row => ({ ...row })), [{ revision: withRepeatedReviews ? 5 : 3, mode: 'off' }])
  assert.equal(reviewSources, 0)
  assert.equal(reviewRecaps, 0)
  assert.deepEqual(skillVersions, withRepeatedReviews ? [1, 2] : [])
  assert.equal(skillSources, 0)
  const expectedBaselines = epubEvaluation ? [1] : withIdleSkillOptimization ? [0, 0, 1] : withEvaluationBudget ? [0, 0, 0, 1, 1] : withCalendarReflection ? [0, 0, 0, 1] : withRepeatedReviews ? [0, 0, 1] : []
  const expectedObservations = epubEvaluation ? [4] : withIdleSkillOptimization ? [2, 4, 8] : withEvaluationBudget ? [2, 2, 2, 18, 24] : withCalendarReflection ? [2, 2, 4, 8]
    : withAutomaticSkill ? [2, 2, 8] : withRepeatedReviews ? [2, 2, 2] : []
  assert.deepEqual(evaluationRows.map(row => JSON.parse(row.plan).baselineVersion).sort((a, b) => a - b), expectedBaselines)
  assert.deepEqual(evaluationRows.map(row => JSON.parse(row.observations).length).sort((a, b) => a - b), expectedObservations)
  assert.ok(evaluationRows.every(row => row.status === 'completed'))
  assert.ok(!JSON.stringify(evaluationRows).includes(heldOutAnswer) && !JSON.stringify(evaluationRows).includes(evaluationPrompt))
  if (epubEvaluation) {
    assert.deepEqual(epubHoldouts, [epubEvaluationCases.map(({ input, expected }) => ({
      input: createHash('sha256').update(input).digest('hex'), expected: epubDigest(expected), grader: 'book-epub',
    }))])
    const [stored] = evaluationRows
    assert.equal(stored.id, epubEvaluation.report.id)
    assert.deepEqual(JSON.parse(stored.plan), epubEvaluation.report.plan)
    assert.deepEqual(JSON.parse(stored.observations), epubEvaluation.report.observations)
    assert.deepEqual(epubAdmissions.map(({ ordinal }) => ordinal), [0, 1, 2, 3])
    assert.ok(epubAdmissions.every(({ observedAt }) => observedAt > 0))
    const receipt = JSON.stringify(evaluationRows)
    for (const { input, expected, candidate } of epubEvaluationCases) {
      assert.ok(!receipt.includes(input) && !receipt.includes(expected.title))
      assert.ok(candidate.chapters.every(chapter => !receipt.includes(chapter.body.split('\n')[0])))
    }
    assert.deepEqual(await Array.fromAsync(glob('**/' + epubFilename, { cwd: root })), [])
  }
  if (withCalendarEvaluation) {
    assert.deepEqual(calendarHoldouts, [calendarEvaluationCases.map(({ input, expected }) => ({
      input: createHash('sha256').update(input).digest('hex'),
      expected: createHash('sha256').update(JSON.stringify([expected])).digest('hex'),
      grader: 'calendar-ics',
      normalizedInput: createHash('sha256').update(input.trim()).digest('hex'),
    }))])
    const stored = evaluationRows.filter(row => JSON.parse(row.plan).grader === 'calendar-ics')
    assert.equal(stored.length, withCalendarReflection ? 2 : 1)
    const heldout = stored.find(row => JSON.parse(row.plan).holdout)
    assert.ok(heldout)
    if (withIdleSkillOptimization) {
      assert.equal(calendarEvaluationControls.length, 8)
      assert.equal(heldout.id, idleOptimization.id)
      assert.deepEqual(optimizationRows.map(row => ({ ...row })), [{
        id: heldout.id, state: 'completed', max_requests: 8, plan: null, candidate_version: 2, release: 'transitioned',
      }])
    }
    const previewReceipts = JSON.parse(heldout.observations)
    assert.equal(previewReceipts.filter(row => row.matched && row.variant === 'candidate').length, 4)
    assert.equal(new Set(previewReceipts.map(row => row.artifactDigest)).size, 8)
    assert.ok(previewReceipts.every(sample => sample.reflection === undefined))
    if (withCalendarReflection) {
      const training = stored.find(row => row !== heldout)
      const diagnosed = JSON.parse(training.observations).filter(sample => sample.variant === 'candidate')
      assert.deepEqual(diagnosed.map(({ reflection }) => reflection), calendarReflectionCases.map(row => ({
        inputDigest: createHash('sha256').update(row.input).digest('hex'), failure: 'calendar-utc-offset',
      })))
      const heldoutKeys = new Set(calendarHoldouts[0].map(row => row.normalizedInput))
      assert.ok(diagnosed.every(({ reflection }) => !heldoutKeys.has(reflection.inputDigest)))
      assert.deepEqual(reflectionRows, [{ name: trialName, version: 2, base_version: 1, evaluation_id: training.id, kind: 'calendar-utc-offset' }])
      assert.ok(!JSON.stringify(evaluationRows).includes('Budget training') && !JSON.stringify(evaluationRows).includes('Migration training'))
    }
    assert.ok(!JSON.stringify(evaluationRows).includes('项目复核') && !JSON.stringify(evaluationRows).includes('Review weekend'))
    assert.deepEqual(await Array.fromAsync(glob('**/review.ics', { cwd: root })), [])
  }
  assert.deepEqual(releaseRows.map(row => [row.action, row.from_version, row.to_version, row.evaluation_id !== null]),
    withRepeatedReviews && !epubEvaluation ? [['enable', null, 1, true], ['enable', 1, 2, true], ['restore', 2, 1, withAutomaticSkill], ['disable', 1, null, false]] : [])
  assert.equal(settlementWrites.length, 1)
  console.log(JSON.stringify({ passed: true, mode: 'source-electron', outcome: run.result, modelTurns,
    paidRequests: 0, readAfterRestart: true, ledgerUnchanged: true, feedbackRevisions: [1, 2, 3],
    reviewModes: ['off', 'active', 'paused', 'off'], reviewSources, automaticRecap: recap !== undefined,
    reviewRecaps, settlementWrites: settlementWrites.length, growthWidth,
    nativeGrowthSummary: withRecap || withRepeatedReviews, repeatedReviews, skillDraftArchive: withRepeatedReviews,
    privateSkillVersions: skillVersions.length, skillSourcesAfterRevocation: skillSources, pageErrors: 0,
    ...(withTaskModelCost ? { taskModelCost: { ...expectedTaskModelCost, acceptedOnly: true,
      pinnedEstimateAfterRestart: true, staleReceiptRejected: true } } : {}),
    ...(withRepeatedReviews && !epubEvaluation ? { firstReviewRatio: '1/2', skillDraftDiscardProtected: true,
      configuredProviderPairs: evaluationRows.length, evaluationRequests: evaluationCalls.length + reflectionEvaluationCalls.length, localAnswerGrading: true,
      trialTransitions: releaseRows.length, trialModelCalls: trialCalls.length,
      trialReadAfterRestart: true, firstColdTrialCatalog: true, privateTrialInstructionsRequestOnly: true, frozenHoldout: true, exactTrialReview: true } : {}),
    ...(epubEvaluation ? { epubArtifactEvaluation: { frozenCases: 2, requests: epubEvaluationCalls.length, comparedArtifacts: 4,
      baselinePasses: 1, candidatePasses: 1, incorrectCandidateBodyRejected: true, defaultMetadataVerified: true,
      localCriteria: true, persistedArtifactDigests: true, budgetRemaining: 44, namedFiles: 0 } } : {}),
    ...(withAutomaticSkill ? { automaticSkillLifecycle: { stableAccepts: 2, rollbackNeedsWork: 2, restoredVersion: 1, growthEntries: 2 } } : {}),
    ...(withCalendarEvaluation ? { calendarArtifactEvaluation: { frozenCases: 2, requests: calendarEvaluationControls.length,
      comparedArtifacts: 8, baselinePasses: withCalendarReflection ? 2 : 0, candidatePasses: 4,
      localCriteria: true, persistedArtifactDigests: true, namedFiles: 0 } } : {}),
    ...(withCalendarReflection ? { reflection: { trainingCases: 2, trainingRequests: reflectionEvaluationCalls.length,
      modelRequestsToDraftAndSave: 0, disjointFrozenInputs: true, persistedSource: true } } : {}),
    ...(withIdleSkillOptimization ? { idleSkillOptimization: { explicitConsent: true, deferred: ['active', 'battery'],
      resumed: 'idle-on-ac', requests: calendarEvaluationControls.length, candidateVersion: idleOptimization.candidateVersion,
      release: idleOptimization.release, readAfterRestart: true } } : {}),
    ...(withEvaluationBudget ? { evaluationBudgetAfterRestart: { limit: 48, remaining: 0, rejected: 429, retryReusedReport: true } } : {}),
    ...(withDeviceGate ? { deviceGate: { nativeDevice, deferred: ['active', 'battery'], resumed: 'idle-on-ac' } } : {}) }))
}

try {
  await Promise.all([home, userData, userHome, appData, localAppData, workspace].map(path => mkdir(path, { recursive: true })))
  await seedPrimaryRuntimePermissionForTest({ userData })
  if (withRecap || withIdleSkillOptimization) await writeFile(join(userData, 'desktop-preferences.json'), JSON.stringify({ closeBehavior: 'minimize-to-tray' }))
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
  if (withTaskModelCost) await writeTaskModelTariff(taskModelTariff)
  if (withSkillDistillation) await verifySkillDistillation()
  else await verifyTaskReview()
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
