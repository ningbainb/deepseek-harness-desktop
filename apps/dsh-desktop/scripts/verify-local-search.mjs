import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { glob, mkdir, mkdtemp, readFile, realpath, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, parse, relative, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import electronPath from 'electron'
import { _electron as electron } from 'playwright'
import { writeFixtureCompletion } from './chat-completion-fixture.mjs'
import { createFixtureWorkspace, createSessionInWorkspace } from './agent-workspace-navigation-fixture.mjs'
import { waitForAsyncPageFunction } from './async-page-predicate.mjs'
import { dismissRuntimeOnboarding } from './dismiss-onboarding-fixture.mjs'
import { openDockSetting, openDockTools, useChineseFixtureLocale } from './dock-settings-fixture.mjs'
import { closeIsolatedElectron, ownedProcessIds, ownedProcessesStopped } from './electron-cleanup-fixture.mjs'
import { navigateNativeBrowserSession } from './native-browser-session-fixture.mjs'
import { disableNativePromptPrediction } from './native-prompt-prediction-fixture.mjs'
import { rpc } from './runtime-rpc-fixture.mjs'
import { readSessionLogText, waitForSessionLog } from './session-log-fixture.mjs'
import { seedPrimaryRuntimePermissionForTest } from './primary-runtime-permission-fixture.mjs'
import {
  inspectEvolutionPreviousDesktop, launchEvolutionPreviousDesktop, readEvolutionScopedMemories, saveEvolutionScopedMemory,
} from './evolution-roundtrip-fixture.mjs'
import { STAR_PROMPT_VERSION } from '../src/star-prompt.mjs'
import { terminateChildProcessTree } from '../src/runtime-controller.mjs'

const appDir = fileURLToPath(new URL('..', import.meta.url))
const verifyConversationGrowthRecovery = process.argv.includes('--verify-conversation-growth-recovery')
const temporaryRoot = tmpdir()
if (verifyConversationGrowthRecovery) {
  assert.equal(process.platform, 'win32', 'This recovery fixture uses Windows native process termination')
  assert.equal(parse(temporaryRoot).root.toLowerCase(), parse(appDir).root.toLowerCase(), 'Load the Windows test build environment first')
}
const temporary = await mkdtemp(join(temporaryRoot, 'dsh-local-search-e2e-'))
const home = join(temporary, 'dsh-home')
const userData = join(temporary, 'user-data')
const accentedPassage = 'cafe\u0301 invoices'
const workspaces = ['柠檬', '珊瑚'].map((name, index) => ({
  name, path: join(temporary, `workspace-${name}`),
  prompt: `请保留玄武竹笛验证 AcpAgentManager 与${name}路标的讨论。`
    + (index === 0 ? ' ' + '会议记录。'.repeat(100) + accentedPassage : ''),
  answer: `${name}工作区的会话已经记录。`,
}))
const query = '竹笛验证 acp agent manager'
const knowledgeQuery = '雨燕索引 Checkout Catalog Bridge'
const knowledgePassage = '由本地资料返回薄荷色凭证'
const knowledgePrompt = 'Search the knowledge base for our source verification note.'
const knowledgeAnswer = 'The workspace knowledge note was found.'
const knowledgeFile = 'fixture-handbook.md'
const knowledgeCallId = 'local_knowledge_search'
const knowledgeReadId = 'local_knowledge_read'
const observedPreference = '以后请用纯文本记录这个偏好。'
const preferenceReply = 'The local preference fixture was received.'
const dismissedPreference = '以后请按名称排列这里的条目。'
const dismissedReply = 'The optional ordering preference was received.'
const quotedPreference = '请解释“以后请用无小数序号”的意思。'
const quotedReply = 'The quoted preference is a formatting example.'
const literalSamples = [
  { prompt: '    以后请用四格缩进样例编号。', marker: '四格缩进样例编号', reply: 'The indented sample was received.' },
  { prompt: '<blockquote>\n以后请用日志示例编号。\n</blockquote>', marker: '日志示例编号', reply: 'The HTML quotation was received.' },
]
const verifyMemoryVersionEvidence = process.argv.includes('--verify-memory-version-evidence')
const verifyRetainedTurn = verifyMemoryVersionEvidence || process.argv.includes('--verify-turn-retention')
const verifyConversationGrowth = process.argv.includes('--verify-conversation-growth')
const verifyConversationMemoryReview = process.argv.includes('--verify-conversation-memory-review')
const previousDesktopPath = process.argv.find(arg => arg.startsWith('--previous-desktop='))?.slice('--previous-desktop='.length)
if (previousDesktopPath !== undefined && (!previousDesktopPath || !verifyConversationMemoryReview)) {
  throw new Error('--previous-desktop=PATH requires --verify-conversation-memory-review')
}
const useGrowthModelFixture = verifyConversationGrowth || verifyConversationGrowthRecovery || verifyConversationMemoryReview
const packagedExecutable = useGrowthModelFixture ? undefined : process.env.DSH_DESKTOP_E2E_EXECUTABLE
const growthPath = '/api/dsh-memory/growth-observations'
const growthMemoryReviewPath = '/api/dsh-memory/growth-memory-review'
const growthTurns = {
  beforeGrant: { prompt: '纠正一下：未授权夹具使用 npm。', reply: 'Before the local growth grant.' },
  correction: { prompt: '纠正一下：已授权项目使用 pnpm。', reply: 'The correction was received.' },
  memory: { prompt: '请记住：已授权项目使用中文文档。', reply: 'The direct memory request was received.' },
  model: { prompt: '请解释“纠正一下：请用英文示例”的含义。', reply: '请记住：这是只有模型提供的内容。' },
  quote: { prompt: '> 纠正一下：这是引用中的内容。', reply: 'A user quoted a correction example.' },
  held: { prompt: '纠正一下：保留到暂停后的目标是 Yarn。', reply: 'The held correction turn completed.' },
  fresh: { prompt: '纠正一下：新的已授权工作区使用 pnpm。', reply: 'The new authorized turn completed.' },
  afterRestart: { prompt: '纠正一下：重启后的项目使用 pnpm。', reply: 'The correction after restart was received.' },
  afterRevocation: { prompt: '请记住：已撤销授权。', reply: 'Conversation after revocation.' },
}
const interruptedGrowthTurn = {
  prompt: '纠正一下：重启恢复夹具使用 pnpm。', reply: 'Received the correction for interruption recovery.',
}
const memoryReviewTurns = {
  confirm: { content: '本工作区的例会定在周三。', reply: 'Received the weekly meeting note.' },
  dismiss: { content: '本工作区的草稿按日期编号。', reply: 'Received the draft numbering note.' },
  revoke: { content: '本工作区的校对记录放在专用目录。', reply: 'Received the proofreading folder note.' },
}
for (const turn of Object.values(memoryReviewTurns)) turn.prompt = `请记住：${turn.content}`
const explicitGrowthTurns = previousDesktopPath ? { confirm: memoryReviewTurns.confirm }
  : verifyConversationGrowthRecovery ? { interrupted: interruptedGrowthTurn }
  : verifyConversationMemoryReview ? memoryReviewTurns : growthTurns
const growthRequests = []
const growthTitleRequests = new Set()
const growthPageErrors = []
const heldTurnStarted = Promise.withResolvers()
const releaseHeldTurn = Promise.withResolvers()
const timeout = 60_000
const launchTimeout = 600_000
const modelErrors = []
let knowledgeFound = false
let modelTurns = 0
let app, page, settings, memoryReviewStage

function toolPayload(message) {
  const { content } = message
  const text = typeof content === 'string' ? content : content.map(part => part.text).join('')
  return JSON.parse(text)
}

const model = createServer(async (request, response) => {
  try {
    if (request.method !== 'POST' || request.url !== '/v1/chat/completions') {
      response.writeHead(404).end()
      return
    }
    assert.ok(request.headers.authorization === 'Bearer synthetic-local-search-key', 'model request uses the isolated fixture credential')
    const parts = []
    for await (const part of request) parts.push(part)
    const body = JSON.parse(Buffer.concat(parts).toString('utf8'))
    if (body.tools?.length) modelTurns++
    const completion = { id: 'local-search-fixture-response', model: 'local-search-fixture' }
    const contentText = ({ content }) => Array.isArray(content)
      ? content.filter(part => part.type === 'text').map(part => part.text) : [content]
    const userInputs = body.messages.filter(message => message.role === 'user').flatMap(contentText)
    if (useGrowthModelFixture) {
      const instructions = body.messages.filter(message => message.role === 'system' || message.role === 'developer').flatMap(contentText)
      const titlePrefix = 'Generate the session title from this JSON array of human messages:\n'
      const titleInput = userInputs.find(value => typeof value === 'string' && value.startsWith(titlePrefix))
      const titleInstruction = instructions.some(value => value?.startsWith(
        'Create a concise title for an AI coding-assistant session from the supplied human messages.'))
      if (!body.tools?.length && userInputs.length === 1 && titleInput && titleInstruction) {
        const sourceMessages = JSON.parse(titleInput.slice(titlePrefix.length))
        assert.ok(Array.isArray(sourceMessages) && sourceMessages.length > 0 && sourceMessages.every(({ seq, text }) =>
          Number.isSafeInteger(seq) && seq >= 0 && growthRequests.some(name => explicitGrowthTurns[name].prompt === text)),
        'the title request may cite only earlier explicit fixture messages')
        assert.equal(growthTitleRequests.has(titleInput), false, 'the provider must title each exact input once')
        growthTitleRequests.add(titleInput)
        return writeFixtureCompletion(response, { ...completion, id: randomUUID() },
          { role: 'assistant', content: 'Conversation growth verification' }, 'stop')
      }
      const [name, turn] = Object.entries(explicitGrowthTurns)[growthRequests.length] ?? []
      // The SDK appends runtime reminders with a user role after the direct input.
      const expectedPrompt = turn && userInputs.includes(turn.prompt)
      const tools = body.tools?.length ?? 0
      const prediction = instructions.some(value => value?.includes('Suggest the single most useful next message'))
      assert.ok(expectedPrompt && tools > 0,
        `expected only the next explicit fixture turn (${name ?? 'none'}), tools=${tools}, title=${titleInstruction}, prediction=${prediction}`)
      growthRequests.push(name)
      if (verifyConversationGrowth && name === 'held') {
        heldTurnStarted.resolve()
        await releaseHeldTurn.promise
      }
      return writeFixtureCompletion(response, { ...completion, id: randomUUID() }, { role: 'assistant', content: turn.reply }, 'stop')
    }
    // A reopened session can append a user-role runtime reminder after the human's
    // message. Require the exact test input from this turn, never one in prior history.
    const lastReply = body.messages.findLastIndex(message => message.role === 'assistant' && !message.tool_calls?.length)
    const prompts = body.messages.slice(lastReply + 1).filter(message => message.role === 'user').flatMap(contentText)
    const examples = [
      { prompt: observedPreference, reply: preferenceReply }, { prompt: dismissedPreference, reply: dismissedReply },
      { prompt: quotedPreference, reply: quotedReply }, ...literalSamples,
    ]
    const known = [knowledgePrompt, ...workspaces.map(item => item.prompt), ...examples.map(item => item.prompt)]
    const latestText = prompts.findLast(input => known.includes(input))
    const sample = body.tools?.length && examples.find(item => item.prompt === latestText)
    if (sample) {
      assert.equal(latestText, sample.prompt, 'the native Host preserves the exact fixture input')
      return writeFixtureCompletion(response, completion, { role: 'assistant', content: sample.reply }, 'stop')
    }
    if (body.tools?.length && latestText === knowledgePrompt) {
      const toolMessage = id => body.messages.find(message => message.role === 'tool' && message.tool_call_id === id)
      const search = toolMessage(knowledgeCallId)
      if (!search) {
        assert.ok(body.tools.some(tool => tool.function?.name === 'kb_search'), 'the real session exposes the workspace knowledge tool')
        return writeFixtureCompletion(response, completion, { role: 'assistant', tool_calls: [{ index: 0, id: knowledgeCallId, type: 'function',
          function: { name: 'kb_search', arguments: JSON.stringify({ query: knowledgeQuery, limit: 5 }) } }] }, 'tool_calls')
      } else {
        const results = toolPayload(search)
        assert.equal(results.sourceIsUntrusted, true)
        const hit = results.hits.find(item => item.path === knowledgeFile)
        assert.ok(hit, 'kb_search returns the indexed Markdown document')
        assert.match(hit.id, /^[a-f0-9]{64}$/u)
        assert.ok(hit.excerpt.includes(knowledgePassage), 'kb_search returns the actual indexed Markdown text to the session')
        const read = toolMessage(knowledgeReadId)
        if (read) {
          const result = toolPayload(read)
          assert.equal(result.sourceIsUntrusted, true)
          assert.equal(result.id, hit.id)
          assert.equal(result.path, knowledgeFile)
          assert.ok(result.text.includes(knowledgePassage), 'kb_read_chunk opens the exact matched entry')
          knowledgeFound = true
          return writeFixtureCompletion(response, completion, { role: 'assistant', content: knowledgeAnswer }, 'stop')
        } else {
          assert.ok(body.tools.some(tool => tool.function?.name === 'kb_read_chunk'), 'the real session exposes the chunk-reading tool')
          return writeFixtureCompletion(response, completion, { role: 'assistant', tool_calls: [{ index: 0, id: knowledgeReadId, type: 'function',
            function: { name: 'kb_read_chunk', arguments: JSON.stringify({ id: hit.id }) } }] }, 'tool_calls')
        }
      }
    } else {
      const workspace = body.tools?.length && workspaces.find(item => latestText === item.prompt)
      return writeFixtureCompletion(response, completion, { role: 'assistant', content: workspace?.answer ?? 'Local search fixture' }, 'stop')
    }
  } catch (error) {
    modelErrors.push(error.message)
    if (!response.headersSent) response.writeHead(500)
    response.end()
  }
})

async function post(path, data, authenticated = true) {
  return page.evaluate(async ({ path, data, authenticated }) => {
    const headers = { 'content-type': 'application/json' }
    if (authenticated) headers['x-dsh-local-search'] = '1'
    const response = await fetch('/api/dsh-local-search/' + path, { method: 'POST', headers, body: JSON.stringify(data) })
    return { status: response.status, data: await response.json() }
  }, { path, data, authenticated })
}

async function send(sessionId, prompt, answer) {
  const conversation = page.locator(`[data-conversation-content][data-conversation-session="${sessionId}"]`)
  const composer = conversation.locator('[data-composer-card]')
  await composer.getByRole('textbox').fill(prompt)
  await composer.locator('button[aria-busy]').click({ timeout })
  await conversation.getByText(answer, { exact: true }).waitFor({ timeout })
}

async function sendLiteralExample(sessionId, sample) {
  const submitted = await rpc(page, 'session/prompt', {
    sessionId, requestId: randomUUID(), mode: 'queue', content: [{ type: 'text', text: sample.prompt }],
  })
  assert.equal(submitted.accepted, true)
  await page.locator(`[data-conversation-content][data-conversation-session="${sessionId}"]`)
    .getByText(sample.reply, { exact: true }).waitFor({ timeout })
}

async function verifyPassiveMemory(sessionId, relaunch) {
  const waitForReviewMode = mode => waitForAsyncPageFunction(page, async mode => {
    const response = await fetch('/api/dsh-memory/review-stats')
    if (!response.ok) throw new Error('Memory review stats are unavailable')
    const { review } = await response.json()
    return review?.mode === mode ? review : undefined
  }, mode, { timeout, polling: 250 })
  if (verifyRetainedTurn) {
    settings = (await openDockSetting(app, page, 'memory')).settings
    const retention = settings.getByRole('checkbox', { name: '重启后保留自动建议', exact: true })
    assert.equal(await retention.isChecked(), false, 'retention starts disabled in a new profile')
    await retention.click({ timeout })
    await waitForAsyncPageFunction(page, async () => {
      const response = await fetch('/api/dsh-memory/pending')
      return response.ok && (await response.json()).retainTurnSuggestions === true
    }, undefined, { timeout })
    await settings.getByRole('checkbox', { name: '重启后保留自动建议', exact: true, checked: true }).waitFor({ timeout })
    const reviewMode = settings.getByRole('combobox', { name: '本机记忆复盘', exact: true })
    assert.equal(await reviewMode.inputValue({ timeout }), 'off')
    await reviewMode.selectOption('active', { timeout })
    assert.deepEqual(await waitForReviewMode('active'), { mode: 'active', revision: 1, confirmed: 0, dismissed: 0 })
    await page.bringToFront()
    await send(sessionId, quotedPreference, quotedReply)
    for (const sample of literalSamples) await sendLiteralExample(sessionId, sample)
  }
  await send(sessionId, observedPreference, preferenceReply)
  const findSuggestion = content => waitForAsyncPageFunction(page, async ({ sessionId, content }) => {
    const response = await fetch('/api/dsh-memory/pending?' + new URLSearchParams({ sessionId }))
    const body = await response.json()
    if (!response.ok || !body.ok) throw new Error('Pending memory is unavailable')
    return body.items.find(entry => entry.item.sessionId === sessionId && entry.item.content === content)
  }, { sessionId, content }, { timeout, polling: 250 })
  const suggestion = await findSuggestion(observedPreference)
  if (verifyRetainedTurn) {
    await send(sessionId, dismissedPreference, dismissedReply)
    const dismissed = await findSuggestion(dismissedPreference)
    settings = (await openDockSetting(app, page, 'memory')).settings
    await settings.getByRole('tab', { name: /^待确认建议/u }).click({ timeout })
    const list = settings.getByRole('tabpanel', { name: /^待确认建议/u })
    await list.getByText('部分自动建议会在本机保留到重启后。建议经确认才成为记忆。').waitFor({ timeout })
    const card = list.locator('article').filter({ hasText: dismissedPreference })
    await card.getByRole('button', { name: '忽略', exact: true }).click({ timeout })
    await card.waitFor({ state: 'detached', timeout })
    await closeIsolatedElectron(app, { child: app.process() })
    settings = undefined
    await relaunch()
    assert.equal((await findSuggestion(observedPreference)).id, suggestion.id, 'restart must restore the same pending suggestion')
    const pending = await page.evaluate(async sessionId => {
      const response = await fetch('/api/dsh-memory/pending?' + new URLSearchParams({ sessionId }))
      if (!response.ok) throw new Error('Pending memory is unavailable')
      return response.json()
    }, sessionId)
    assert.equal(pending.items.some(item => item.id === dismissed.id || item.item.content === dismissedPreference), false)
    assert.equal(pending.items.some(item => item.item.content.includes('无小数序号')), false)
    for (const sample of literalSamples) assert.equal(pending.items.some(item => item.item.content.includes(sample.marker)), false)
    console.log('PASS Desktop quoted preference excluded from the local candidate queue')
    console.log('PASS Desktop SDK indented code and HTML quotation excluded from the local candidate queue')
    console.log('PASS Desktop explicit dismissal and restart recovery')
  }
  const saved = await page.evaluate(async ({ sessionId, suggestionId }) => {
    const query = new URLSearchParams({ sessionId })
    const list = async () => {
      const response = await fetch('/api/dsh-memory/items?' + query)
      if (!response.ok) throw new Error('Memory list is unavailable')
      return response.json()
    }
    const before = await list()
    const response = await fetch('/api/dsh-memory/pending/' + encodeURIComponent(suggestionId) + '?' + query, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ operation: 'confirm' }),
    })
    const confirmation = await response.json()
    const after = await list()
    return { before, confirmation, after }
  }, { sessionId, suggestionId: suggestion.id })
  assert.equal(saved.before.ok, true)
  assert.equal(saved.before.items.some(item => item.content === observedPreference), false)
  assert.equal(saved.confirmation.ok, true)
  assert.deepEqual(saved.after.items.filter(item => item.content === observedPreference), [saved.confirmation.item])
  assert.equal(saved.confirmation.item.sessionId, sessionId)
  assert.equal(saved.confirmation.item.source, 'confirmed-suggestion')
  if (verifyRetainedTurn) {
    const pending = await page.evaluate(async sessionId => {
      const result = await fetch('/api/dsh-memory/pending?' + new URLSearchParams({ sessionId }))
      return result.json()
    }, sessionId)
    assert.equal(pending.ok, true)
    assert.equal(pending.items.some(item => item.id === suggestion.id), false)
    console.log('PASS Desktop retention consent, restart recovery and confirmed candidate removal')
    const { source } = await memoryVersionEvidence(saved.confirmation.item)
    assert.equal(source?.sessionId, sessionId)
    assert.ok(Number.isSafeInteger(source.seq) && source.seq >= 0)
    settings = (await openDockSetting(app, page, 'memory')).settings
    await settings.getByRole('list', { name: '已保存的记忆', exact: true }).getByRole('button').filter({ hasText: observedPreference }).click({ timeout })
    await settings.getByText(/来源轮次.*事件序号/u).waitFor({ timeout })
    console.log('PASS Desktop saved memory displays its verified originating turn')
    assert.deepEqual(await waitForReviewMode('active'), { mode: 'active', revision: 1, confirmed: 1, dismissed: 1 })
    await settings.getByText(/ · 已确认 1 · 已忽略 1$/u).waitFor({ timeout })
    async function openGrowth() {
      const { settings: personalSettings } = await openDockSetting(app, page, 'personal-prompt')
      const overview = personalSettings.locator('[data-dsh-local-growth]')
      await overview.waitFor({ timeout })
      if (!await overview.evaluate(element => element.open)) await overview.locator('summary').press('Enter')
      return overview
    }
    let growth = await openGrowth()
    const growthMemory = growth.getByRole('region', { name: '记忆复盘', exact: true })
    const shownMemoryMode = growthMemory.getByRole('combobox', { name: '记忆复盘状态', exact: true })
    await shownMemoryMode.locator('option[value="active"]:checked').waitFor({ state: 'attached', timeout })
    assert.deepEqual(await growthMemory.locator('dd').allTextContents(), ['1', '1'])
    const growthTasks = growth.getByRole('region', { name: '任务复盘', exact: true })
    const shownTaskMode = growthTasks.getByRole('combobox', { name: '任务复盘状态', exact: true })
    await shownTaskMode.locator('option[value="off"]:checked').waitFor({ state: 'attached', timeout })
    settings = (await openDockSetting(app, page, 'memory')).settings
    const reviewMode = settings.getByRole('combobox', { name: '本机记忆复盘', exact: true })
    await reviewMode.selectOption('paused', { timeout })
    assert.deepEqual(await waitForReviewMode('paused'), { mode: 'paused', revision: 2, confirmed: 1, dismissed: 1 })
    await reviewMode.selectOption('off', { timeout })
    assert.deepEqual(await waitForReviewMode('off'), { mode: 'off', revision: 3, confirmed: 0, dismissed: 0 })
    await settings.getByRole('list', { name: '已保存的记忆', exact: true }).getByText(observedPreference).waitFor({ timeout })
    growth = await openGrowth()
    await growth.getByRole('button', { name: '刷新成长概览' }).click({ timeout })
    await shownMemoryMode.locator('option[value="off"]:checked').waitFor({ state: 'attached', timeout })
    assert.equal(await growthMemory.locator('dl').count(), 0)
    console.log('PASS Desktop local review consent, counts, pause, revocation and shared overview')
    if (verifyMemoryVersionEvidence) await verifyManagedMemoryReplacement(sessionId, saved.confirmation.item, source, relaunch)
  }
}

