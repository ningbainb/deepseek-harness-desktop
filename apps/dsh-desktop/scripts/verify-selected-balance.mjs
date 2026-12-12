import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron as electron } from 'playwright'
import electronPath from 'electron'
import { seedPrimaryRuntimePermissionForTest } from './primary-runtime-permission-fixture.mjs'
import { openDockSetting, useChineseFixtureLocale } from './dock-settings-fixture.mjs'
import { STAR_PROMPT_VERSION } from '../src/star-prompt.mjs'

const appDir = fileURLToPath(new URL('..', import.meta.url))
const packagedExecutable = process.env.DSH_DESKTOP_E2E_EXECUTABLE?.trim()
const temporary = await mkdtemp(join(tmpdir(), 'dsh-selected-balance-'))
const dshHome = join(temporary, 'home')
const userData = join(temporary, 'user-data')
const workspace = join(temporary, 'workspace')
const requests = []
const server = createServer((req, res) => {
  const native = req.url.startsWith('/official/')
  const authorized = req.headers.authorization === 'Bearer ' + (native ? 'official-fixture-key' : 'relay-fixture-key')
  requests.push({ path: req.url, authorized, method: req.method })
  res.setHeader('content-type', 'application/json')
  if (!authorized) { res.writeHead(401); res.end('{}'); return }
  if (req.url === '/official/user/balance') res.end(JSON.stringify({ is_available: true, balance_infos: [{ currency: 'CNY', total_balance: '11.25', granted_balance: '1.25', topped_up_balance: '10.00' }] }))
  else if (req.url === '/relay/v1/usage') res.end(JSON.stringify({ mode: 'unrestricted', isValid: true, remaining: 7.5, balance: 7.5, unit: 'USD' }))
  else { res.writeHead(404); res.end('{}') }
})
await new Promise(resolveListen => server.listen(0, '127.0.0.1', resolveListen))
const baseURL = 'http://127.0.0.1:' + server.address().port

