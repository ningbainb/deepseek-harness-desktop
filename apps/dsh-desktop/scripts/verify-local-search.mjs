import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { glob, mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import electronPath from 'electron'
import { _electron as electron } from 'playwright'
import { writeFixtureCompletion } from './chat-completion-fixture.mjs'
import { createFixtureWorkspace, createSessionInWorkspace } from './agent-workspace-navigation-fixture.mjs'
import { waitForAsyncPageFunction } from './async-page-predicate.mjs'
import { dismissRuntimeOnboarding } from './dismiss-onboarding-fixture.mjs'
import { openDockSetting, useChineseFixtureLocale } from './dock-settings-fixture.mjs'
import { closeIsolatedElectron } from './electron-cleanup-fixture.mjs'
import { navigateNativeBrowserSession } from './native-browser-session-fixture.mjs'
import { disableNativePromptPrediction } from './native-prompt-prediction-fixture.mjs'
import { rpc } from './runtime-rpc-fixture.mjs'
import { readSessionLogText, waitForSessionLog } from './session-log-fixture.mjs'
import { seedPrimaryRuntimePermissionForTest } from './primary-runtime-permission-fixture.mjs'
import { STAR_PROMPT_VERSION } from '../src/star-prompt.mjs'

const appDir = fileURLToPath(new URL('..', import.meta.url))
const temporary = await mkdtemp(join(tmpdir(), 'dsh-local-search-e2e-'))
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
const verifyRetainedTurn = process.argv.includes('--verify-turn-retention')
const verifyConversationGrowth = process.argv.includes('--verify-conversation-growth')
const growthPath = '/api/dsh-memory/growth-observations'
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
const growthRequests = []
const growthTitleRequests = new Set()
const growthPageErrors = []
const heldTurnStarted = Promise.withResolvers()
const releaseHeldTurn = Promise.withResolvers()
const timeout = 60_000
const launchTimeout = 600_000
const modelErrors = []
let knowledgeFound = false
let app, page, settings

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
    const userText = body.messages.filter(message => message.role === 'user').map(message => JSON.stringify(message.content)).join('\n')
    const completion = { id: 'local-search-fixture-response', model: 'local-search-fixture' }
    const latestUser = body.messages.findLast(message => message.role === 'user')
    if (body.tools?.length && JSON.stringify(latestUser?.content ?? '').includes(observedPreference)) {
      return writeFixtureCompletion(response, completion, { role: 'assistant', content: preferenceReply }, 'stop')
    }
    if (body.tools?.length && JSON.stringify(latestUser?.content ?? '').includes(dismissedPreference)) {
      return writeFixtureCompletion(response, completion, { role: 'assistant', content: dismissedReply }, 'stop')
    }
    if (body.tools?.length && JSON.stringify(latestUser?.content ?? '').includes(quotedPreference)) {
      return writeFixtureCompletion(response, completion, { role: 'assistant', content: quotedReply }, 'stop')
    }
    const latestText = typeof latestUser?.content === 'string' ? latestUser.content
      : latestUser?.content?.filter(part => part.type === 'text').map(part => part.text).join('\n')
    if (verifyConversationGrowth) {
      const contentText = ({ content }) => Array.isArray(content)
        ? content.filter(part => part.type === 'text').map(part => part.text) : [content]
      const userInputs = body.messages.filter(message => message.role === 'user').flatMap(contentText)
      const instructions = body.messages.filter(message => message.role === 'system' || message.role === 'developer').flatMap(contentText)
      const titlePrefix = 'Generate the session title from this JSON array of human messages:\n'
      const titleInput = userInputs.find(value => typeof value === 'string' && value.startsWith(titlePrefix))
      const titleInstruction = instructions.some(value => value?.startsWith(
        'Create a concise title for an AI coding-assistant session from the supplied human messages.'))
      if (!body.tools?.length && userInputs.length === 1 && titleInput && titleInstruction) {
        const sourceMessages = JSON.parse(titleInput.slice(titlePrefix.length))
        assert.ok(Array.isArray(sourceMessages) && sourceMessages.length > 0 && sourceMessages.every(({ seq, text }) =>
          Number.isSafeInteger(seq) && seq >= 0 && growthRequests.some(name => growthTurns[name].prompt === text)),
        'the title request may cite only earlier explicit fixture messages')
        assert.equal(growthTitleRequests.has(titleInput), false, 'the provider must title each exact input once')
        growthTitleRequests.add(titleInput)
        return writeFixtureCompletion(response, { ...completion, id: randomUUID() },
          { role: 'assistant', content: 'Conversation growth verification' }, 'stop')
      }
      const [name, turn] = Object.entries(growthTurns)[growthRequests.length] ?? []
      // The SDK appends runtime reminders with a user role after the direct input.
      const expectedPrompt = turn && userInputs.includes(turn.prompt)
      const tools = body.tools?.length ?? 0
      const prediction = instructions.some(value => value?.includes('Suggest the single most useful next message'))
      assert.ok(expectedPrompt && tools > 0,
        `expected only the next explicit fixture turn (${name ?? 'none'}), tools=${tools}, title=${titleInstruction}, prediction=${prediction}`)
      growthRequests.push(name)
      if (name === 'held') {
        heldTurnStarted.resolve()
        await releaseHeldTurn.promise
      }
      return writeFixtureCompletion(response, { ...completion, id: randomUUID() }, { role: 'assistant', content: turn.reply }, 'stop')
    }
    const literal = body.tools?.length && literalSamples.find(sample => latestText?.includes(sample.marker))
    if (literal) {
      assert.equal(latestText, literal.prompt, 'the native Host preserves the underlying formatting example')
      return writeFixtureCompletion(response, completion, { role: 'assistant', content: literal.reply }, 'stop')
    }
    if (body.tools?.length && userText.includes(knowledgePrompt)) {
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
      const workspace = body.tools?.length && workspaces.find(item => userText.includes(item.prompt))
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
    const source = await page.evaluate(async item => {
      const params = new URLSearchParams({ id: item.id, updatedAt: String(item.updatedAt) })
      const response = await fetch('/api/dsh-memory/source?' + params)
      if (!response.ok) throw new Error('Memory source is unavailable')
      return (await response.json()).source
    }, saved.confirmation.item)
    assert.equal(source?.sessionId, sessionId)
    assert.ok(Number.isSafeInteger(source.seq) && source.seq >= 0)
    settings = (await openDockSetting(app, page, 'memory')).settings
    await settings.getByRole('list', { name: '已保存的记忆', exact: true }).getByRole('button').filter({ hasText: observedPreference }).click({ timeout })
    await settings.getByText(/来源轮次.*事件序号/u).waitFor({ timeout })
    console.log('PASS Desktop saved memory displays its verified originating turn')
    assert.deepEqual(await waitForReviewMode('active'), { mode: 'active', revision: 1, confirmed: 1, dismissed: 1 })
    await settings.getByText('已确认 1 · 已忽略 1', { exact: true }).waitFor({ timeout })
    const growth = settings.locator('[data-dsh-local-growth]')
    await growth.locator('summary').press('Enter')
    const growthMemory = growth.getByRole('region', { name: '记忆复盘', exact: true })
    await growthMemory.getByRole('status').filter({ hasText: /^已启用$/u }).waitFor({ timeout })
    assert.deepEqual(await growthMemory.locator('dd').allTextContents(), ['1', '1'])
    const growthTasks = growth.getByRole('region', { name: '任务复盘', exact: true })
    await growthTasks.getByRole('status').filter({ hasText: /^已关闭$/u }).waitFor({ timeout })
    const reviewMode = settings.getByRole('combobox', { name: '本机记忆复盘', exact: true })
    await reviewMode.selectOption('paused', { timeout })
    assert.deepEqual(await waitForReviewMode('paused'), { mode: 'paused', revision: 2, confirmed: 1, dismissed: 1 })
    await reviewMode.selectOption('off', { timeout })
    assert.deepEqual(await waitForReviewMode('off'), { mode: 'off', revision: 3, confirmed: 0, dismissed: 0 })
    await settings.getByRole('list', { name: '已保存的记忆', exact: true }).getByText(observedPreference).waitFor({ timeout })
    await growth.getByRole('button', { name: '刷新成长概览' }).click({ timeout })
    await growthMemory.getByRole('status').filter({ hasText: /^已关闭$/u }).waitFor({ timeout })
    assert.equal(await growthMemory.locator('dl').count(), 0)
    console.log('PASS Desktop local review consent, counts, pause, revocation and shared overview')
  }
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
  const { records } = await rpc(page, 'session/page', {
    address: { kind: 'session', sessionId }, throughSeq: settled.state.cursor, maxMessages: 40,
  })
  const events = records.map(({ event }) => event).filter(event => event.seq > cursor)
  const input = events.find(event => event.type === 'user/message' && event.data.source.kind === 'user'
    && event.data.content.some(part => part.type === 'text' && part.text === turn.prompt))
  const end = events.find(event => event.type === 'turn/end' && event.data.reason.kind === 'completed')
  assert.ok(input && end && input.seq < end.seq, 'the native SDK history must contain this exact completed turn')
  return { input, end }
}