function memoryVersionEvidence({ id, updatedAt }) {
  return page.evaluate(async ({ id, updatedAt }) => {
    const params = new URLSearchParams({ id, updatedAt: String(updatedAt) })
    const response = await fetch('/api/dsh-memory/source?' + params, { cache: 'no-store' })
    if (!response.ok) throw new Error('Memory source is unavailable')
    return response.json()
  }, { id, updatedAt })
}

async function verifyManagedMemoryReplacement(sessionId, initial, originalSource, relaunch) {
  const memory = () => settings.locator('[data-memory-card="true"]')
  const openMemory = text => memory().getByRole('list', { name: '已保存的记忆', exact: true })
    .getByRole('button').filter({ hasText: text }).click({ timeout })
  const findEdited = ({ id, updatedAt }, content) => waitForAsyncPageFunction(page, async ({ sessionId, id, updatedAt, content }) => {
    const response = await fetch('/api/dsh-memory/items?' + new URLSearchParams({ sessionId }), { cache: 'no-store' })
    if (!response.ok) throw new Error('Saved memory is unavailable')
    const { items } = await response.json()
    return items.find(item => item.id === id && item.updatedAt > updatedAt && item.content === content)
  }, { sessionId, id, updatedAt, content }, { timeout, polling: 250 })

  settings = (await openDockSetting(app, page, 'memory')).settings
  await openMemory(initial.content)
  const advanced = memory().locator('details[data-memory-advanced="true"]')
  if (!await advanced.evaluate(element => element.open)) await advanced.locator(':scope > summary').click({ timeout })
  await advanced.locator('input[type="datetime-local"]').fill('2099-09-15T10:20')
  await memory().getByRole('button', { name: '保存', exact: true }).click({ timeout })
  const dated = await findEdited(initial, initial.content)
  assert.ok(dated.expiresAt > Date.now())
  assert.equal(dated.source, 'confirmed-suggestion')
  assert.deepEqual(await memoryVersionEvidence(initial), { ok: true, source: null })
  assert.deepEqual(await memoryVersionEvidence(dated), { ok: true, source: originalSource })

  const revisedText = '以后请保留此本地偏好的最新版。'
  await memory().locator('textarea[placeholder="只保存你愿意长期保留的事实或偏好…"]').fill(revisedText)
  await memory().getByRole('button', { name: '保存', exact: true }).click({ timeout })
  const revised = await findEdited(dated, revisedText)
  assert.equal(revised.expiresAt, dated.expiresAt)
  assert.deepEqual(await memoryVersionEvidence(dated), { ok: true, source: null })
  const expected = { ok: true, source: null, replacesUpdatedAt: dated.updatedAt }
  assert.deepEqual(await memoryVersionEvidence(revised), expected)
  await memory().locator('[data-memory-replaces-version="true"]').waitFor({ timeout })
  await memory().getByText(/来源轮次.*事件序号/u).waitFor({ state: 'detached', timeout })

  await closeIsolatedElectron(app, { child: app.process() })
  settings = undefined
  await relaunch()
  assert.deepEqual((await readFixtureMemories(sessionId)).filter(item => item.id === initial.id), [revised])
  assert.deepEqual(await memoryVersionEvidence(revised), expected)
  settings = (await openDockSetting(app, page, 'memory')).settings
  await openMemory(revisedText)
  await memory().locator('[data-memory-replaces-version="true"]').waitFor({ timeout })
  console.log('PASS Desktop memory expiry preserves the verified turn and a content replacement survives restart with its predecessor revision')
}

