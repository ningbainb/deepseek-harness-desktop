import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import electronPath from 'electron'
import { _electron as electron } from 'playwright'
import { createFixtureWorkspace } from './agent-workspace-navigation-fixture.mjs'
import { dismissFirstRunModelChooserWhenShown, useChineseFixtureLocale } from './dock-settings-fixture.mjs'
import { closeIsolatedElectron } from './electron-cleanup-fixture.mjs'
import { navigateNativeBrowserSession } from './native-browser-session-fixture.mjs'
import { seedPrimaryRuntimePermissionForTest } from './primary-runtime-permission-fixture.mjs'
import { rpc } from './runtime-rpc-fixture.mjs'
import { STAR_PROMPT_VERSION } from '../src/star-prompt.mjs'

const root = await mkdtemp(join(tmpdir(), 'dsh-private-apps-e2e-'))
const appDir = join(import.meta.dirname, '..')
const home = join(root, 'home'), userData = join(root, 'user-data'), workspace = join(root, 'workspace')
const title = '私人记事验收'
const prompt = '建立这个本地测试用的私人待办小应用'
const tool = 'dsh_private_app'
let checkedOffer = false
let providerFailure
const server = createServer(async (req, res) => {
  try {
    if (req.url !== '/v1/chat/completions' || req.method !== 'POST') { res.writeHead(404).end(); return }
    const parts = []
    for await (const chunk of req) parts.push(chunk)
    const request = JSON.parse(Buffer.concat(parts).toString())
    const messages = request.messages ?? []
    const active = messages.some(message => message.role === 'user' && JSON.stringify(message.content).includes(prompt))
    const prior = messages.some(message => message.role === 'tool' && message.tool_call_id === 'private-app-fixture-call')
    let delta = { role: 'assistant', content: '本地待办已建立。' }
    let reason = 'stop'
    if (active && !prior) {
      assert.ok(request.tools?.some(entry => entry.function?.name === tool), 'Private app must be visible to the local agent')
      checkedOffer = true
      delta = { role: 'assistant', tool_calls: [{ index: 0, id: 'private-app-fixture-call', type: 'function',
        function: { name: tool, arguments: JSON.stringify({ kind: 'checklist', title }) } }] }
      reason = 'tool_calls'
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    for (const [value, finish_reason] of [[delta, null], [{}, reason]]) {
      res.write('data: ' + JSON.stringify({ id: 'fixture-app', object: 'chat.completion.chunk', created: 0,
        model: 'private-app-fixture', choices: [{ index: 0, delta: value, finish_reason }] }) + '\n\n')
    }
    res.end('data: [DONE]\n\n')
  } catch (error) {
    providerFailure = error
    if (!res.headersSent) res.writeHead(500)
    res.end()
  }
})

let app
try {
  await Promise.all([home, userData, workspace].map(path => mkdir(path)))
  await seedPrimaryRuntimePermissionForTest({ userData })
  await writeFile(join(userData, 'star-prompt-state.json'), JSON.stringify({ schemaVersion: 1, shownVersions: [STAR_PROMPT_VERSION] }))
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  await writeFile(join(home, 'settings.yaml'), JSON.stringify({
    'ui-onboarding': { welcomeNoticeVersion: '2026-08-13.1' },
    'llm-pi-ai': { providers: { 'private-app-fixture': {
      baseURL: 'http://127.0.0.1:' + server.address().port + '/v1', api: 'openai-completions',
      apiKeyEnv: 'DSH_PRIVATE_APP_FIXTURE_KEY', models: [{ id: 'private-app-fixture', name: 'Private App Fixture' }],
    } } },
  }))
  app = await electron.launch({
    executablePath: electronPath, args: [join(appDir, 'src/main.mjs')], cwd: appDir, timeout: 180_000,
    env: { ...process.env, NODE_ENV: 'test', DSH_HOME: home, DSH_DESKTOP_USER_DATA: userData, DSH_AGENTS_HOME: join(root, 'agents'),
      DSH_PRIVATE_APP_FIXTURE_KEY: 'offline-local-test', DSH_DESKTOP_DISABLE_UPDATES: '1',
      DSH_DESKTOP_DISABLE_PROTOCOL_REGISTRATION: '1', DSH_TELEMETRY_DISABLED: '1' },
  })
  await useChineseFixtureLocale(app)
  const page = await app.firstWindow()
  await page.waitForURL(/^dsh-runtime:\/\/app\//u, { timeout: 180_000 })
  await dismissFirstRunModelChooserWhenShown(page)
  const nudge = page.locator('#dsh-extension-dock-nudge button')
  if (await nudge.isVisible()) await nudge.click()
  const workspaceId = await createFixtureWorkspace(page, workspace)
  const { sessionId } = await rpc(page, 'session/create', { workspaceId })
  await rpc(page, 'session/selectModel', { sessionId, provider: 'private-app-fixture', model: 'private-app-fixture' })
  await navigateNativeBrowserSession(await app.browserWindow(page), sessionId)
  const conversation = page.locator('[data-conversation-content][data-conversation-session="' + sessionId + '"]')
  const composer = conversation.locator('[data-composer-card]')
  await composer.getByRole('textbox').fill(prompt)
  await composer.locator('button[aria-busy]').click()
  const appCard = conversation.locator('[data-private-app-id]').filter({ hasText: title })
  await appCard.waitFor({ timeout: 60_000 }).catch(error => { throw providerFailure ?? error })
  assert.ok(checkedOffer)
  await appCard.getByRole('textbox', { name: '记录内容' }).fill('验收任务')
  await appCard.getByRole('button', { name: '添加', exact: true }).click()
  await appCard.getByRole('checkbox', { name: '验收任务' }).check()
  await appCard.getByRole('button', { name: '固定到侧栏', exact: true }).click()
  await appCard.getByRole('button', { name: '取消固定', exact: true }).waitFor()
  const side = page.locator('[data-private-app-sidebar]')
  await side.click()
  const dialog = page.getByRole('dialog', { name: '私人小应用' })
  await dialog.getByRole('button', { name: title, exact: true }).click()
  const pinnedCard = dialog.locator('[data-private-app-id]')
  assert.equal(await pinnedCard.getByRole('checkbox', { name: '验收任务' }).isChecked(), true)
  await pinnedCard.getByRole('checkbox', { name: '导出时包含我的数据' }).check()
  const path = join(root, 'project.dshapp')
  const windowId = await (await app.browserWindow(page)).evaluate(window => window.id)
  await app.evaluate(({ BrowserWindow, dialog }, { windowId, path: filePath }) => {
    const window = BrowserWindow.fromId(windowId)
    if (!window) throw new Error('Private app export window was closed')
    globalThis.__dshPrivateAppExportState = undefined
    window.webContents.session.once('will-download', (_event, item) => {
      item.once('done', (_done, state) => { globalThis.__dshPrivateAppExportState = state })
    })
    const original = dialog.showSaveDialog
    dialog.showSaveDialog = async (_window, options) => {
      dialog.showSaveDialog = original
      globalThis.__dshPrivateAppSuggestedPath = options.defaultPath
      return { canceled: false, filePath }
    }
  }, { windowId, path })
  await pinnedCard.getByRole('button', { name: '导出 .dshapp', exact: true }).click()
  const deadline = Date.now() + 30_000
  let exportState
  do {
    exportState = await app.evaluate(() => globalThis.__dshPrivateAppExportState)
    if (exportState !== undefined) break
    await new Promise(resolve => setTimeout(resolve, 75))
  } while (Date.now() < deadline)
  assert.equal(exportState, 'completed', 'native export must finish before its file is imported')
  const exported = JSON.parse(await readFile(path, 'utf8'))
  assert.match(await app.evaluate(() => globalThis.__dshPrivateAppSuggestedPath), /\.dshapp$/u)
  assert.equal(exported.format, 'dshapp')
  assert.ok(JSON.stringify(exported.entries).includes('验收任务'))
  const oldId = await pinnedCard.getAttribute('data-private-app-id')
  await dialog.locator('input[type=file]').setInputFiles(path)
  const importedCard = dialog.locator('[data-private-app-id]:not([data-private-app-id="' + oldId + '"])')
  await importedCard.getByRole('checkbox', { name: '验收任务' }).waitFor()
  assert.equal(await importedCard.getByRole('checkbox', { name: '验收任务' }).isChecked(), true)

  const deckTitle = '间隔复习验收'
  await dialog.locator('input[type=file]').setInputFiles({ name: 'flashcards.dshapp', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({
    format: 'dshapp', version: 1, definition: { kind: 'flashcards', title: deckTitle }, entries: [],
  })) })
  const deck = dialog.locator('[data-private-app-id]').filter({ hasText: deckTitle })
  await deck.getByRole('textbox', { name: '题目' }).fill('闪卡题目')
  await deck.getByRole('textbox', { name: '答案' }).fill('闪卡答案')
  await deck.getByRole('button', { name: '添加', exact: true }).click()
  await deck.getByRole('button', { name: '答案', exact: true }).click()
  await deck.getByText('闪卡答案', { exact: true }).waitFor()
  for (const grade of ['再练一次', '有点难', '已记住', '很容易']) assert.equal(await deck.getByRole('button', { name: grade, exact: true }).isEnabled(), true)
  await deck.getByRole('button', { name: '很容易', exact: true }).click()
  await deck.getByText('暂无需要复习的闪卡。', { exact: true }).waitFor()
  await deck.getByRole('textbox', { name: '题目' }).fill('新闪卡')
  await deck.getByRole('textbox', { name: '答案' }).fill('新答案')
  await deck.getByRole('button', { name: '添加', exact: true }).click()
  await deck.getByText('新闪卡', { exact: true }).waitFor()
  const deckId = await deck.getAttribute('data-private-app-id')
  await dialog.getByRole('button', { name: '返回应用列表', exact: true }).click()
  await dialog.getByRole('button', { name: deckTitle, exact: true }).click()
  assert.equal(await deck.getAttribute('data-private-app-id'), deckId)
  await deck.getByText('新闪卡', { exact: true }).waitFor()
  const finished = await page.evaluate(async (appId) => {
    const response = await fetch('/api/dsh-private-apps/' + appId + '/storage', {
      method: 'POST', headers: { 'x-dsh-private-apps': '1', 'content-type': 'application/json' },
      body: JSON.stringify({ operation: 'get', data: { key: 'private-app-state' } }),
    })
    return (await response.json()).result.value.entries.find(entry => entry.text === '闪卡题目')
  }, await deck.getAttribute('data-private-app-id'))
  assert.equal(finished.fsrs.reps, 1)
  assert.equal(finished.fsrs.state, 2)
  assert.ok(finished.fsrs.stability > 0 && finished.fsrs.difficulty >= 1)
  assert.ok(finished.due > Date.now() + 86_400_000)
  console.log(JSON.stringify({ privateAppCard: true, pinnedSidebar: true, exportedData: true, importedAsNew: true, fsrsSchedulePersisted: true }))
} finally {
  await closeIsolatedElectron(app)
  server.closeAllConnections()
  await new Promise(resolve => server.close(resolve))
  await rm(root, { recursive: true, force: true, maxRetries: 3 })
}