async function readGrowthRows() {
  const paths = []
  for await (const path of glob('memory/*/memories.v1.sqlite', { cwd: home })) paths.push(path)
  assert.equal(paths.length, 1, 'one owner has an isolated memory database')
  const db = new DatabaseSync(join(home, paths[0]), { readOnly: true })
  try {
    assert.equal(db.prepare('PRAGMA user_version').get().user_version, 1)
    return db.prepare('SELECT * FROM memory_growth_observation_v1 ORDER BY event_seq').all().map(row => ({ ...row }))
  } finally {
    db.close()
  }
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

  const { dock } = await openDockSetting(app, page, 'personal-prompt')
  const personal = page.locator('[data-dsh-native-settings="personal"]')
  await dock.locator('#dock-search').fill('记忆')
  await Promise.all([
    personal.waitFor({ timeout }),
    dock.locator('#dock-search-results').getByRole('button', { name: '记忆', exact: true }).click({ timeout }),
  ])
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

try {
  await Promise.all([home, userData, ...workspaces.map(workspace => workspace.path)].map(path => mkdir(path)))
  await writeFile(join(workspaces[0].path, knowledgeFile), `# 雨燕索引\n\n## CheckoutCatalogBridge\n\n${knowledgePassage}。\n`)
  await new Promise((resolve, reject) => {
    model.once('error', reject)
    model.listen(0, '127.0.0.1', resolve)
  })
  await seedPrimaryRuntimePermissionForTest({ userData })
  await writeFile(join(userData, 'star-prompt-state.json'), JSON.stringify({ schemaVersion: 1, shownVersions: [STAR_PROMPT_VERSION] }))
  await writeFile(join(home, 'cordis.patch.yml'),
    '- id: ui-settings-account\n  config:\n    step: done\n    completion: skipped\n- id: memory\n  config:\n    suggestAfterTurns: true\n')
  await writeFile(join(home, 'settings.yaml'), JSON.stringify({ 'llm-pi-ai': { providers: {
    'local-search-fixture': { api: 'openai-completions', apiKeyEnv: 'DSH_LOCAL_SEARCH_FIXTURE_KEY',
      baseURL: `http://127.0.0.1:${model.address().port}/v1`, models: [{ id: 'local-search-fixture', name: 'Local Search Fixture' }] },
  } } }))
  const env = { ...process.env }
  for (const key of Object.keys(env)) {
    if (/^(?:DSH_|DEEPSEEK|OPENAI|ANTHROPIC|BAI_|ELECTRON_|NODE_OPTIONS$|NODE_PATH$)|(?:KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL|AUTH)(?:_|$)/iu.test(key)) delete env[key]
  }
  const launch = async () => {
    app = await electron.launch({
      executablePath: electronPath, args: [join(appDir, 'src/main.mjs')], cwd: appDir, timeout: launchTimeout,
      env: { ...env, DSH_HOME: home, DSH_DESKTOP_USER_DATA: userData, DSH_AGENTS_HOME: join(temporary, 'agents-home'),
        DSH_DESKTOP_DISABLE_UPDATES: '1', DSH_DESKTOP_DISABLE_PROTOCOL_REGISTRATION: '1', DSH_TELEMETRY_DISABLED: '1',
        DSH_LOCAL_SEARCH_FIXTURE_KEY: 'synthetic-local-search-key' },
    })
    await useChineseFixtureLocale(app)
    page = await app.firstWindow({ timeout: launchTimeout })
    if (verifyConversationGrowth) page.on('pageerror', error => growthPageErrors.push(error.message))
    await page.waitForURL(/^dsh-runtime:\/\/app\//u, { timeout: launchTimeout })
    await page.locator('[data-dsh-frame]').waitFor({ timeout: launchTimeout })
    await dismissRuntimeOnboarding(page)
  }
  await launch()
  if (verifyConversationGrowth) await verifyConversationGrowthConsent(launch)
  else await verifySearchAndMemory(launch)
} catch (error) {
  await page?.screenshot({ path: join(temporary, 'failure.png'), timeout: 5_000 }).catch(() => {})
  await settings?.screenshot({ path: join(temporary, 'dock-failure.png'), timeout: 5_000 }).catch(() => {})
  if (modelErrors.length) console.error('Synthetic model errors', modelErrors)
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
}