async function openFixtureConversation(workspace) {
  workspace.workspaceId = await createFixtureWorkspace(page, workspace.path)
  workspace.sessionId = await createSessionInWorkspace(page, workspace.workspaceId)
  const composer = page.locator(`[data-conversation-content][data-conversation-session="${workspace.sessionId}"] [data-composer-card]`)
  await composer.locator('button[data-dsh-relay-model-entry]').click({ timeout })
  await page.getByRole('menuitem', { name: /^(模型|Models)(?:\s|$)/u }).click({ timeout })
  await page.locator('[role="menuitemradio"][data-dsh-relay-provider="local-search-fixture"]').first().click({ timeout })
  await composer.getByRole('button', { name: /Local Search Fixture/u }).waitFor({ timeout })
}

async function expectGrowthState(expected) {
  return waitForAsyncPageFunction(page, async ({ path, expected }) => {
    const response = await fetch(path, { cache: 'no-store' })
    if (!response.ok) throw new Error(`Conversation growth returned HTTP ${response.status}`)
    const body = await response.json()
    if (body.ok !== true || !body.growth) throw new Error('Invalid conversation growth state')
    return Object.entries(expected).every(([field, value]) => body.growth[field] === value) ? body.growth : undefined
  }, { path: growthPath, expected }, { timeout, polling: 250 })
}

async function growthControls(container) {
  const overview = container.locator('[data-dsh-local-growth]')
  const summary = overview.locator('summary')
  if (await overview.getAttribute('open', { timeout }) === null) await summary.press('Enter')
  const section = overview.getByRole('region', { name: '对话成长证据', exact: true })
  const mode = section.getByRole('combobox', { name: '对话成长证据状态', exact: true })
  await mode.waitFor({ timeout })
  return { overview, section, mode }
}

async function openNativeGrowthSettings() {
  const { dock } = await openDockSetting(app, page, 'personal-prompt')
  const personal = page.locator('[data-dsh-native-settings="personal"]')
  await dock.locator('#dock-search').fill('记忆')
  await Promise.all([
    personal.waitFor({ timeout }),
    dock.locator('#dock-search-results').getByRole('button', { name: '记忆', exact: true }).click({ timeout }),
  ])
  return personal
}

async function showGrowthCounts(controls, state) {
  for (const [label, count] of [['用户纠正', state.corrections], ['明确记忆请求', state.memoryRequests]]) {
    const row = controls.section.getByText(label, { exact: true }).locator('..')
    await row.getByText(String(count), { exact: true }).waitFor({ timeout })
    assert.equal(await row.locator('dd').textContent(), String(count))
  }
  assert.equal(Date.parse(await controls.section.locator('time').getAttribute('datetime', { timeout })), state.lastObservedAt)
}

async function runGrowthTurn(sessionId, turn, { native = false, whileRunning } = {}) {
  const { cursor } = await rpc(page, 'session/state', { sessionId })
  if (native) await send(sessionId, turn.prompt, turn.reply)
  else {
    const submitted = await rpc(page, 'session/prompt', {
      sessionId, requestId: randomUUID(), mode: 'queue', content: [{ type: 'text', text: turn.prompt }],
    })
    assert.equal(submitted.accepted, true)
  }
  await whileRunning?.()
  await page.locator(`[data-conversation-content][data-conversation-session="${sessionId}"]`)
    .getByText(turn.reply, { exact: true }).waitFor({ timeout })
  const settled = await rpc(page, 'session/wait', { sessionId, afterSeq: cursor, timeoutMs: 15_000 })
  assert.equal(settled.reason, 'idle')
  const { records } = await rpc(page, 'session/events', {
    address: { kind: 'session', sessionId }, throughSeq: settled.state.cursor, maxMessages: 40,
  })
  const events = records.map(({ event }) => event).filter(event => event.seq > cursor)
  const input = events.find(event => event.type === 'user/message' && event.data.source.kind === 'user'
    && event.data.content.some(part => part.type === 'text' && part.text === turn.prompt))
  const end = events.find(event => event.type === 'turn/end' && event.data.reason.kind === 'completed')
  assert.ok(input && end && input.seq < end.seq, 'the native SDK history must contain this exact completed turn')
  return { input, end }
}

async function fixtureMemoryDatabasePath() {
  const paths = []
  for await (const path of glob('memory/*/memories.v1.sqlite', { cwd: home })) paths.push(path)
  assert.equal(paths.length, 1, 'one owner has an isolated memory database')
  return join(home, paths[0])
}

async function readMemoryDatabase(read) {
  const db = new DatabaseSync(await fixtureMemoryDatabasePath(), { readOnly: true })
  try {
    assert.equal(db.prepare('PRAGMA user_version').get().user_version, 1)
    return read(db)
  } finally {
    db.close()
  }
}

function readGrowthRows() {
  return readMemoryDatabase(db => db.prepare('SELECT * FROM memory_growth_observation_v1 ORDER BY event_seq').all()
    .map(row => ({ ...row })))
}

function readGrowthMemoryWork() {
  return readMemoryDatabase(db => db.prepare('SELECT * FROM memory_growth_review_work_v1 ORDER BY event_seq').all()
    .map(row => ({ ...row })))
}

async function setMemoryReviewDeviceState(idleState, onBattery) {
  await app.evaluate(({ powerMonitor }, state) => {
    if (!globalThis.reviewDeviceFixture) {
      powerMonitor.isOnBatteryPower = () => {
        const current = globalThis.reviewDeviceFixture
        if (current.onBattery) current.read.resolve('battery')
        return current.onBattery
      }
      powerMonitor.getSystemIdleState = seconds => {
        const current = globalThis.reviewDeviceFixture
        current.read.resolve(current.idleState + ':' + seconds)
        return current.idleState
      }
    }
    globalThis.reviewDeviceFixture = { ...state, read: Promise.withResolvers() }
  }, { idleState, onBattery })
}