let app
const consoleMessages = []
try {
  await Promise.all([mkdir(dshHome), mkdir(userData), mkdir(workspace)])
  // Synthetic credentials and a loopback-only provider: no real account or paid calls.
  await writeFile(join(dshHome, 'settings.yaml'), JSON.stringify({
    'llm-deepseek': { baseURL: baseURL + '/official', apiKeyEnv: 'BALANCE_OFFICIAL_TEST_KEY' },
    'llm-pi-ai': { providers: { 'balance-relay': { baseURL: baseURL + '/relay/v1', apiKeyEnv: 'BALANCE_RELAY_TEST_KEY', api: 'openai-completions', displayName: 'Balance Test Relay', models: [{ id: 'balance-test-model', name: 'Balance Test Model' }] } } },
  }))
  await writeFile(join(userData, 'star-prompt-state.json'), JSON.stringify({ schemaVersion: 1, shownVersions: [STAR_PROMPT_VERSION] }))
  await seedPrimaryRuntimePermissionForTest({ userData })
  app = await electron.launch({ executablePath: packagedExecutable || electronPath, args: packagedExecutable ? [] : [join(appDir, 'src/main.mjs')], cwd: appDir,
    env: { ...process.env, DSH_HOME: dshHome, DSH_DESKTOP_USER_DATA: userData, DSH_DESKTOP_DISABLE_UPDATES: '1', DSH_DESKTOP_DISABLE_PROTOCOL_REGISTRATION: '1', DEEPSEEK_API_KEY: 'official-fixture-key', BALANCE_OFFICIAL_TEST_KEY: 'official-fixture-key', BALANCE_RELAY_TEST_KEY: 'relay-fixture-key' } })
  await useChineseFixtureLocale(app)
  const page = await app.firstWindow()
  const errors = []
  page.on('pageerror', error => errors.push((error.stack ?? error.message).slice(0, 2_000)))
  page.on('console', message => consoleMessages.push(`${message.type()}: ${message.text()}`))
  await page.waitForURL(/^dsh-runtime:\/\/app\//u, { timeout: 120_000 })
  for (let index = 0; index < 12; index++) {
    const intro = page.getByRole('dialog').filter({ hasText: /内测声明|插件、技能和桌面核心功能在这里/u })
    const proceed = intro.getByRole('button', { name: /^(继续|Continue)$/u }).last()
    if (await proceed.isVisible().catch(() => false) && await proceed.isEnabled().catch(() => false)) {
      await proceed.click({ force: true, timeout: 1_000 }).catch(async error => {
        if (await proceed.isVisible().catch(() => false)) throw error
      })
    }
    await page.waitForTimeout(250)
  }
  const query = (selection) => page.evaluate(async selection => {
    const response = await fetch('/api/live-stats/balance?' + new URLSearchParams({ ...selection, force: '1' }))
    return response.json()
  }, selection)
  assert.equal((await query({ provider: 'deepseek-official', model: 'deepseek-flash' })).totalBalance, '11.25')
  assert.equal((await query({ provider: 'balance-relay', model: 'balance-test-model' })).totalBalance, '7.5')
  await app.evaluate(({ dialog }, directory) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [directory] })
  }, workspace)
  await page.getByRole('button', { name: '选择工作区', exact: true }).click()
  const picker = page.getByRole('dialog', { name: '选择工作区', exact: true })
  await picker.getByRole('button', { name: /点击选择项目文件夹/u }).click()
  await picker.getByRole('textbox').fill('Balance fixture')
  await picker.getByRole('button', { name: /^(创建项目|打开已有项目)$/u }).click()
  await picker.waitFor({ state: 'hidden' })
  // The alpha.2 shell keeps the root Hero sessionless. Use the official
  // workspace-specific New Session action so the composer gets a live,
  // session-scoped model seat without sending a paid prompt.
  const group = page.getByRole('treeitem').filter({ hasText: 'Balance fixture' }).first()
  await group.waitFor({ state: 'visible', timeout: 30_000 })
  await group.hover()
  await page.getByRole('button', { name: /Balance fixture.*新建会话/u }).click({ force: true })
  const footer = page.locator('[data-dsh-usage-foot-card] button[data-dsh-part="foot-card-main"]')
  await footer.waitFor({ state: 'visible' })
  assert.equal(await footer.count(), 1)
  await page.waitForFunction(() => !document.querySelector('[data-dsh-balance-entry]'))
  await footer.click()
  const usageSettings = page.locator('[role="dialog"].dsh-desktop-settings-window').last()
  await usageSettings.getByRole('tab', { name: '用量与余额', exact: true, selected: true }).waitFor({ timeout: 60_000 })
  const usageSection = usageSettings.locator('[data-desktop-settings-group="models"] [role="tabpanel"]:visible [data-dsh-plugin="usage"]').first()
  await usageSection.waitFor({ state: 'visible', timeout: 60_000 })
  const enabled = usageSection.getByRole('checkbox', { name: '启用插件', exact: true })
  assert.equal(await enabled.isChecked(), true)
  await enabled.click()
  await page.waitForFunction(() => document.querySelector('[data-desktop-settings-group="models"] [role="tabpanel"]:not([hidden]) [data-dsh-plugin="usage"] input[type="checkbox"]')?.checked === false,
    undefined, { timeout: 60_000 })
  await page.locator('[data-dsh-balance-entry]').waitFor({ state: 'visible', timeout: 60_000 })
  assert.equal(await footer.count(), 0)
  await page.keyboard.press('Escape')
  await usageSettings.waitFor({ state: 'hidden' })
  const amount = page.locator('[data-dsh-balance-amount]')
  const catalogRequest = { type: 'client-request', rpcId: 'selected-balance-catalog', method: 'session/modelCatalog', payload: { args: {} } }
  const catalogResponse = await page.evaluate(async request => {
    const response = await fetch('/api/session/modelCatalog', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(request),
    })
    if (!response.ok) throw new Error(`model catalog: HTTP ${response.status}`)
    return response.json()
  }, catalogRequest)
  assert.equal(catalogResponse.type, 'server-response')
  assert.equal(catalogResponse.rpcId, catalogRequest.rpcId)
  assert.equal(catalogResponse.result.ok, true)
  const chooseModel = async (provider, model) => {
    const groups = catalogResponse.result.value.groups.filter(group => group.id === provider)
    assert.equal(groups.length, 1, 'the requested provider must be unique in the official catalog')
    const models = groups[0].models.filter(candidate => candidate.id === model)
    assert.equal(models.length, 1, 'the requested model must be unique in the official provider catalog')
    const name = models[0].name || models[0].id
    assert.equal(groups[0].models.filter(candidate => (candidate.name || candidate.id) === name).length, 1,
      'the displayed model name must identify exactly one model within the requested provider')
    const trigger = page.locator('[data-slot="conversation.input.model"] button').first()
    await trigger.waitFor({ state: 'visible', timeout: 30_000 })
    const providerIdentity = page.locator(`[data-dsh-relay-provider="${provider}"]`)
    const menu = page.getByRole('menu', { name: '模型选择器', exact: true })
    const choice = menu.getByRole('menuitemradio', { name, exact: true }).and(providerIdentity)
    await trigger.click()
    await menu.getByRole('menuitem', { name: /^模型/u }).click()
    await choice.waitFor({ state: 'visible', timeout: 30_000 })
    assert.equal(await choice.count(), 1, 'the requested provider/model identity must be unique')
    await choice.click()
    await menu.waitFor({ state: 'hidden' })
    await trigger.and(providerIdentity).waitFor({ state: 'visible' })
    await trigger.getByText(name, { exact: true }).waitFor({ state: 'visible' })
    await trigger.click()
    await menu.getByRole('menuitem', { name: /^模型/u }).click()
    assert.equal(await choice.count(), 1, 'the selected provider/model identity must remain unique')
    assert.equal(await choice.getAttribute('aria-checked'), 'true')
    assert.equal(await menu.getByRole('menuitemradio', { checked: true }).count(), 1)
    await trigger.click()
    await menu.waitFor({ state: 'hidden' })
  }
  await chooseModel('deepseek-official', 'deepseek-flash')
  await page.waitForFunction(() => document.querySelector('[data-dsh-balance-amount]')?.textContent === '11.25 CNY')
  await chooseModel('balance-relay', 'balance-test-model')
  await page.waitForFunction(() => document.querySelector('[data-dsh-balance-amount]')?.textContent === '7.5 USD')
  assert.match(await page.locator('[data-dsh-balance-entry]').getAttribute('title'), /balance-relay/u)
  await chooseModel('deepseek-official', 'deepseek-flash')
  await page.waitForFunction(() => document.querySelector('[data-dsh-balance-amount]')?.textContent === '11.25 CNY')
  const displayed = await amount.textContent()
  await page.locator('[data-dsh-balance-entry]').click()
  await page.getByTestId('llm-balance-overview').waitFor({ state: 'visible' })
  const comparison = page.getByTestId('llm-balance-overview').locator('details').filter({ hasText: '缓存费用估算依据' })
  await comparison.locator('summary').click()
  await comparison.getByText(/实际扣费以服务商账单为准/u).waitFor({ state: 'visible' })
  assert.equal(await comparison.locator('section').filter({ hasText: '未计价' }).count(), 2)
  await comparison.locator('summary').click()
  const reopened = await openDockSetting(app, page, 'usage')
  const restored = reopened.settings.getByRole('checkbox', { name: '启用插件', exact: true })
  // The official SettingsRow renders a disabled default while its settings
  // snapshot is loading. Read persistence only after that public ready state;
  // do not poll for the expected value, which must still fail if it is wrong.
  await reopened.settings.waitForFunction(() => {
    const input = document.querySelector('[data-dsh-plugin="usage"] input[type="checkbox"]')
    return input instanceof HTMLInputElement && !input.disabled
  }, undefined, { polling: 100, timeout: 60_000 })
  assert.equal(await restored.isChecked(), false)
  await restored.click()
  await reopened.settings.waitForFunction(() => document.querySelector('[data-dsh-plugin="usage"] input[type="checkbox"]')?.checked === true,
    undefined, { timeout: 60_000 })
  await footer.waitFor({ state: 'visible', timeout: 60_000 })
  await page.waitForFunction(() => !document.querySelector('[data-dsh-balance-entry]'))
  assert.equal(await footer.count(), 1)
  assert.equal(await reopened.settings.locator('[data-dsh-plugin="usage"] [role="status"]').count(), 0)
  await reopened.dock.close()
  assert.ok(requests.length > 0)
  assert.ok(requests.every(request => request.authorized && request.method === 'GET' && !/completions|responses/.test(request.path)))
  assert.deepEqual(errors, [])
  console.log(JSON.stringify({ passed: true, mode: packagedExecutable ? 'packaged-electron' : 'development-electron', requests, displayed, singleTodaySpendingEntry: true, fallbackRoundTrip: true, paidRequests: 0 }))
} catch (error) {
  console.error('balance UI', await app?.firstWindow().then(page => page.evaluate(() => ({
    url: location.href,
    amount: document.querySelector('[data-dsh-balance-amount]')?.textContent,
    title: document.querySelector('[data-dsh-balance-entry]')?.getAttribute('title'),
    model: document.querySelector('[data-slot="conversation.input.model"]')?.textContent,
    modelChoices: [...document.querySelectorAll('[role="menuitemradio"]')].map(node => node.textContent?.trim()),
    modelMenus: [...document.querySelectorAll('[role="menu"]')].map(node => ({
      label: node.getAttribute('aria-label'),
      visible: Boolean(node.getClientRects().length),
      radios: JSON.stringify([...node.querySelectorAll('[role="menuitemradio"]')].map(item => ({
        text: item.textContent?.trim(),
        visible: Boolean(item.getClientRects().length),
        disabled: item.hasAttribute('disabled'),
      })).slice(0, 15)),
    })),
    slots: [...document.querySelectorAll('[data-slot]')].map(node => node.getAttribute('data-slot')).filter(Boolean),
    treeitems: [...document.querySelectorAll('[role="treeitem"]')].map(node => ({ text: node.textContent?.trim(), selected: node.getAttribute('aria-selected'), expanded: node.getAttribute('aria-expanded') })),
    buttons: [...document.querySelectorAll('button')].slice(-24).map(node => node.textContent?.trim()).filter(Boolean),
  }))).catch(() => undefined))
  console.error('fixture requests', JSON.stringify(requests))
  console.error('renderer console', consoleMessages.slice(-40).join('\n'))
  const log = await readFile(join(userData, 'logs/runtime.log'), 'utf8').catch(() => '')
  console.error(log.split('\n').filter(line => /startup|error|Error|failed/.test(line)).slice(-20).join('\n'))
  throw error
} finally {
  await app?.close()
  await new Promise(resolveClose => server.close(resolveClose))
  await rm(temporary, { recursive: true, force: true })
}
