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
import { BUNDLED_WORK_PACKS, createBundledWorkPack } from '../src/presets/bundled-work-packs.mjs'
import { readPresetBuffer } from '../src/presets/preset-archive.mjs'

const root = await mkdtemp(join(tmpdir(), 'dsh-private-apps-e2e-'))
const appDir = join(import.meta.dirname, '..')
const home = join(root, 'home'), userData = join(root, 'user-data'), workspace = join(root, 'workspace')
const title = '私人记事验收'
const prompt = '建立这个本地测试用的私人待办小应用'
const tool = 'dsh_private_app'
const tableTitle = '订货记录验收'
const tablePrompt = '做一个订货表，包含品名和金额，拟一条钢笔 15.25 的记录'
const revisePrompt = '把品名改成货品，加一列交货日期'
const fields = [{ id: 'name', label: '品名', type: 'text' }, { id: 'cost', label: '金额', type: 'number' }]
const localOnly = '这条修改只在本机'
let tableId
let checkedOffer = false
const offeredCalls = new Set()
let providerFailure
const server = createServer(async (req, res) => {
  try {
    if (req.url !== '/v1/chat/completions' || req.method !== 'POST') { res.writeHead(404).end(); return }
    const parts = []
    for await (const chunk of req) parts.push(chunk)
    const request = JSON.parse(Buffer.concat(parts).toString())
    const messages = request.messages ?? []
    assert.ok(!JSON.stringify(request).includes(localOnly), 'Saved records must stay out of model requests')
    const instructions = messages.filter(message => ['system', 'developer'].includes(message.role)).map(message => JSON.stringify(message.content)).join('\n')
    const titleRequest = !request.tools?.length && instructions.includes('Create a concise title for an AI coding-assistant session')
    const suggestion = !request.tools?.length && instructions.includes('Suggest the single most useful next message')
    const includes = text => messages.some(message => message.role === 'user' && JSON.stringify(message.content).includes(text))
    const revise = includes(revisePrompt)
    const table = includes(tablePrompt)
    const active = includes(prompt) || table || revise
    const callId = revise ? 'private-table-revise' : table ? 'private-table-create' : 'private-app-fixture-call'
    const prior = messages.some(message => message.role === 'tool' && message.tool_call_id === callId)
    let delta = { role: 'assistant', content: '本地待办已建立。' }
    let reason = 'stop'
    if (titleRequest || suggestion) {
      delta = { role: 'assistant', content: titleRequest ? '私人应用验收' : '查看我的应用' }
    } else if (active && !prior) {
      assert.ok(request.tools?.some(entry => entry.function?.name === tool), 'Private app must be visible to the local agent')
      offeredCalls.add(callId)
      checkedOffer = true
      const args = revise ? {
        kind: 'table', appId: tableId, revision: 1, title: tableTitle,
        fields: [{ ...fields[0], label: '货品' }, fields[1], { id: 'date', label: '交货日期', type: 'date' }],
      } : table ? { kind: 'table', title: tableTitle, fields, draft: { name: '钢笔', cost: 15.25 } }
        : { kind: 'checklist', title }
      delta = { role: 'assistant', tool_calls: [{ index: 0, id: callId, type: 'function',
        function: { name: tool, arguments: JSON.stringify(args) } }] }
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
  const desktop = JSON.parse(await readFile(join(appDir, 'package.json'), 'utf8'))
  for (const pack of BUNDLED_WORK_PACKS) {
    const { buffer } = createBundledWorkPack(pack.id, {
      desktopVersion: desktop.version, runtimeVersion: desktop.dependencies['@deepseek-ai/dsh-agent'], createdAt: new Date().toISOString(),
    })
    const files = readPresetBuffer(buffer).skills.get(pack.skill)
    await dialog.locator('input[type=file]').setInputFiles({
      name: 'mini-app.dshapp.json', mimeType: 'application/json', buffer: files.get('mini-app.dshapp.json'),
    })
    const loaded = dialog.locator('[data-private-app-id]').filter({ hasText: pack.miniApp.title })
    await loaded.getByText(pack.miniApp.previewItems[0], { exact: true }).waitFor()
    if (pack.miniApp.kind === 'ledger') {
      await loaded.getByText('合计 12.00 CNY', { exact: true }).waitFor()
      await loaded.getByText('合计 5.00 USD', { exact: true }).waitFor()
    }
  }
  await dialog.getByRole('button', { name: '关闭', exact: true }).click()
  async function send(text) {
    await composer.getByRole('textbox').fill(text)
    await composer.locator('button[aria-busy]').click()
  }
  await send(tablePrompt)
  const table = conversation.locator('[data-private-table]').first()
  await table.getByRole('button', { name: '确认保存' }).waitFor({ timeout: 60_000 }).catch(error => { throw providerFailure ?? error })
  tableId = await conversation.locator('[data-private-app-id]').filter({ hasText: tableTitle }).getAttribute('data-private-app-id')
  assert.match(tableId, /^app_[a-f0-9]{32}$/u)
  assert.equal(await table.getByRole('table').count(), 0)
  await table.getByRole('textbox', { name: '品名' }).fill(localOnly)
  await table.getByRole('button', { name: '确认保存' }).click()
  await table.getByText('金额 合计 15.25', { exact: true }).waitFor()
  const scratch = table.getByRole('textbox', { name: '品名' })
  await scratch.fill('保留本机草稿')
  await table.getByRole('button', { name: '编辑', exact: true }).click()
  await table.getByRole('button', { name: '继续编辑当前内容' }).click()
  assert.equal(await scratch.inputValue(), '保留本机草稿')
  await table.getByRole('button', { name: '编辑', exact: true }).click()
  await table.getByRole('button', { name: '放弃修改并切换' }).click()
  assert.equal(await scratch.inputValue(), localOnly)
  await table.getByRole('spinbutton', { name: '金额' }).fill('9.10')
  await table.getByRole('button', { name: '保存修改' }).click()
  await table.getByText('金额 合计 9.10', { exact: true }).waitFor()
  await table.getByRole('button', { name: '撤销上一步' }).click()
  await table.getByText('金额 合计 15.25', { exact: true }).waitFor()
  await send(revisePrompt)
  const updated = conversation.locator('[data-private-app-id="' + tableId + '"]').filter({ hasText: '交货日期' }).last()
  await updated.getByText(localOnly, { exact: true }).waitFor({ timeout: 60_000 }).catch(error => { throw providerFailure ?? error })
  await updated.getByRole('textbox', { name: '货品' }).waitFor()
  await updated.getByRole('searchbox').fill('无匹配内容')
  await updated.getByText('0 条记录', { exact: true }).waitFor()
  await updated.getByRole('searchbox').clear()
  await updated.getByRole('button', { name: '移除', exact: true }).click()
  await updated.getByRole('table').waitFor({ state: 'hidden' })
  await updated.getByRole('button', { name: '撤销上一步' }).click()
  await updated.getByText(localOnly, { exact: true }).waitFor()
  await side.click()
  await dialog.getByRole('button', { name: '新建报销表', exact: true }).click()
  const tracker = dialog.locator('[data-private-table]')
  const entry = tracker.getByRole('textbox', { name: '项目', exact: true })
  await entry.fill('本机草稿尚未提交')
  const confirm = dialog.locator('[data-private-leave-confirm]')
  await dialog.getByRole('button', { name: '返回应用列表', exact: true }).click()
  await confirm.getByRole('button', { name: '留在当前应用' }).click()
  assert.equal(await entry.inputValue(), '本机草稿尚未提交')
  await entry.press('Escape')
  await confirm.getByRole('button', { name: '留在当前应用' }).click()
  await dialog.locator('input[type=file]').setInputFiles({
    name: 'invalid.dshapp', mimeType: 'application/json', buffer: Buffer.from('{'),
  })
  await confirm.getByRole('button', { name: '放弃修改并导入' }).click()
  await dialog.getByText('小应用操作失败，请重试。', { exact: true }).waitFor()
  assert.equal(await entry.inputValue(), '本机草稿尚未提交')
  await tracker.getByRole('button', { name: '添加', exact: true }).click()
  await tracker.getByText('本机草稿尚未提交', { exact: true }).waitFor()
  await dialog.getByRole('button', { name: '关闭', exact: true }).click()
  await dialog.waitFor({ state: 'hidden' })
  assert.equal(providerFailure, undefined)
  assert.deepEqual([...offeredCalls], ['private-app-fixture-call', 'private-table-create', 'private-table-revise'])
  console.log(JSON.stringify({ privateAppCard: true, pinnedSidebar: true, exportedData: true, importedAsNew: true, fsrsSchedulePersisted: true,
    workPackTemplates: BUNDLED_WORK_PACKS.length, draftConfirmed: true, tableEdited: true, revisionPreservedRows: true, undo: true,
    preservedDraftOnBackEscapeAndFailedImport: true }))
} finally {
  await closeIsolatedElectron(app)
  server.closeAllConnections()
  await new Promise(resolve => server.close(resolve))
  await rm(root, { recursive: true, force: true, maxRetries: 3 })
}