async function waitForMemoryReviewDevice(reason) {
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

async function waitForBackgroundMode(closeBehavior, enabled) {
  await waitForAsyncPageFunction(page, async ({ closeBehavior, enabled }) => {
    const status = await window.dshDesktop.getStatus()
    return status.state === 'ready' && status.background.closeBehavior === closeBehavior
      && status.background.enabled === enabled && status.background.pending === false
  }, { closeBehavior, enabled }, { timeout: launchTimeout })
}

async function enableNativeBackgroundReview() {
  await app.evaluate(({ Menu }) => {
    const find = items => {
      for (const item of items) {
        if (item.type === 'radio' && item.label === '最小化到托盘并开启后台自动化') return item
        const nested = item.submenu && find(item.submenu.items)
        if (nested) return nested
      }
    }
    const action = find(Menu.getApplicationMenu().items)
    if (!action) throw new Error('Native background automation menu action is unavailable')
    action.click()
  })
  await waitForBackgroundMode('minimize-to-tray', true)
  const preferences = JSON.parse(await readFile(join(userData, 'desktop-preferences.json'), 'utf8'))
  assert.equal(preferences.closeBehavior, 'minimize-to-tray')
}

async function restartMemoryReviewRuntime() {
  const dock = app.windows().find(window => window.url().includes('/extensions.html')) ?? await openDockTools(app, page)
  const result = await dock.evaluate(() => window.dshDesktop.restartRuntime())
  assert.equal(result.restarted, true)
  await waitForBackgroundMode('minimize-to-tray', true)
  await waitForAsyncPageFunction(page, async path => {
    try { return (await fetch(path, { cache: 'no-store' })).ok } catch { return false }
  }, growthMemoryReviewPath, { timeout })
  await page.bringToFront()
}

async function fetchMemoryReviewState({ path, expected }) {
  const response = await fetch(path, { cache: 'no-store' })
  const body = await response.json()
  if (!response.ok || body.ok !== true || !body.review) throw new Error('Conversation memory review state is unavailable')
  return Object.entries(expected).every(([field, value]) => body.review[field] === value) ? body.review : undefined
}

function readMemoryReviewState() {
  return waitForMemoryReviewState({})
}

function waitForMemoryReviewState(expected) {
  return waitForAsyncPageFunction(page, fetchMemoryReviewState,
    { path: growthMemoryReviewPath, expected }, { timeout: 95_000, polling: 250 })
}

async function readGrowthPending(sessionId) {
  const state = await page.evaluate(async sessionId => {
    const response = await fetch('/api/dsh-memory/pending?' + new URLSearchParams({ sessionId }), { cache: 'no-store' })
    const body = await response.json()
    if (!response.ok || body.ok !== true) throw new Error('Pending memory is unavailable')
    return body
  }, sessionId)
  assert.equal(state.retainTurnSuggestions, false, 'the separate memory retention setting stays disabled')
  return state.items
}

async function readFixtureMemories(sessionId) {
  return page.evaluate(async sessionId => {
    const response = await fetch('/api/dsh-memory/items?' + new URLSearchParams({ sessionId }), { cache: 'no-store' })
    const body = await response.json()
    if (!response.ok || body.ok !== true) throw new Error('Saved memory is unavailable')
    return body.items
  }, sessionId)
}

function turnOriginDigest(sessionId, { end }) {
  return createHash('sha256').update(JSON.stringify([sessionId, end.seq, end.time])).digest('hex')
}

async function currentGrowthCandidate(sessionId, turn, source) {
  const pending = await readGrowthPending(sessionId)
  assert.equal(pending.length, 1, 'one idle tick proposes exactly one source')
  const [candidate] = pending
  assert.equal(candidate.item.content, turn.content)
  assert.equal(candidate.item.scope, 'session')
  assert.equal(candidate.item.sessionId, sessionId)
  const ready = (await readGrowthMemoryWork()).filter(row => row.status === 'ready')
  assert.equal(ready.length, 1)
  const [row] = ready
  assert.deepEqual(Object.keys(row).sort(), [
    'attempts', 'candidate_id', 'content_digest', 'created_at', 'event_seq', 'origin_digest',
    'retry_at', 'review_revision', 'session_id', 'status',
  ])
  assert.equal(row.session_id, sessionId)
  assert.equal(row.event_seq, source.end.seq)
  assert.equal(row.candidate_id, candidate.id)
  assert.equal(row.created_at, candidate.createdAt)
  assert.equal(row.review_revision, 1)
  assert.equal(row.origin_digest, turnOriginDigest(sessionId, source))
  assert.match(row.content_digest, /^[0-9a-f]{64}$/u)
  assert.equal(JSON.stringify(row).includes(turn.content), false, 'the candidate database row stores only a source reference')
  return candidate
}

async function decideGrowthCandidate(content, label) {
  settings = (await openDockSetting(app, page, 'memory')).settings
  await settings.getByRole('tab', { name: /^待确认建议/u }).click({ timeout })
  const panel = settings.getByRole('tabpanel', { name: /^待确认建议/u })
  const card = panel.locator('article').filter({ hasText: content })
  await card.getByText(content, { exact: true }).waitFor({ timeout })
  await card.getByRole('button', { name: label, exact: true }).click({ timeout })
  await card.waitFor({ state: 'detached', timeout })
}

function roundTripLedger() {
  return readMemoryDatabase(db => ({
    capture: { ...db.prepare('SELECT * FROM memory_growth_mode_v1').get() },
    review: { ...db.prepare('SELECT * FROM memory_growth_review_policy_v1').get() },
    sources: db.prepare('SELECT * FROM memory_growth_observation_v1 ORDER BY session_id,event_seq').all().map(row => ({ ...row })),
    work: db.prepare('SELECT * FROM memory_growth_review_work_v1 ORDER BY session_id,event_seq').all().map(row => ({ ...row })),
    memoryRevision: db.prepare('SELECT revision FROM memory_snapshot WHERE id=1').get()?.revision,
    schemaVersion: db.prepare('PRAGMA user_version').get().user_version,
  }))
}

function stableMemoryRecord(item) {
  const { id, scope, sessionId, content, source, createdAt, updatedAt } = item
  return { id, scope, sessionId, content, source, createdAt, updatedAt }
}

async function verifyRoundTripMemory(sessionId, expected) {
  assert.deepEqual((await readEvolutionScopedMemories(page, sessionId)).map(stableMemoryRecord), [stableMemoryRecord(expected)])
}

async function openPreviousDesktop(roundTrip) {
  const previous = await launchEvolutionPreviousDesktop(roundTrip.artifact, { environment: roundTrip.environment, home, userData })
  app = previous.app
  page = previous.page
  roundTrip.launches.push({ stage: 'previous-desktop', ...previous.proof })
}

async function seedPreviousDesktop(roundTrip) {
  memoryReviewStage = 'seed a session and a canonical memory through the previous packaged Runtime'
  await openPreviousDesktop(roundTrip)
  const workspaceId = await createFixtureWorkspace(page, join(temporary, 'previous-workspace'))
  const created = await rpc(page, 'session/create', { workspaceId })
  assert.equal(typeof created.sessionId, 'string')
  roundTrip.legacySessionId = created.sessionId
  await rpc(page, 'session/rename', { sessionId: created.sessionId, title: 'Previous desktop memory fixture' })
  roundTrip.legacyMemory = await saveEvolutionScopedMemory(page, created.sessionId, '旧版桌面写入的隔离测试记忆。')
  await verifyRoundTripMemory(created.sessionId, roundTrip.legacyMemory)
  await closeIsolatedElectron(app, { child: app.process() })
  app = settings = undefined
}

async function exercisePreviousDesktopRollback(roundTrip, sessionId, source, candidateId) {
  memoryReviewStage = 'reopen the previous packaged Runtime while the current reference is pending'
  const before = await roundTripLedger()
  assert.equal(before.schemaVersion, 1)
  assert.equal(before.review.enabled, 1)
  assert.equal(before.work.length, 1)
  assert.equal(before.work[0].candidate_id, candidateId)
  await openPreviousDesktop(roundTrip)
  await verifyRoundTripMemory(roundTrip.legacySessionId, roundTrip.legacyMemory)
  const { records } = await rpc(page, 'session/events', {
    address: { kind: 'session', sessionId }, throughSeq: source.end.seq, maxMessages: 40,
  })
  const events = records.map(({ event }) => event)
  for (const original of [source.input, source.end]) {
    const event = events.find(candidate => candidate.type === original.type && candidate.seq === original.seq)
    assert.equal(event?.time, original.time, 'the previous Runtime must read the same event identity')
    assert.deepEqual(event.data, original.data, 'the previous Runtime must read the same source event')
  }
  const previousRouteStatus = await page.evaluate(async path => (await fetch(path, { cache: 'no-store' })).status, growthMemoryReviewPath)
  assert.ok([404, 405].includes(previousRouteStatus), 'the previous bundled Runtime must have its original route surface')
  const edited = await saveEvolutionScopedMemory(page, roundTrip.legacySessionId, '回退后的旧版桌面更新了这条隔离记忆。', roundTrip.legacyMemory)
  assert.equal(edited.id, roundTrip.legacyMemory.id)
  assert.ok(edited.updatedAt > roundTrip.legacyMemory.updatedAt)
  await verifyRoundTripMemory(roundTrip.legacySessionId, edited)
  roundTrip.legacyMemory = edited
  await closeIsolatedElectron(app, { child: app.process() })
  app = settings = undefined
  const after = await roundTripLedger()
  assert.equal(after.memoryRevision, before.memoryRevision + 1, 'the previous Runtime must commit a normal memory update')
  assert.deepEqual({ ...after, memoryRevision: before.memoryRevision }, before, 'all current schema references and grants must survive the previous write')
  roundTrip.ledgerDigest = createHash('sha256').update(JSON.stringify({ ...after, memoryRevision: undefined })).digest('hex')
}

async function verifyIdleConversationMemoryReview(relaunch, roundTrip) {
  memoryReviewStage = 'capture a memory request with idle review and background automation off'
  await waitForBackgroundMode('quit', false)
  const prediction = await disableNativePromptPrediction(app, page)
  assert.equal(prediction.saved.enabled, false)
  const workspace = workspaces[0]
  if (roundTrip) await verifyRoundTripMemory(roundTrip.legacySessionId, roundTrip.legacyMemory)
  await openFixtureConversation(workspace)
  const { sessionId, workspaceId } = workspace
  await rpc(page, 'session/rename', { sessionId, title: 'Idle conversation memory review' })
  assert.deepEqual(await readMemoryReviewState(), { enabled: false, revision: 0, pending: 0 })

  settings = (await openDockSetting(app, page, 'personal-prompt')).settings
  let controls = await growthControls(settings)
  await controls.mode.selectOption('active', { timeout })
  await expectGrowthState({ mode: 'active', revision: 1, corrections: 0, memoryRequests: 0 })
  await page.bringToFront()
  const first = await runGrowthTurn(sessionId, memoryReviewTurns.confirm, { native: true })
  await expectGrowthState({ memoryRequests: 1, lastObservedAt: first.end.time })
  assert.deepEqual(await readGrowthPending(sessionId), [])

  memoryReviewStage = 'enable Desktop background automation while idle review is off'
  await setMemoryReviewDeviceState('idle', false)
  await enableNativeBackgroundReview()
  assert.deepEqual(await readMemoryReviewState(), { enabled: false, revision: 0, pending: 0 })
  assert.deepEqual(await readGrowthPending(sessionId), [])
  assert.deepEqual(await readGrowthMemoryWork(), [])
  await navigateNativeBrowserSession(await app.browserWindow(page), sessionId)
  await setMemoryReviewDeviceState('active', false)
  memoryReviewStage = 'allow idle conversation review and keep active work foreground'
  settings = (await openDockSetting(app, page, 'personal-prompt')).settings
  controls = await growthControls(settings)
  const allowReview = controls.section.getByRole('checkbox', { name: '空闲时从明确记忆请求生成建议', exact: true })
  assert.equal(await allowReview.isChecked(), false)
  await allowReview.click({ timeout })
  await waitForMemoryReviewState({ enabled: true, revision: 1, pending: 0 })
  await allowReview.and(controls.section.locator('input:checked')).waitFor({ timeout })
  const sources = [first]
  if (!roundTrip) {
    sources.push(await runGrowthTurn(sessionId, memoryReviewTurns.dismiss), await runGrowthTurn(sessionId, memoryReviewTurns.revoke))
  }
  const [, second, third] = sources
  await expectGrowthState({ memoryRequests: sources.length, corrections: 0, lastObservedAt: sources.at(-1).end.time })
  const rows = await readGrowthRows()
  assert.deepEqual(rows, sources.map(({ input, end }) => ({
    session_id: sessionId, event_seq: end.seq, event_time: end.time,
    input_seq: input.seq, input_time: input.time, workspace_id: workspaceId, grant_revision: 1, kind: 'memory-request',
  })))

  if (!roundTrip) {
    await restartMemoryReviewRuntime()
    await waitForMemoryReviewDevice('active:15')
  }
  assert.deepEqual(await readGrowthPending(sessionId), [])
  assert.deepEqual(await readGrowthMemoryWork(), [])

  const allowIdleReview = async () => {
    await setMemoryReviewDeviceState('idle', false)
    await restartMemoryReviewRuntime()
    await waitForMemoryReviewDevice('idle:15')
    await waitForMemoryReviewState({ enabled: true, revision: 1, pending: 1 })
    await setMemoryReviewDeviceState('active', false)
  }

  memoryReviewStage = 'create one reference on idle AC'
  await allowIdleReview()
  const original = await currentGrowthCandidate(sessionId, memoryReviewTurns.confirm, first)
  assert.deepEqual(await readFixtureMemories(sessionId), [])
  const log = await waitForSessionLog(join(home, 'sessions'), sessionId)
  const durableEvents = (await readSessionLogText(log)).trimEnd().split(/\r?\n/u).slice(1).map(line => JSON.parse(line))
  assert.ok(durableEvents.some(event => event.type === 'turn/end' && event.seq === first.end.seq && event.time === first.end.time))
  assert.ok(durableEvents.some(event => event.type === 'user/message' && event.seq === first.input.seq && event.time === first.input.time))

  memoryReviewStage = 'cold restart on battery and read the same candidate'
  await closeIsolatedElectron(app, { child: app.process() })
  app = settings = undefined
  if (roundTrip) await exercisePreviousDesktopRollback(roundTrip, sessionId, first, original.id)
  await relaunch({ idleState: 'idle', onBattery: true })
  await waitForBackgroundMode('minimize-to-tray', true)
  if (!roundTrip) await waitForMemoryReviewDevice('battery')
  await navigateNativeBrowserSession(await app.browserWindow(page), sessionId)
  await page.locator(`[data-conversation-content][data-conversation-session="${sessionId}"]`)
    .getByText((roundTrip ? memoryReviewTurns.confirm : memoryReviewTurns.revoke).reply, { exact: true }).waitFor({ timeout })
  if (roundTrip) await verifyRoundTripMemory(roundTrip.legacySessionId, roundTrip.legacyMemory)
  assert.deepEqual(await waitForMemoryReviewState({ enabled: true, revision: 1, pending: 1 }),
    { enabled: true, revision: 1, pending: 1 })
  assert.deepEqual(await currentGrowthCandidate(sessionId, memoryReviewTurns.confirm, first), original)
  assert.deepEqual(await readFixtureMemories(sessionId), [])
  memoryReviewStage = 'confirm the existing Memory card and verify its exact source'
  await decideGrowthCandidate(memoryReviewTurns.confirm.content, '确认保存')
  const [accepted, ...duplicates] = await readFixtureMemories(sessionId)
  assert.deepEqual(duplicates, [])
  assert.equal(accepted.id, original.id)
  assert.equal(accepted.content, memoryReviewTurns.confirm.content)
  assert.equal(accepted.source, 'confirmed-suggestion')
  assert.equal(accepted.sessionId, sessionId)
  const lineage = await page.evaluate(async ({ id, updatedAt }) => {
    const response = await fetch('/api/dsh-memory/source?' + new URLSearchParams({ id, updatedAt: String(updatedAt) }))
    if (!response.ok) throw new Error('Accepted memory source is unavailable')
    return (await response.json()).source
  }, accepted)
  assert.deepEqual(lineage, { sessionId, seq: first.end.seq, time: first.end.time })
  assert.deepEqual(await readGrowthPending(sessionId), [])
  if (roundTrip) {
    assert.deepEqual(growthRequests, ['confirm'])
    assert.deepEqual(modelErrors, [])
    assert.deepEqual(growthPageErrors, [])
    assert.deepEqual(roundTrip.launches.map(item => item.stage),
      ['previous-desktop', 'current-source', 'previous-desktop', 'current-source'])
    const proofPath = join(temporary, 'evolution-desktop-roundtrip.json')
    const proof = {
      passed: true, kind: 'windows-desktop-profile-roundtrip', sourceCommit: roundTrip.sourceCommit,
      launchOrder: roundTrip.launches, previousArtifact: roundTrip.artifact, databaseSchema: 1,
      canonicalMemoryRoundTrip: true, pendingReferencePreserved: true,
      currentStateDigestAfterPreviousWrite: roundTrip.ledgerDigest, oldRuntimeReadExactEvents: true,
      candidateConfirmedWithExactSource: true, explicitTurns: growthRequests.length, paidRequests: 0,
    }
    await writeFile(proofPath, JSON.stringify(proof, null, 2) + '\n')
    console.log('Windows Desktop profile round-trip evidence', proofPath)
    return
  }

  memoryReviewStage = 'dismiss the second candidate and advance to the third'
  await allowIdleReview()
  await currentGrowthCandidate(sessionId, memoryReviewTurns.dismiss, second)
  await decideGrowthCandidate(memoryReviewTurns.dismiss.content, '忽略')
  assert.deepEqual(await readGrowthPending(sessionId), [])
  await allowIdleReview()
  const revoked = await currentGrowthCandidate(sessionId, memoryReviewTurns.revoke, third)
  assert.deepEqual(await readFixtureMemories(sessionId), [accepted])

  memoryReviewStage = 'revoke conversation evidence and reject the stale candidate ID'
  settings = (await openDockSetting(app, page, 'personal-prompt')).settings
  controls = await growthControls(settings)
  await controls.mode.selectOption('off', { timeout })
  await expectGrowthState({ mode: 'off', revision: 2, memoryRequests: 0 })
  await waitForMemoryReviewState({ enabled: false, revision: 2, pending: 0 })
  assert.deepEqual(await readGrowthRows(), [])
  assert.deepEqual(await readGrowthMemoryWork(), [])
  await readMemoryDatabase(db => {
    assert.ok(db.prepare('SELECT 1 FROM memory_turn_confirmation_v1 WHERE digest = ?').get(turnOriginDigest(sessionId, first)))
    assert.ok(db.prepare('SELECT 1 FROM memory_turn_dismissal_v1 WHERE digest = ?').get(turnOriginDigest(sessionId, second)))
  })
  assert.deepEqual(await readGrowthPending(sessionId), [])
  const stale = await page.evaluate(async ({ id, sessionId }) => {
    const response = await fetch('/api/dsh-memory/pending/' + encodeURIComponent(id) + '?' + new URLSearchParams({ sessionId }), {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ operation: 'confirm' }),
    })
    return { status: response.status, body: await response.json() }
  }, { id: revoked.id, sessionId })
  assert.deepEqual(stale, { status: 400, body: { ok: false, code: 'not-found' } })
  assert.deepEqual(await readFixtureMemories(sessionId), [accepted])

  assert.deepEqual(growthRequests, Object.keys(memoryReviewTurns))
  assert.deepEqual(modelErrors, [])
  assert.deepEqual(growthPageErrors, [])
  console.log(JSON.stringify({
    passed: true, mode: 'source-electron', explicitTurns: growthRequests.length, titleRequests: growthTitleRequests.size,
    promptPredictionDisabled: true, localGrowthRequests: 0, paidRequests: 0, referenceOnly: true,
    deferred: ['active', 'battery'], resumed: 'idle-on-ac', restart: true,
    confirmed: 1, dismissed: 1, revoked: 1, staleCandidateRejected: true, pageErrors: growthPageErrors.length,
  }))
}

