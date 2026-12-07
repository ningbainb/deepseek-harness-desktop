import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import electronPath from 'electron'
import { _electron as electron } from 'playwright'
import { writeFixtureCompletion } from './chat-completion-fixture.mjs'
import { createFixtureWorkspace, createSessionInWorkspace } from './agent-workspace-navigation-fixture.mjs'
import { waitForAsyncPageFunction } from './async-page-predicate.mjs'
import { dismissRuntimeOnboarding } from './dismiss-onboarding-fixture.mjs'
import { openDockSetting, useChineseFixtureLocale } from './dock-settings-fixture.mjs'
import { closeIsolatedElectron } from './electron-cleanup-fixture.mjs'
import { rpc } from './runtime-rpc-fixture.mjs'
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
    await page.waitForURL(/^dsh-runtime:\/\/app\//u, { timeout: launchTimeout })
    await page.locator('[data-dsh-frame]').waitFor({ timeout: launchTimeout })
    await dismissRuntimeOnboarding(page)
  }
  await launch()

  for (const workspace of workspaces) {
    workspace.workspaceId = await createFixtureWorkspace(page, workspace.path)
    workspace.sessionId = await createSessionInWorkspace(page, workspace.workspaceId)
    const composer = page.locator(`[data-conversation-content][data-conversation-session="${workspace.sessionId}"] [data-composer-card]`)
    await composer.locator('button[data-dsh-relay-model-entry]').click({ timeout })
    await page.getByRole('menuitem', { name: /^(模型|Models)(?:\s|$)/u }).click({ timeout })
    await page.locator('[role="menuitemradio"][data-dsh-relay-provider="local-search-fixture"]').first().click({ timeout })
    await composer.getByRole('button', { name: /Local Search Fixture/u }).waitFor({ timeout })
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
} catch (error) {
  await page?.screenshot({ path: join(temporary, 'failure.png'), timeout: 5_000 }).catch(() => {})
  await settings?.screenshot({ path: join(temporary, 'dock-failure.png'), timeout: 5_000 }).catch(() => {})
  if (modelErrors.length) console.error('Synthetic model errors', modelErrors)
  throw error
} finally {
  console.log('Local Search E2E evidence', temporary)
  try {
    if (app) await closeIsolatedElectron(app, { child: app.process() })
  } finally {
    model.closeAllConnections()
    await new Promise(resolve => model.close(resolve))
  }
}