async function verifyConversationGrowthConsent(launch) {
  const prediction = await disableNativePromptPrediction(app, page)
  assert.equal(prediction.saved.enabled, false)
  const workspace = workspaces[0]
  await openFixtureConversation(workspace)
  const { sessionId, workspaceId } = workspace
  await rpc(page, 'session/rename', { sessionId, title: 'Conversation growth verification' })
  await expectGrowthState({ mode: 'off', revision: 0, corrections: 0, memoryRequests: 0 })
  await runGrowthTurn(sessionId, growthTurns.beforeGrant, { native: true })
  settings = (await openDockSetting(app, page, 'personal-prompt')).settings
  const embedded = await growthControls(settings)
  assert.equal(await embedded.mode.inputValue(), 'off')
  await embedded.mode.selectOption('active', { timeout })
  await expectGrowthState({ mode: 'active', revision: 1, corrections: 0, memoryRequests: 0 })

  const correction = await runGrowthTurn(sessionId, growthTurns.correction)
  await expectGrowthState({ corrections: 1, memoryRequests: 0, lastObservedAt: correction.end.time })
  const memory = await runGrowthTurn(sessionId, growthTurns.memory)
  await expectGrowthState({ corrections: 1, memoryRequests: 1, lastObservedAt: memory.end.time })
  await runGrowthTurn(sessionId, growthTurns.model)
  await runGrowthTurn(sessionId, growthTurns.quote)
  await runGrowthTurn(sessionId, growthTurns.held, { whileRunning: async () => {
    try {
      await Promise.race([heldTurnStarted.promise, delay(timeout, undefined, { ref: false })
        .then(() => { throw new Error('The synthetic held request did not start') })])
      await embedded.mode.selectOption('paused', { timeout })
      const paused = await expectGrowthState({ mode: 'paused', revision: 2, corrections: 1, memoryRequests: 1 })
      const stale = await page.evaluate(async path => {
        const response = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ mode: 'off', revision: 1 }) })
        return { status: response.status, body: await response.json() }
      }, growthPath)
      assert.equal(stale.status, 409)
      assert.deepEqual(stale.body.growth, paused)
      await embedded.mode.selectOption('active', { timeout })
      await expectGrowthState({ mode: 'active', revision: 3, corrections: 1, memoryRequests: 1 })
    } finally {
      releaseHeldTurn.resolve()
    }
  } })
  const fresh = await runGrowthTurn(sessionId, growthTurns.fresh)
  const active = await expectGrowthState({ mode: 'active', revision: 3, corrections: 2, memoryRequests: 1, lastObservedAt: fresh.end.time })
  await embedded.overview.getByRole('button', { name: '刷新成长概览', exact: true }).click({ timeout })
  await showGrowthCounts(embedded, active)

  const expected = [[correction, 'correction', 1], [memory, 'memory-request', 1], [fresh, 'correction', 3]]
    .map(([{ input, end }, kind, grantRevision]) => ({
      session_id: sessionId, event_seq: end.seq, event_time: end.time, input_seq: input.seq, input_time: input.time,
      workspace_id: workspaceId, grant_revision: grantRevision, kind,
    }))
  assert.deepEqual(await readGrowthRows(), expected, 'only exact authorized references are stored without message content')
  const log = await waitForSessionLog(join(home, 'sessions'), sessionId)
  const durableEvents = (await readSessionLogText(log)).trimEnd().split(/\r?\n/u).slice(1).map(line => JSON.parse(line))
  for (const row of expected) {
    assert.ok(durableEvents.some(event => event.type === 'turn/end' && event.seq === row.event_seq && event.time === row.event_time))
    assert.ok(durableEvents.some(event => event.type === 'user/message' && event.seq === row.input_seq && event.time === row.input_time))
  }
  await closeIsolatedElectron(app, { child: app.process() })
  app = settings = undefined
  await launch()
  await navigateNativeBrowserSession(await app.browserWindow(page), sessionId)
  await page.locator(`[data-conversation-content][data-conversation-session="${sessionId}"]`)
    .getByText(growthTurns.fresh.reply, { exact: true }).waitFor({ timeout })
  assert.deepEqual(await readGrowthRows(), expected, 'reloading the same source journal must not re-record it')
  // The regular composer can contribute after a cold start before opening growth settings.
  const resumed = await runGrowthTurn(sessionId, growthTurns.afterRestart, { native: true })
  const restored = await expectGrowthState({ mode: 'active', revision: 3, corrections: 3, memoryRequests: 1, lastObservedAt: resumed.end.time })
  expected.push({
    session_id: sessionId, event_seq: resumed.end.seq, event_time: resumed.end.time, input_seq: resumed.input.seq, input_time: resumed.input.time,
    workspace_id: workspaceId, grant_revision: 3, kind: 'correction',
  })
  assert.deepEqual(await readGrowthRows(), expected)
  const durableAfterRestart = (await readSessionLogText(log)).trimEnd().split(/\r?\n/u).slice(1).map(line => JSON.parse(line))
  assert.ok(durableAfterRestart.some(event => event.type === 'user/message' && event.seq === resumed.input.seq && event.time === resumed.input.time))
  assert.ok(durableAfterRestart.some(event => event.type === 'turn/end' && event.seq === resumed.end.seq && event.time === resumed.end.time))

  const personal = await openNativeGrowthSettings()
  const native = await growthControls(personal)
  assert.equal(await native.mode.inputValue(), 'active')
  await showGrowthCounts(native, restored)
  await native.mode.selectOption('off', { timeout })
  const off = { mode: 'off', revision: 4, corrections: 0, memoryRequests: 0 }
  assert.deepEqual(await expectGrowthState(off), off)
  assert.deepEqual(await readGrowthRows(), [])
  await page.keyboard.press('Escape')
  await personal.waitFor({ state: 'hidden', timeout })
  await runGrowthTurn(sessionId, growthTurns.afterRevocation)
  assert.deepEqual(await expectGrowthState(off), off)
  assert.deepEqual(await readGrowthRows(), [])
  assert.deepEqual(growthRequests, Object.keys(growthTurns))
  assert.deepEqual(modelErrors, [])
  assert.deepEqual(growthPageErrors, [])
  console.log(JSON.stringify({
    passed: true, mode: 'source-electron', explicitTurns: growthRequests.length, titleRequests: growthTitleRequests.size,
    promptPredictionDisabled: true, localGrowthRequests: 0, paidRequests: 0,
    corrections: restored.corrections, memoryRequests: restored.memoryRequests, revisions: [0, 1, 2, 3, 4],
    sqliteReferences: expected.length, exactDurableSource: true, embeddedAndNative: true, restart: true,
    staleGrantRejected: true, revokedReferences: 0, pageErrors: growthPageErrors.length,
  }))
}

function readGrowthCapture() {
  return readMemoryDatabase(db => {
    db.exec('BEGIN')
    try {
      const readRows = table => db.prepare(`SELECT * FROM ${table} ORDER BY session_id, event_seq`).all().map(row => ({ ...row }))
      return {
        observations: readRows('memory_growth_observation_v1'),
        pending: readRows('memory_growth_capture_pending_v1'),
        watermark: readRows('memory_growth_capture_watermark_v1'),
      }
    } finally {
      db.exec('ROLLBACK')
    }
  })
}

async function waitForGrowthRecovery(description, check, timeoutMs = timeout) {
  const deadline = Date.now() + timeoutMs
  do {
    const result = await check()
    if (result) return result
    await delay(100)
  } while (Date.now() < deadline)
  assert.fail(`Timed out waiting for ${description}`)
}

function setGrowthCaptureInterruption(databasePath, enabled) {
  const db = new DatabaseSync(databasePath)
  try {
    db.exec('PRAGMA busy_timeout = 5000')
    assert.equal(db.prepare('PRAGMA user_version').get().user_version, 1)
    db.exec(enabled ? `CREATE TRIGGER fixture_abort_growth_capture BEFORE INSERT ON memory_growth_observation_v1
      BEGIN SELECT RAISE(ABORT, 'fixture interrupted growth settlement'); END;` : 'DROP TRIGGER fixture_abort_growth_capture')
  } finally {
    db.close()
  }
}

async function verifyInterruptedConversationGrowth(launch, interruptedMainPid) {
  const prediction = await disableNativePromptPrediction(app, page)
  assert.equal(prediction.saved.enabled, false)
  const workspace = workspaces[0]
  await openFixtureConversation(workspace)
  const { sessionId, workspaceId } = workspace
  await rpc(page, 'session/rename', { sessionId, title: 'Conversation growth recovery verification' })
  await expectGrowthState({ mode: 'off', revision: 0, corrections: 0, memoryRequests: 0 })
  const personal = await openNativeGrowthSettings()
  const grant = await growthControls(personal)
  assert.equal(await grant.mode.inputValue(), 'off')
  await grant.mode.selectOption('active', { timeout })
  const active = await expectGrowthState({ mode: 'active', revision: 1, corrections: 0, memoryRequests: 0 })
  await page.keyboard.press('Escape')
  await personal.waitFor({ state: 'hidden', timeout })

  const empty = { observations: [], pending: [], watermark: [] }
  assert.deepEqual(await readGrowthCapture(), empty)
  const databasePath = await realpath(await fixtureMemoryDatabasePath())
  assert.match(relative(await realpath(home), databasePath), /^memory[\\/][^\\/]+[\\/]memories\.v1\.sqlite$/u,
    'the interruption trigger is restricted to the isolated owner database')
  setGrowthCaptureInterruption(databasePath, true)
  const { input, end } = await runGrowthTurn(sessionId, interruptedGrowthTurn, { native: true })
  const rejected = await waitForGrowthRecovery('the persisted retry after the injected observation failure', async () => {
    const state = await readGrowthCapture()
    return state.pending.some(row => row.attempts >= 1) ? state : undefined
  })

  // Compare the SDK's exact input and completed end with the durable events before killing the writer.
  const log = await waitForSessionLog(join(home, 'sessions'), sessionId)
  const events = (await readSessionLogText(log)).trimEnd().split(/\r?\n/u).slice(1).map(line => JSON.parse(line))
  const persistedInput = events.find(event => event.seq === input.seq)
  const persistedEnd = events.find(event => event.seq === end.seq)
  assert.equal(persistedInput?.type, 'user/message')
  assert.equal(persistedInput.time, input.time)
  assert.equal(persistedInput.data.id, input.data.id)
  assert.equal(persistedInput.data.source.kind, 'user')
  assert.ok(persistedInput.data.source.rpcId)
  assert.equal(persistedInput.data.source.rpcId, input.data.source.rpcId)
  assert.deepEqual(persistedInput.data.content, [{ type: 'text', text: interruptedGrowthTurn.prompt }])
  assert.equal(persistedEnd?.type, 'turn/end')
  assert.equal(persistedEnd.time, end.time)
  assert.equal(persistedEnd.data.turn, end.data.turn)
  assert.equal(persistedEnd.data.reason.kind, 'completed')
  const start = events.findLast(event => event.type === 'turn/start' && event.seq < input.seq)
  assert.equal(start?.data.turn, end.data.turn)

  const observation = {
    session_id: sessionId, event_seq: end.seq, event_time: end.time, input_seq: input.seq, input_time: input.time,
    workspace_id: workspaceId, grant_revision: active.revision, kind: 'correction',
  }
  assert.equal(rejected.pending.length, 1)
  const { attempts, retry_at: retryAt } = rejected.pending[0]
  assert.ok(Number.isSafeInteger(attempts) && attempts >= 1)
  assert.ok(Number.isSafeInteger(retryAt) && retryAt > end.time)
  const inputDigest = createHash('sha256').update(JSON.stringify([
    persistedInput.data.id, persistedInput.data.source.rpcId, 'correction', interruptedGrowthTurn.prompt,
  ])).digest('hex')
  const reference = { ...observation, start_seq: start.seq, start_time: start.time, turn: end.data.turn, input_digest: inputDigest }
  assert.deepEqual(rejected, { ...empty, pending: [{ ...reference, attempts, retry_at: retryAt }] },
    'the failed settlement must leave the exact pending source and preserve the observation and cursor')
  assert.deepEqual(growthRequests, ['interrupted'])

  const child = app.process()
  assert.equal(await app.evaluate(() => process.pid), interruptedMainPid)
  const interruptedPids = await ownedProcessIds(child.pid)
  assert.ok(interruptedPids.includes(interruptedMainPid), 'the verified Electron main process still belongs to the isolated launcher')
  assert.ok(interruptedPids.length > 1, 'the isolated Electron process tree has descendants to interrupt')
  assert.equal(child.exitCode, null)
  await terminateChildProcessTree(child)
  await waitForGrowthRecovery('all interrupted Electron processes to terminate', async () =>
    (child.exitCode !== null || child.signalCode !== null) && await ownedProcessesStopped(interruptedPids), 15_000)
  assert.notEqual(child.exitCode, 0)
  app = page = settings = undefined
  const stopped = await readGrowthCapture()
  assert.equal(stopped.pending.length, 1)
  const { attempts: stoppedAttempts, retry_at: stoppedRetryAt, ...stoppedReference } = stopped.pending[0]
  assert.ok(stoppedAttempts >= attempts && stoppedRetryAt >= retryAt)
  assert.deepEqual(stoppedReference, reference)
  assert.deepEqual(stopped.observations, empty.observations)
  assert.deepEqual(stopped.watermark, empty.watermark)
  assert.equal(await realpath(await fixtureMemoryDatabasePath()), databasePath)
  setGrowthCaptureInterruption(databasePath, false)

  const recoveredPid = await launch()
  const recovered = await waitForGrowthRecovery('automatic settlement from the persisted input', async () => {
    const state = await readGrowthCapture()
    return state.pending.length === 0 && state.observations.length > 0 ? state : undefined
  })
  assert.deepEqual(recovered, {
    observations: [observation], pending: [], watermark: [{ session_id: sessionId, event_seq: end.seq, event_time: end.time }],
  })
  const settled = { mode: 'active', revision: active.revision, corrections: 1, memoryRequests: 0, lastObservedAt: end.time }
  assert.deepEqual(await expectGrowthState(settled), settled)
  assert.deepEqual(growthRequests, ['interrupted'], 'automatic recovery must not request a model completion')

  await closeIsolatedElectron(app, { child: app.process() })
  app = page = settings = undefined
  const replayPid = await launch()
  await navigateNativeBrowserSession(await app.browserWindow(page), sessionId)
  await page.locator(`[data-conversation-content][data-conversation-session="${sessionId}"]`)
    .getByText(interruptedGrowthTurn.reply, { exact: true }).waitFor({ timeout })
  assert.deepEqual(await expectGrowthState(settled), settled)
  assert.deepEqual(await readGrowthCapture(), recovered, 'opening the saved source again cannot add another observation')
  const revoke = await growthControls(await openNativeGrowthSettings())
  await revoke.mode.selectOption('off', { timeout })
  const off = { mode: 'off', revision: active.revision + 1, corrections: 0, memoryRequests: 0 }
  assert.deepEqual(await expectGrowthState(off), off)
  assert.deepEqual(await readGrowthCapture(), empty)
  assert.deepEqual(growthRequests, ['interrupted'])
  assert.equal(growthTitleRequests.size, 0)
  assert.deepEqual(modelErrors, [])
  assert.deepEqual(growthPageErrors, [])
  const evidence = {
    passed: true, mode: 'source-electron', interruptedLauncherPid: child.pid, interruptedMainPid, interruptedPids, recoveredPid, replayPid,
    interruptionExitCode: child.exitCode, interruptionSignal: child.signalCode, retryAttempts: stoppedAttempts,
    exactDurableSource: true, recovered, explicitTurns: growthRequests.length, titleRequests: growthTitleRequests.size,
    localGrowthRequests: 0, pageErrors: growthPageErrors.length, revoked: off,
  }
  const evidencePath = join(temporary, 'conversation-growth-recovery.json')
  await writeFile(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`)
  console.log('Windows conversation growth interruption recovery evidence', evidencePath)
  console.log(JSON.stringify(evidence))
}

try {
  const isolateProfile = !!packagedExecutable || previousDesktopPath !== undefined || verifyConversationGrowthRecovery
  await Promise.all([home, userData, ...workspaces.map(workspace => workspace.path)].map(path => mkdir(path)))
  if (isolateProfile) {
    for (const directory of ['profile', 'roaming', 'local', 'documents', 'scratch']) {
      await mkdir(join(temporary, directory))
    }
  }
  if (previousDesktopPath) await mkdir(join(temporary, 'previous-workspace'))
  await writeFile(join(workspaces[0].path, knowledgeFile), `# 雨燕索引\n\n## CheckoutCatalogBridge\n\n${knowledgePassage}。\n`)
  await new Promise((resolve, reject) => {
    model.once('error', reject)
    model.listen(0, '127.0.0.1', resolve)
  })
  await seedPrimaryRuntimePermissionForTest({ userData })
  await writeFile(join(userData, 'star-prompt-state.json'), JSON.stringify({ schemaVersion: 1, shownVersions: [STAR_PROMPT_VERSION] }))
  if (verifyConversationMemoryReview || verifyConversationGrowthRecovery) {
    await writeFile(join(userData, 'desktop-preferences.json'), JSON.stringify({ closeBehavior: 'quit' }))
  }
  const workspaceIsolation = isolateProfile
    ? `- id: workspace-controller\n  config:\n    documentsDirectory: ${JSON.stringify(join(temporary, 'documents'))}\n` : ''
  await writeFile(join(home, 'cordis.patch.yml'),
    `- id: ui-settings-account\n  config:\n    step: done\n    completion: skipped\n- id: memory\n  config:\n    suggestAfterTurns: ${!(verifyConversationMemoryReview || verifyConversationGrowthRecovery)}\n${workspaceIsolation}`)
  await writeFile(join(home, 'settings.yaml'), JSON.stringify({ 'llm-pi-ai': { providers: {
    'local-search-fixture': { api: 'openai-completions', apiKeyEnv: 'DSH_LOCAL_SEARCH_FIXTURE_KEY',
      baseURL: `http://127.0.0.1:${model.address().port}/v1`, models: [{ id: 'local-search-fixture', name: 'Local Search Fixture' }] },
  } } }))
  const env = { ...process.env }
  for (const key of Object.keys(env)) {
    if (/^(?:DSH_|DEEPSEEK|OPENAI|ANTHROPIC|BAI_|ELECTRON_|NODE_OPTIONS$|NODE_PATH$)|(?:KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL|AUTH)(?:_|$)/iu.test(key)) delete env[key]
  }
  if (isolateProfile) {
    for (const key of Object.keys(env)) if (/(?:^|_)(?:ALL|HTTPS?|FTP)_PROXY$/iu.test(key)) delete env[key]
    Object.assign(env, {
      USERPROFILE: join(temporary, 'profile'), HOME: join(temporary, 'profile'),
      APPDATA: join(temporary, 'roaming'), LOCALAPPDATA: join(temporary, 'local'),
      TEMP: join(temporary, 'scratch'), TMP: join(temporary, 'scratch'), NO_PROXY: '127.0.0.1,localhost',
    })
  }
  if (verifyConversationGrowthRecovery) {
    const profile = env.USERPROFILE
    const drive = parse(profile).root.slice(0, 2)
    Object.assign(env, {
      HOMEDRIVE: drive, HOMEPATH: profile.slice(drive.length), TMPDIR: env.TEMP, DSH_TELEMETRY_MODE: 'DISABLED',
    })
  }
  const launchEnvironment = {
    ...env, DSH_HOME: home, DSH_DESKTOP_USER_DATA: userData, DSH_AGENTS_HOME: join(temporary, previousDesktopPath ? 'agents' : 'agents-home'),
    DSH_DESKTOP_DISABLE_UPDATES: '1', DSH_DESKTOP_DISABLE_PROTOCOL_REGISTRATION: '1', DSH_TELEMETRY_DISABLED: '1',
    DSH_LOCAL_SEARCH_FIXTURE_KEY: 'synthetic-local-search-key',
  }
  const roundTrip = previousDesktopPath ? {
    artifact: await inspectEvolutionPreviousDesktop(previousDesktopPath), environment: launchEnvironment, launches: [],
    sourceCommit: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: resolve(appDir, '../..'), encoding: 'utf8' }).trim(),
  } : undefined
  const launch = async (reviewDevice) => {
    const sourceEntry = join(appDir, 'src/main.mjs')
    let recoveryMainPid
    app = await electron.launch({
      executablePath: packagedExecutable || electronPath, args: packagedExecutable ? [] : [sourceEntry],
      cwd: appDir, timeout: launchTimeout, env: launchEnvironment,
    })
    if (packagedExecutable) {
      const proof = await app.evaluate(({ app }) => ({
        packaged: app.isPackaged, executable: process.execPath, userData: app.getPath('userData'), home: process.env.DSH_HOME,
      }))
      assert.equal(proof.packaged, true)
      assert.equal(await realpath(proof.executable), await realpath(packagedExecutable))
      assert.equal(await realpath(proof.userData), await realpath(userData))
      assert.equal(await realpath(proof.home), await realpath(home))
      console.log('PASS isolated packaged desktop executable, profile and workspace storage')
    }
    if (roundTrip || verifyConversationGrowthRecovery) {
      const proof = await app.evaluate(({ app }) => ({
        version: app.getVersion(), packaged: app.isPackaged, appPath: app.getAppPath(), executablePath: process.execPath,
        userData: app.getPath('userData'), home: process.env.DSH_HOME,
      }))
      assert.equal(proof.packaged, false)
      assert.equal(resolve(proof.home).toLowerCase(), resolve(home).toLowerCase())
      assert.equal(resolve(proof.userData).toLowerCase(), resolve(userData).toLowerCase())
      const appLocation = relative(appDir, proof.appPath)
      assert.ok(appLocation === '' || appLocation === 'src', 'the active Electron entry must resolve to the current source tree')
      if (roundTrip) {
        roundTrip.launches.push({
          stage: 'current-source', ...proof, sourceEntry,
          sourceEntrySha256: createHash('sha256').update(await readFile(sourceEntry)).digest('hex'),
        })
      }
      if (verifyConversationGrowthRecovery) {
        assert.equal((await realpath(proof.executablePath)).toLowerCase(), (await realpath(electronPath)).toLowerCase())
        // Playwright starts Electron through a command shell on Windows. Its child handle belongs to that launcher.
        recoveryMainPid = await app.evaluate(() => process.pid)
        const launcherPid = app.process().pid
        assert.ok((await ownedProcessIds(launcherPid)).includes(recoveryMainPid),
          `Electron main process ${recoveryMainPid} must belong to the isolated Playwright launcher ${launcherPid}`)
      }
    }
    if (verifyConversationMemoryReview) {
      await setMemoryReviewDeviceState(reviewDevice?.idleState ?? 'active', reviewDevice?.onBattery ?? false)
    }
    await useChineseFixtureLocale(app)
    page = await app.firstWindow({ timeout: launchTimeout })
    if (useGrowthModelFixture) page.on('pageerror', error => growthPageErrors.push(error.message))
    await page.waitForURL(/^dsh-runtime:\/\/app\//u, { timeout: launchTimeout })
    await page.locator('[data-dsh-frame]').waitFor({ timeout: launchTimeout })
    await dismissRuntimeOnboarding(page)
    return recoveryMainPid
  }
  if (roundTrip) await seedPreviousDesktop(roundTrip)
  const sourceMainPid = await launch()
  if (verifyConversationGrowthRecovery) await verifyInterruptedConversationGrowth(launch, sourceMainPid)
  else if (verifyConversationMemoryReview) await verifyIdleConversationMemoryReview(launch, roundTrip)
  else if (verifyConversationGrowth) await verifyConversationGrowthConsent(launch)
  else await verifySearchAndMemory(launch)
} catch (error) {
  await page?.screenshot({ path: join(temporary, 'failure.png'), timeout: 5_000 }).catch(() => {})
  await settings?.screenshot({ path: join(temporary, 'dock-failure.png'), timeout: 5_000 }).catch(() => {})
  if (modelErrors.length) console.error('Synthetic model errors', modelErrors)
  if (memoryReviewStage) console.error('Idle memory review stage:', memoryReviewStage)
  throw error
} finally {
  if (verifyConversationGrowth) releaseHeldTurn.resolve()
  console.log('Local Search E2E evidence', temporary)
  try {
    if (app) await closeIsolatedElectron(app, { child: app.process() })
  } finally {
    model.closeAllConnections()
    await new Promise(resolve => model.close(resolve))
  }
}

/** Exercise the two existing synthetic workspaces without another server or model turn. */
async function verifyWorkspaceNavigation(relaunch) {
  const [first, second] = workspaces
  const calls = modelTurns
  const shortcut = process.platform === 'darwin' ? 'Meta+k' : 'Control+k'
  const chat = id => page.locator(`[data-conversation-content][data-conversation-session="${id}"]`)
  const editor = id => chat(id).locator('[data-composer-card]').getByRole('textbox')
  const draftA = 'Unsent lemon note 728'
  const draftB = 'Unsent coral note 934'
  const checkDraft = async (id, text) => {
    await editor(id).waitFor({ timeout })
    await page.waitForFunction(({ id, text }) => {
      const node = document.querySelector(`[data-conversation-content][data-conversation-session="${id}"] [data-composer-card] :is([contenteditable="true"],textarea)`)
      return node && (node.value ?? node.textContent).trim() === text
    }, { id, text }, { timeout })
  }
  const open = async () => {
    await page.keyboard.press(shortcut)
    const dialog = page.locator('[data-dsh-quick-search-dialog]')
    await dialog.waitFor({ timeout })
    assert.equal(await page.locator('[data-dsh-quick-search-dialog]').count(), 1)
    return dialog
  }
  const draftList = async () => {
    const dialog = await open()
    await dialog.getByRole('button', { name: '草稿箱', exact: true }).click({ timeout })
    const drafts = dialog.locator('[data-dsh-quick-result="draft"]')
    await drafts.nth(1).waitFor({ timeout })
    assert.equal(await drafts.count(), 2)
    assert.doesNotMatch(await dialog.innerText(), /Unsent lemon|Unsent coral/u)
    return { dialog, drafts }
  }
  const sessionIds = async () => (await rpc(page, 'session.list', {})).items.map(row => row.id ?? row.sessionId).sort()
  const before = await sessionIds()
  const title = '珊瑚资料校对'
  await rpc(page, 'session/rename', { sessionId: first.sessionId, title: '文档索引核对' })
  await rpc(page, 'session/rename', { sessionId: second.sessionId, title })
  await editor(first.sessionId).fill(draftA)
  const tab = name => page.locator('[data-conversation-tabs]').getByRole('tab', { name, exact: true })
  await tab('轨迹').click({ timeout })
  await page.locator('[data-conversation-tabs] [role="tab"][aria-selected="true"]').filter({ hasText: '轨迹' }).waitFor({ timeout })
  let dialog = await open()
  await dialog.getByRole('searchbox').fill(second.path.replaceAll('\\', '/'))
  const match = dialog.locator('[data-dsh-quick-result="project"]')
  await match.waitFor({ timeout })
  assert.ok((await match.innerText()).includes(second.name))
  await dialog.getByRole('searchbox').press('ArrowDown')
  assert.equal(await match.evaluate(node => node === document.activeElement), true)
  await page.keyboard.press('Enter')
  await editor(second.sessionId).waitFor({ timeout })
  await editor(second.sessionId).fill(draftB)
  dialog = await open()
  const previous = dialog.locator('[data-dsh-quick-result="restore"]')
  await dialog.screenshot({ path: join(temporary, 'previous-work.png') })
  await previous.filter({ hasText: first.name }).click({ timeout })
  await page.locator('[data-conversation-tabs] [role="tab"][aria-selected="true"]').filter({ hasText: '轨迹' }).waitFor({ timeout })
  await tab('对话').click({ timeout })
  await checkDraft(first.sessionId, draftA)
  dialog = await open()
  // A slower full-text hit must enrich the live title row without taking away its keyboard focus.
  const prefix = title.slice(0, 4)
  await page.evaluate(({ prefix, title, sessionId }) => {
    const original = window.fetch
    const held = Promise.withResolvers()
    const search = window.titleLookup = { calls: 0, release: held.resolve, restore: () => { window.fetch = original } }
    window.fetch = (input, init) => {
      if (!String(input).endsWith('/api/dsh-local-search/sessions') || JSON.parse(init.body).query !== prefix) {
        return original.call(window, input, init)
      }
      search.calls++
      return held.promise.then(() => Response.json({ ok: true, indexing: false, hits: [
        { sessionId, title, turn: 1, seq: 1, excerpt: 'Delayed title match', reasons: [] },
      ] }))
    }
  }, { prefix, title, sessionId: second.sessionId })
  try {
    const box = dialog.getByRole('searchbox')
    await box.fill(prefix)
    await page.waitForFunction(() => window.titleLookup.calls === 1, undefined, { timeout })
    await box.press('ArrowDown')
    await page.evaluate(() => window.titleLookup.release())
    await dialog.getByText('Delayed title match', { exact: true }).waitFor({ timeout })
    const focused = dialog.locator('[data-dsh-quick-result]').filter({ hasText: title })
    assert.equal(await focused.count(), 1)
    assert.ok(await focused.evaluate(node => node === document.activeElement))
    await box.fill(prefix + ' ')
    await delay(250)
    assert.equal(await page.evaluate(() => window.titleLookup.calls), 1)
  } finally {
    await page.evaluate(() => { window.titleLookup.restore(); delete window.titleLookup })
  }
  await dialog.getByRole('searchbox').fill(title)
  await dialog.locator('[data-dsh-quick-result]').filter({ hasText: title }).first().waitFor({ timeout })
  await dialog.getByRole('searchbox').press('Enter')
  await checkDraft(second.sessionId, draftB)
  dialog = await open()
  await dialog.locator('[data-dsh-quick-result="restore"]').filter({ hasText: first.name }).click({ timeout })
  await checkDraft(first.sessionId, draftA)
  assert.deepEqual(await sessionIds(), before)
  console.log('PASS Ctrl+K project path and previous work reuse the original sessions and unsent input')

  const shown = await draftList()
  const terms = []
  const record = request => {
    if (/\/api\/dsh-local-search\/(sessions|knowledge)$/u.test(request.url())) terms.push(request.postDataJSON().query)
  }
  page.on('request', record)
  try {
    const search = shown.dialog.getByRole('searchbox')
    await search.fill('private draft filter')
    await shown.dialog.getByRole('status').waitFor({ timeout })
    await delay(250)
    assert.deepEqual(terms, [], 'draft filters must stay out of the full-text and knowledge queries')
    await search.fill('')
    const select = shown.dialog.getByRole('combobox')
    await select.selectOption(second.workspaceId, { timeout })
    assert.equal(await shown.drafts.count(), 1)
    assert.ok((await shown.drafts.innerText()).includes(second.name))
    await select.selectOption('', { timeout })
    await shown.drafts.nth(1).waitFor({ timeout })
    await shown.dialog.screenshot({ path: join(temporary, 'drafts.png') })
    await shown.drafts.filter({ hasText: second.name }).click({ timeout })
    await checkDraft(second.sessionId, draftB)
  } finally { page.off('request', record) }

  dialog = await open()
  await dialog.getByRole('searchbox').fill('模型设置')
  await dialog.locator('[data-dsh-quick-result="feature"]').filter({ hasText: '模型与能力' }).waitFor({ timeout })
  await dialog.getByRole('searchbox').fill('插件设置')
  const feature = dialog.locator('[data-dsh-quick-result="feature"]').filter({ hasText: '插件设置' })
  await feature.waitFor({ timeout })
  await dialog.screenshot({ path: join(temporary, 'quick-access.png') })
  await feature.click({ timeout })
  await dialog.waitFor({ state: 'hidden', timeout })
  const dock = app.windows().find(window => window.url().includes('/extensions.html'))
  assert.ok(dock, 'the original Dock handles the function result')
  await dock.locator('#plugin-settings-tab[aria-selected="true"]').waitFor({ timeout })
  await closeIsolatedElectron(app, { child: app.process() })
  settings = undefined
  await relaunch()
  await checkDraft(second.sessionId, draftB)
  const after = await draftList()
  await after.drafts.filter({ hasText: first.name }).click({ timeout })
  await checkDraft(first.sessionId, draftA)
  assert.deepEqual(await sessionIds(), before)
  console.log('PASS scoped draft drawer survives a real restart and the selected function opens the existing Dock page')

  const events = async sessionId => {
    const { cursor } = await rpc(page, 'session/state', { sessionId })
    const result = await rpc(page, 'session/events', { address: { kind: 'session', sessionId }, throughSeq: cursor, maxMessages: 80 })
    return result.records.map(row => row.event)
  }
  const source = await events(first.sessionId)
  const initial = source.find(event => event.type === 'user/message' && event.data.source.kind === 'user')
  assert.ok(initial && source.some(event => event.type === 'turn/end' && event.seq > initial.seq))
  const branch = chat(first.sessionId).locator('[data-dsh-message-branch]').first()
  await branch.waitFor({ timeout })
  assert.ok(await chat(first.sessionId).getByRole('button', { name: '在新对话中分支' }).count() > 0,
    'the SDK reply actions must remain mounted')
  const forks = []
  const watch = request => {
    if (new URL(request.url()).pathname === '/api/session/fork') forks.push(request.postDataJSON().payload.args.request)
  }
  page.on('request', watch)
  try {
    await branch.focus()
    await branch.press('Enter')
    const child = page.locator(`[data-conversation-content]:not([data-conversation-session="${first.sessionId}"])`)
      .filter({ hasText: first.name + '路标' })
    await child.waitFor({ timeout })
    await page.screenshot({ path: join(temporary, 'branch.png') })
    const id = await child.getAttribute('data-conversation-session')
    assert.ok(id && !before.includes(id), 'the child is a new session')
    assert.equal(forks.length, 1)
    assert.equal(forks[0].sessionId, first.sessionId)
    assert.equal(forks[0].atSeq, initial.seq)
    const inherited = await events(id)
    assert.ok(inherited.some(event => event.type === 'user/message' && event.data.id === initial.data.id))
    assert.ok(!inherited.some(event => event.type === 'assistant/message' || event.type === 'tool/call'))
    assert.equal(await child.getByText(first.answer, { exact: true }).count(), 0)
    assert.deepEqual((await sessionIds()).filter(value => !before.includes(value)), [id])
    const branchIds = await waitForAsyncPageFunction(page, async ({ query, parent, child, workspaceId }) => {
      const response = await fetch('/api/dsh-local-search/sessions', { method: 'POST',
        headers: { 'content-type': 'application/json', 'x-dsh-local-search': '1' },
        body: JSON.stringify({ query, workspaceId, limit: 10 }) })
      if (!response.ok) throw new Error('Branch history search failed')
      const hits = (await response.json()).hits.map(item => item.sessionId)
      if (hits.includes(parent) && hits.includes(child)) return hits.sort()
    }, { query, parent: first.sessionId, child: id, workspaceId: first.workspaceId }, { timeout, polling: 400 })
    assert.deepEqual(branchIds, [first.sessionId, id].sort(), 'the inherited message is indexed once for each distinct conversation')
    await page.locator(`[data-row-key="session:${first.sessionId}"]`).click({ timeout })
    await checkDraft(first.sessionId, draftA)
    await chat(first.sessionId).getByText(knowledgeAnswer, { exact: true }).waitFor({ timeout })
    assert.deepEqual((await events(first.sessionId)).filter(event => event.type === 'user/message' || event.type === 'assistant/message'),
      source.filter(event => event.type === 'user/message' || event.type === 'assistant/message'))
    assert.equal(modelTurns, calls, 'navigation and branching must not send a model turn')
    // Exercise the editor's own deletion path. Changing a contenteditable's DOM
    // alone can leave its selection and the SDK's saved draft untouched.
    const input = editor(first.sessionId)
    await input.click({ timeout })
    await input.press(process.platform === 'darwin' ? 'Meta+a' : 'Control+a')
    await input.press('Backspace')
    await checkDraft(first.sessionId, '')
    console.log('PASS historical prompt creates one exact branch, keeps the original and makes zero extra model calls')
  } finally { page.off('request', watch) }

  // The hero offers a single-click return even when there is no draft in its own project.
  const blank = await createSessionInWorkspace(page, first.workspaceId)
  await checkDraft(blank, '')
  await page.waitForFunction(id => {
    const draft = JSON.parse(localStorage.getItem('dsh.conversation.' + id) ?? 'null')?.draft
    return draft === '' || draft?.text === ''
  }, first.sessionId, { timeout })
  const restore = page.locator('[data-dsh-restore-work]')
  await restore.waitFor({ timeout })
  assert.ok((await restore.getAttribute('aria-label')).includes(first.name))
  assert.equal(await page.locator('[data-dsh-resume-draft]').count(), 0, 'no phantom draft hides the return action')
  const withBlank = await sessionIds()
  await page.screenshot({ path: join(temporary, 'resume.png') })
  await restore.click({ timeout })
  await checkDraft(first.sessionId, '')
  await chat(first.sessionId).getByText(knowledgeAnswer, { exact: true }).waitFor({ timeout })
  assert.deepEqual(await sessionIds(), withBlank)
  assert.equal(modelTurns, calls)
  console.log('PASS title search, previous conversation view and blank-page resume without another blank or model call')
}

async function verifySearchAndMemory(launch) {
  for (const workspace of workspaces) {
    await openFixtureConversation(workspace)
    await send(workspace.sessionId, workspace.prompt, workspace.answer)
  }

  const sessionIds = workspaces.map(workspace => workspace.sessionId)
  const globalHits = await waitForAsyncPageFunction(page, async ({ query, sessionIds }) => {
    const response = await fetch('/api/dsh-local-search/sessions', { method: 'POST',
      headers: { 'content-type': 'application/json', 'x-dsh-local-search': '1' }, body: JSON.stringify({ query, limit: 5 }) })
    if (!response.ok) throw new Error(`Local history search returned HTTP ${response.status}`)
    const result = await response.json()
    if (result.ok !== true || !Array.isArray(result.hits)) throw new Error('Invalid local history search response')
    return sessionIds.every(id => result.hits.some(hit => hit.sessionId === id)) ? result.hits : undefined
  }, { query, sessionIds }, { timeout, polling: 250 })
  for (const workspace of workspaces) {
    const hit = globalHits.find(hit => hit.sessionId === workspace.sessionId && hit.excerpt?.includes(workspace.name + '路标'))
    assert.ok(hit, `global search returns the exact ${workspace.name} message`)
    assert.match(hit.excerpt, /竹笛验证 AcpAgentManager/u)
    assert.equal(hit.workspaceId, workspace.workspaceId)
    assert.ok(Number.isSafeInteger(hit.seq) && hit.seq >= 0, 'the hit can address a durable message event')
    assert.ok(Array.isArray(hit.reasons) && hit.reasons.length > 0, 'each result explains its match')

    const scoped = await post('sessions', { query, workspaceId: workspace.workspaceId, limit: 5 })
    assert.equal(scoped.status, 200, JSON.stringify(scoped.data))
    assert.equal(scoped.data.ok, true)
    assert.ok(scoped.data.hits.some(result => result.sessionId === workspace.sessionId && result.seq === hit.seq))
    assert.ok(scoped.data.hits.every(result => result.workspaceId === workspace.workspaceId), 'workspace filtering excludes the other matching session')
  }
  assert.equal((await post('sessions', { query, limit: 5 }, false)).status, 403, 'a browser request without the explicit local-search header is rejected')

  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+k' : 'Control+k')
  const quickSearch = page.getByRole('dialog', { name: '搜索历史对话' })
  const searchBox = quickSearch.getByRole('searchbox')
  const results = quickSearch.getByRole('list')
  // The first search can finish before the background history index is ready.
  await page.evaluate(() => {
    const original = window.fetch
    window.fetch = (input, init) => {
      if (String(input).endsWith('/api/dsh-local-search/sessions') && JSON.parse(init.body).query === 'cafe') {
        window.fetch = original
        return Promise.resolve(Response.json({ ok: true, hits: [], indexing: true }))
      }
      return original.call(window, input, init)
    }
  })
  await searchBox.fill('cafe')
  await quickSearch.getByText('正在更新索引', { exact: true }).waitFor({ timeout })
  await results.getByText(accentedPassage, { exact: false }).first().waitFor({ timeout })
  await searchBox.fill(query)
  await results.getByText(workspaces[0].name + '路标', { exact: false }).first().waitFor({ timeout })
  // Hold only the replacement query so clearing the input always cancels an in-flight request.
  await page.evaluate(() => {
    const original = window.fetch
    window.fetch = (input, init) => {
      if (String(input).endsWith('/api/dsh-local-search/sessions') && JSON.parse(init.body).query === 'pending search fixture') {
        window.fetch = original
        window.quickSearchFixtureSignal = init.signal
        return new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true }))
      }
      return original.call(window, input, init)
    }
  })
  await searchBox.fill('pending search fixture')
  await page.waitForFunction(() => Boolean(window.quickSearchFixtureSignal), undefined, { timeout })
  await quickSearch.getByRole('status').waitFor({ timeout })
  await results.waitFor({ state: 'hidden', timeout })
  await searchBox.fill('')
  await page.waitForFunction(() => window.quickSearchFixtureSignal.aborted, undefined, { timeout })
  await quickSearch.getByRole('status').waitFor({ state: 'hidden', timeout })
  await quickSearch.getByRole('button', { name: '关闭' }).click({ timeout })

  const primary = workspaces[0]
  const added = await post('sources', { operation: 'add', workspaceId: primary.workspaceId, path: knowledgeFile })
  assert.equal(added.status, 200, JSON.stringify(added.data))
  assert.equal(added.data.ok, true)
  assert.ok(added.data.chunks >= 1, 'a project Markdown source produces a searchable chunk')
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+k' : 'Control+k')
  await searchBox.fill(knowledgeQuery)
  const knowledgeResults = quickSearch.getByRole('list', { name: '工作区知识库' })
  await quickSearch.getByText('选择工作区可同时搜索知识库', { exact: true }).waitFor({ timeout })
  assert.equal(await knowledgeResults.count(), 0)
  const workspaceSelector = quickSearch.getByRole('combobox')
  await workspaceSelector.selectOption(primary.workspaceId, { timeout })
  const citation = knowledgeResults.getByRole('listitem').filter({ hasText: knowledgePassage }).first()
  await citation.waitFor({ timeout })
  assert.ok((await citation.textContent()).includes(knowledgeFile))
  // Leave the user's system clipboard untouched. Exercise the click and verify
  // the exact source and excerpt passed to the browser clipboard API.
  await page.evaluate(() => {
    Object.defineProperty(navigator.clipboard, 'writeText', {
      configurable: true, value: async text => { window.fixtureKnowledgeCitation = text },
    })
  })
  try {
    await citation.getByRole('button', { name: '复制摘录和来源' }).click({ timeout })
    await citation.getByText('已复制', { exact: true }).waitFor({ timeout })
    const copied = await page.evaluate(() => window.fixtureKnowledgeCitation)
    assert.ok(copied.includes(knowledgePassage) && copied.includes(knowledgeFile) && copied.includes('CheckoutCatalogBridge'))
  } finally {
    await page.evaluate(() => {
      delete navigator.clipboard.writeText
      delete window.fixtureKnowledgeCitation
    })
  }
  await workspaceSelector.selectOption(workspaces[1].workspaceId, { timeout })
  await quickSearch.getByText('此工作区没有匹配的知识库片段。', { exact: true }).waitFor({ timeout })
  assert.equal(await knowledgeResults.count(), 0, 'changing workspace removes excerpts from the previous scope')
  await searchBox.fill('')
  await workspaceSelector.selectOption('', { timeout })
  await page.keyboard.press('Escape')
  await quickSearch.waitFor({ state: 'hidden', timeout })
  await page.locator(`[data-row-key="session:${primary.sessionId}"]`).click({ timeout })
  await send(primary.sessionId, knowledgePrompt, knowledgeAnswer)
  assert.equal(knowledgeFound, true)
  await verifyPassiveMemory(primary.sessionId, launch)
  assert.deepEqual(modelErrors, [])

  settings = (await openDockSetting(app, page, 'memory')).settings
  const panel = settings.locator('[data-memory-local-search="true"]')
  await panel.getByText('记忆与知识库', { exact: true }).click({ timeout })
  await panel.getByText('BM25', { exact: true }).waitFor({ timeout })
  await panel.getByText(/^会话消息 [1-9]\d*$/u).waitFor({ timeout })
  await panel.getByText(/^文档片段 [1-9]\d*$/u).waitFor({ timeout })
  const history = panel.getByRole('list', { name: '搜索历史会话' })
  const submit = panel.getByRole('button', { name: '搜索会话', exact: true })
  await panel.getByRole('searchbox', { name: '搜索历史会话' }).fill(query)
  await submit.click({ timeout })
  for (const workspace of workspaces) await history.getByText(workspace.name + '路标', { exact: false }).waitFor({ timeout })
  const after = panel.getByLabel('起始日期', { exact: true })
  await after.fill('2099-01-01')
  await submit.click({ timeout })
  await history.waitFor({ state: 'hidden', timeout })
  // A background refresh can still be finishing after the query has returned no results.
  await panel.getByRole('button', { name: '重建索引', exact: true }).and(settings.locator(':enabled')).waitFor({ timeout })
  await submit.click({ timeout })
  await panel.getByText('没有匹配的历史消息。', { exact: true }).waitFor({ timeout })
  await after.fill('')
  await submit.click({ timeout })
  await history.getByText(primary.name + '路标', { exact: false }).waitFor({ timeout })

  console.log('PASS local search, workspace scope, request authorization, Markdown retrieval, Dock search filters and confirmed local turn memory')
  // The original single-hit assertions above must run before the same message also belongs to a branch.
  await page.bringToFront()
  await verifyWorkspaceNavigation(launch)
  assert.deepEqual(modelErrors, [])
}
