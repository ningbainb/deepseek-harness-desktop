import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import electronPath from 'electron'
import { _electron as electron } from 'playwright'
import { STAR_PROMPT_VERSION } from '../src/star-prompt.mjs'
import { seedPrimaryRuntimePermissionForTest } from './primary-runtime-permission-fixture.mjs'
import { dismissRuntimeOnboarding } from './dismiss-onboarding-fixture.mjs'
import { dismissFirstRunModelChooserWhenShown, useChineseFixtureLocale } from './dock-settings-fixture.mjs'
import { createFixtureWorkspace, createSessionInWorkspace } from './agent-workspace-navigation-fixture.mjs'
import { rpc } from './runtime-rpc-fixture.mjs'
import { closeIsolatedElectron } from './electron-cleanup-fixture.mjs'
import { prepareSourceSkins } from './prepare-source-skins.mjs'
import { selectSkinRegression, switchToRegressionSkin } from './skin-regression-fixture.mjs'

const dir = await mkdtemp(join(tmpdir(), 'privacy-surface-'))
const userData = join(dir, 'user-data'), home = join(dir, 'home'), workspace = join(dir, 'workspace')
const report = { fixture: dir, checks: [], errors: [] }
const skinMatrix = selectSkinRegression(process.argv)
const check = name => { report.checks.push(name); console.log('PASS', name) }
const example = ['sk', 'syntheticfixture'.repeat(2)].join('-')
const responseText = 'Local privacy fixture completion'
const environmentReference = 'const token = process.env.FIXTURE_TOKEN;'
const documentationPlaceholder = 'Authorization: Bearer YOUR_ACCESS_TOKEN'
const configurationExampleAnswer = 'Received the environment reference and documentation placeholder unchanged.'
let activeSend
let protectedRead
const observations = []
const asideMarker = 'privacy-side-question-fixture'
const asideRequests = []
report.localRequests = observations
report.protectedReads = []
const server = createServer(async (req, res) => {
  if (req.method !== 'POST' || req.url !== '/v1/chat/completions') {
    res.writeHead(404); res.end(); return
  }
  const parts = []
  for await (const part of req) parts.push(part)
  const body = JSON.parse(Buffer.concat(parts).toString())
  const messages = JSON.stringify(body.messages)
  if (messages.includes(asideMarker)) asideRequests.push({ hasOriginal: messages.includes(example) })
  if (activeSend && body.stream === true) {
    const transcript = JSON.stringify(body.messages ?? [])
    observations.push({ action: activeSend, original: transcript.includes(example), placeholder: transcript.includes('{{REDACTED_SECRET_') })
  }
  if (!body.stream) {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ id: 'fixture', model: 'privacy', choices: [{message: { role: 'assistant', content: responseText }, finish_reason: 'stop'}] }))
    return
  }
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  let delta = {role: 'assistant', content: responseText}
  if (body.messages.some(message => {
    const content = JSON.stringify(message.content ?? '')
    return message.role === 'user' && content.includes(environmentReference) && content.includes(documentationPlaceholder)
  })) delta.content = configurationExampleAnswer
  let finish = 'stop'
  if (protectedRead && body.tools?.length && body.messages.some(message =>
    message.role === 'user' && JSON.stringify(message.content).includes(protectedRead.prompt))) {
    const toolReply = body.messages.find(message => message.role === 'tool' && message.tool_call_id === protectedRead.callId)
    if (toolReply) {
      const content = JSON.stringify(toolReply.content)
      protectedRead.result = protectedRead.fileName ? {
        receivedMarker: content.includes(protectedRead.marker),
        masked: /\{\{DSH-SECRET-[a-f0-9]+\.\d+\}\}/u.test(content),
        preservedText: content.includes('Continue with the next step.'),
      } : { receivedMarker: content.includes(protectedRead.marker), denied: content.includes('Protected read was not approved') }
      delta.content = protectedRead.done
    } else if (body.tools.some(tool => tool.function?.name === 'read')) {
      protectedRead.requested = true
      delta = { role: 'assistant', tool_calls: [{ index: 0, id: protectedRead.callId, type: 'function',
        function: { name: 'read', arguments: JSON.stringify({ file_path: join(workspace, protectedRead.fileName ?? '.env') }) } }] }
      finish = 'tool_calls'
    } else {
      delta.content = 'Official read tool unavailable in this session'
    }
  }
  for (const [part, finish_reason] of [[delta, null],[{}, finish]]) {
    res.write('data: ' + JSON.stringify({ id: 'fixture', object: 'chat.completion.chunk', model: 'privacy', choices: [{ index: 0, delta: part, finish_reason }] }) + '\n\n')
  }
  res.end('data: [DONE]\n\n')
})
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
let app, page
try {
  await Promise.all([userData,home,workspace].map(p => mkdir(p)))
  await seedPrimaryRuntimePermissionForTest({userData})
  await writeFile(join(userData,'star-prompt-state.json'), JSON.stringify({schemaVersion: 1, shownVersions: [STAR_PROMPT_VERSION]}))
  await writeFile(join(home, 'settings.yaml'), JSON.stringify({
    'ui-onboarding': { welcomeNoticeVersion: '2026-08-13.1' },
    'llm-pi-ai': { providers: { privacy: { displayName: 'Privacy Fixture', apiKeyEnv: 'DSH_PRIVACY_FIXTURE_TOKEN',
      api: 'openai-completions', baseURL: 'http://127.0.0.1:' + server.address().port + '/v1',
      models: [{ id: 'privacy', name: 'Privacy Fixture', contextWindow: 65536, maxTokens: 1024 }] } } },
  }))
  const cwd = resolve(import.meta.dirname, '..')
  const executable = process.env.DSH_DESKTOP_E2E_EXECUTABLE
  if (!executable) await prepareSourceSkins()
  app = await electron.launch({ executablePath: executable || electronPath, cwd, args: executable ? [] : [join(cwd,'src/main.mjs')], timeout: 240000,
    env: {...process.env, NODE_ENV: 'test', DSH_HOME: home, DSH_DESKTOP_USER_DATA: userData, DSH_AGENTS_HOME: join(dir,'agents'),
      DSH_DESKTOP_DISABLE_UPDATES: '1', DSH_DESKTOP_DISABLE_PROTOCOL_REGISTRATION: '1', DSH_PRIVACY_FIXTURE_TOKEN: 'offline-test-provider'} })
  await app.context().clock.install()
  await useChineseFixtureLocale(app)
  page = await app.firstWindow({timeout: 240000})
  page.setDefaultTimeout(45000)
  page.on('pageerror', error => report.errors.push(error.name + ': ' + error.message.slice(0,220)))
  await page.waitForURL(/^dsh-runtime:\/\/app\//, {timeout: 240000})
  await page.locator('[data-pane="sidebar"]').waitFor({timeout: 180000})
  await dismissRuntimeOnboarding(page)
  await dismissFirstRunModelChooserWhenShown(page)
  await page.evaluate(() => {
    const actions = []
    document.addEventListener('click', event => {
      const target = event.target.closest?.('button, a, [role="tab"]')
      if (!target) return
      const label = target.getAttribute('aria-label') || target.getAttribute('title') || target.tagName
      actions.push({ label: label.slice(0, 60), trusted: event.isTrusted })
      if (actions.length > 12) actions.shift()
    }, true)
    window.__privacyFixtureActions = actions
  })
  const workspaceId = await createFixtureWorkspace(page,workspace)
  const expand = page.getByRole('button',{name:/^(打开侧边栏|Open sidebar)$/})
  if (await expand.isVisible()) await expand.click()
  const sessionId = await createSessionInWorkspace(page, workspaceId)
  const selected = await rpc(page, 'session.selectModel', { sessionId, provider:'privacy', model:'privacy' })
  assert.equal(selected.selected.provider,'privacy')
  check('isolated local model selected')
  const badge = page.locator('[data-dsh-privacy-dock]:visible')
  console.log('Desktop privacy bridge', await page.evaluate(async () => {
    const res = await fetch('/api/dsh-privacy-shield/state', {headers:{'x-dsh-privacy-shield':'1'}})
    const state = await res.json().catch(() => ({}))
    return {status: res.status, runtime: state.officialChecks, badge: !!document.querySelector('[data-dsh-privacy-dock]'), dock: !!document.querySelector('[data-slot="conversation.composer.dock"]')}
  }))
  await page.locator('[data-dsh-delivery-menu]:visible').first().waitFor()
  await badge.first().waitFor()
  check('privacy badge and delivery modes are visible in a new conversation')
  const trigger = badge.locator('button[aria-haspopup="dialog"]')
  await trigger.hover()
  await page.waitForFunction(() => document.querySelector('[data-dsh-privacy-dock] button[aria-expanded="true"]'))
  const pop = badge.getByRole('dialog')
  await pop.waitFor()
  await pop.hover()
  const hoveredPanel = await pop.boundingBox()
  assert.ok(hoveredPanel)
  // Drive real mouse input on the renderer's clock. A delayed automation command
  // must not turn a brief excursion into a departure past the 240 ms grace period.
  const hoverTime = Date.now()
  await page.clock.setFixedTime(hoverTime)
  await page.clock.pauseAt(hoverTime)
  try {
    await page.mouse.move(2, 2)
    await page.clock.runFor(239)
    assert.equal(await trigger.getAttribute('aria-expanded'), 'true', 'preview survives a brief departure')
    await page.mouse.move(hoveredPanel.x + hoveredPanel.width / 2, hoveredPanel.y + hoveredPanel.height / 2)
    await page.clock.runFor(241)
    assert.equal(await trigger.getAttribute('aria-expanded'), 'true', 'returning cancels the pending dismissal')
    await page.mouse.move(2, 2)
    await page.clock.runFor(240)
    assert.equal(await trigger.getAttribute('aria-expanded'), 'false', 'preview closes after a full departure')
    await pop.waitFor({ state: 'hidden' })
  } finally {
    await page.clock.setSystemTime(Date.now())
    await page.clock.resume()
  }
  check('pointer return within the grace period cancels dismissal and a full departure closes the preview')
  await trigger.focus()
  await page.keyboard.press('Enter')
  await pop.waitFor()
  await page.keyboard.press('Escape')
  await pop.waitFor({ state: 'hidden' })
  assert.ok(await trigger.evaluate(el => el === document.activeElement), 'Escape restores keyboard focus to the badge')
  await trigger.click()
  await pop.waitFor()
  const indicators = pop.locator('[data-privacy-check]')
  await indicators.nth(3).waitFor()
  assert.deepEqual(await indicators.evaluateAll(rows => rows.map(row => row.dataset.active)), Array(4).fill('true'))
  const activity = pop.locator('details').filter({ has: page.locator('summary', { hasText: /活动|activity/i }) })
  const summary = activity.locator('summary')
  await summary.waitFor()
  assert.equal(await activity.evaluate(el => el.open), false)

  async function captureOverview(filename) {
    await pop.evaluate(async element => {
      await Promise.all(element.getAnimations({ subtree: true })
        .filter(animation => animation.effect?.getTiming().iterations !== Infinity)
        .map(animation => animation.finished.catch(() => {})))
    })
    const bounds = await pop.boundingBox()
    const anchor = await trigger.boundingBox()
    const view = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }))
    assert.ok(bounds && anchor && bounds.x >= 0 && bounds.y >= 0 && bounds.x + bounds.width <= view.width + 1
      && bounds.y + bounds.height <= view.height + 1, 'the entire privacy overview fits within the window')
    const x = Math.max(0, Math.floor(Math.min(bounds.x, anchor.x) - 20))
    const y = Math.max(0, Math.floor(Math.min(bounds.y, anchor.y) - 20))
    const right = Math.min(view.width, Math.ceil(Math.max(bounds.x + bounds.width, anchor.x + anchor.width) + 20))
    const bottom = Math.min(view.height, Math.ceil(Math.max(bounds.y + bounds.height, anchor.y + anchor.height) + 20))
    await page.screenshot({ path: join(dir, filename), clip: { x, y, width: right - x, height: bottom - y }, scale: 'device' })
    return view
  }
  const wide = await captureOverview('privacy-overview.png')
  await page.mouse.click(2, Math.round(wide.height / 2))
  await pop.waitFor({ state: 'hidden' })
  await trigger.click()
  await pop.waitFor()
  const previousDark = await page.evaluate(() => document.body.hasAttribute('data-ds-dark-theme'))
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.waitForFunction(() => document.body.hasAttribute('data-ds-dark-theme'))
  const colors = await pop.evaluate(el => {
    const context = document.createElement('canvas').getContext('2d')
    function color(value) {
      context.clearRect(0, 0, 1, 1)
      context.fillStyle = value
      context.fillRect(0, 0, 1, 1)
      return Array.from(context.getImageData(0, 0, 1, 1).data)
    }
    const heading = el.querySelector('h3')
    return {
      background: color(getComputedStyle(el).backgroundColor),
      foreground: color(getComputedStyle(heading).color),
    }
  })
  function luminance(channels) {
    const [r, g, b] = channels.slice(0, 3).map(value => {
      const s = value / 255
      return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
    })
    return 0.2126 * r + 0.7152 * g + 0.0722 * b
  }
  const backgroundLuminance = luminance(colors.background)
  assert.equal(colors.background[3], 255, 'the dark surface is opaque')
  assert.ok(backgroundLuminance < 0.18, 'the overview follows the dark app palette')
  const contrast = (luminance(colors.foreground) + 0.05) / (backgroundLuminance + 0.05)
  assert.ok(contrast >= 4.5, 'the dark heading meets normal text contrast')
  report.darkOverview = { ...colors, contrast }
  await captureOverview('privacy-dark.png')
  await page.emulateMedia({ colorScheme: null })
  await page.waitForFunction(dark => document.body.hasAttribute('data-ds-dark-theme') === dark, previousDark)
  await summary.click()
  assert.equal(await activity.evaluate(el => el.open), true)
  assert.match(await activity.innerText(), /出站|外联|outbound/i)
  assert.match(await activity.innerText(), /过滤|清洗|拦截|filtered|blocked/i)
  await captureOverview('privacy-activity.png')
  const nativeWindow = await app.browserWindow(page)
  const originalSize = await nativeWindow.evaluate(browserWindow => browserWindow.getContentSize())
  await nativeWindow.evaluate(browserWindow => browserWindow.setContentSize(780, 660))
  await page.waitForFunction(width => innerWidth < width, wide.width)
  const narrow = await captureOverview('privacy-narrow.png')
  await nativeWindow.evaluate((browserWindow, [width, height]) => browserWindow.setContentSize(width, height), originalSize)
  await page.waitForFunction(width => innerWidth > width, narrow.width)
  await summary.click()
  assert.equal(await activity.evaluate(el => el.open), false)
  check('hover and click overview, outside dismissal, Escape focus return and on-demand activity at wide and narrow widths')
  check('native dark palette, opaque overview and readable heading contrast')
  await pop.getByRole('button', {name:/一键隐私自检|Run privacy self-check/}).click()
  const results = pop.locator('[role="status"] li')
  await results.nth(5).waitFor()
  assert.equal(await results.count(),6)
  assert.deepEqual(await results.evaluateAll(rows => rows.map(row => row.dataset.active)), Array(6).fill('true'))
  check('dock shortcut, four live indicators and six local probes')
  await pop.getByRole('button',{name:/打开隐私与安全中心|Open Privacy & Security/}).click()
  const panel = page.locator('[data-dsh-privacy-settings]')
  await panel.waitFor()
  assert.equal(await panel.locator('section').count(),4)
  const missingHeader = await page.evaluate(async () => (await fetch('/api/dsh-privacy-shield/state')).status)
  assert.equal(missingHeader,403)
  const preview = panel.locator('details').filter({has:page.locator('summary').filter({hasText:/隐藏的变量键名|Hidden variable names/})})
  await preview.locator('summary').click()
  async function saveSetting(control, group, field) {
    const [response] = await Promise.all([page.waitForResponse(res =>
      new URL(res.url()).pathname === '/api/dsh-privacy-shield/config' && res.request().method() === 'PUT'
      && Object.hasOwn(res.request().postDataJSON()?.[group] ?? {}, field)), control.click()])
    assert.equal(response.status(), 200)
    await response.finished()
    const value = response.request().postDataJSON()[group][field]
    assert.deepEqual((await response.json()).effectivePolicy[group][field], value, group + '.' + field)
    return value
  }
  const allowed = await saveSetting(preview.getByRole('button',{name:/DSH_PRIVACY_FIXTURE_TOKEN/}), 'environment', 'allowedEnvKeys')
  assert.ok(allowed.includes('DSH_PRIVACY_FIXTURE_TOKEN'))
  await preview.getByRole('button',{name:/DSH_PRIVACY_FIXTURE_TOKEN/}).waitFor({state:'hidden'})
  assert.equal((await panel.innerText()).includes('offline-test-provider'),false)
  check('owner-only route and key-name-only allowlist action')
  const rule = panel.getByRole('switch',{name:/本机回环模型免打扰|Bypass checks for loopback models/})
  async function toggle(control, expected, group, field, stored = expected) {
    assert.equal(await control.isChecked(), !expected)
    assert.equal(await saveSetting(control, group, field), stored)
    await page.waitForFunction(({ el, expected }) => (el.tagName === 'INPUT' ? el.checked : el.getAttribute('aria-checked') === 'true') === expected,
      {el:await control.elementHandle(), expected})
  }
  await toggle(rule, false, 'dlp', 'bypassForLoopbackModels')
  const proxy = panel.getByRole('switch',{name:/子进程代理域名白名单|Use an allowlist for the child process proxy/})
  await toggle(proxy, true, 'network', 'subprocessProxyEnabled')
  await toggle(proxy, false, 'network', 'subprocessProxyEnabled')
  await panel.getByRole('tab',{name:/实际出站域名|Outbound domains/}).click()
  check('proxy control, send policy and live outbound tab')
  const blocked = panel.getByRole('switch',{name:/禁止随模型请求上传 Session Log|Block Session Log uploads with model requests/})
  await toggle(blocked, false, 'officialKernel', 'blockSessionLogUpload')
  const dialog = page.locator('[data-shortcut-modal="settings"]')
  await dialog.getByRole('button',{name:/^(通用|General)$/}).click()
  const official = dialog.getByRole('switch',{name:/上传 Session Log|Upload Session Log/})
  await page.waitForFunction(() => [...document.querySelectorAll('[role="switch"]')].some(e => /Session Log/.test(e.getAttribute('aria-label') || '') && e.getAttribute('aria-checked') === 'true'))
  await toggle(official, false, 'officialKernel', 'blockSessionLogUpload', true)
  const language = dialog.getByRole('button',{name:/^(中文|English)$/})
  await language.click()
  await page.getByRole('menuitem',{name:'English',exact:true}).click()
  await dialog.getByRole('button',{name:'Privacy & Security',exact:true}).waitFor()
  await dialog.getByRole('button',{name:/^(隐私与安全|Privacy & Security)$/}).click()
  await panel.getByRole('heading',{name:'Environment and isolation',exact:true}).waitFor()
  check('Chinese and English settings labels')
  await blocked.waitFor()
  assert.equal(await blocked.isChecked(),true)
  assert.equal(JSON.parse(await readFile(join(home,'privacy-shield.json'),'utf8')).officialKernel.blockSessionLogUpload,true)
  check('official Session Log switch synchronizes in both directions')
  for (const skin of [...skinMatrix.skins.filter(Boolean), null]) {
    await switchToRegressionSkin(page, skin)
    assert.ok(await blocked.isVisible())
  }
  for (const colorScheme of ['dark','light']) {
    await page.emulateMedia({colorScheme})
    assert.ok(await blocked.isVisible())
    assert.notEqual(await panel.evaluate(el => getComputedStyle(el.querySelector('section')).backgroundColor),'rgba(0, 0, 0, 0)')
  }
  check(`privacy controls visible with ${skinMatrix.skins.length} skin states and both color schemes`)
  await page.keyboard.press('Escape')
  await dialog.waitFor({state:'hidden'})
  const input = page.locator('[data-composer-card] [data-composer-input][contenteditable="true"]').first()
  const send = page.getByRole('button',{name:/^(发送消息|Send message)$/})
  const warning = page.getByRole('dialog',{name:/发送前请核对敏感信息|Review sensitive information before sending/})
  const confirmationConfigured = await page.evaluate(async () => (await fetch('/api/dsh-privacy-shield/config', {
    method: 'PUT', headers: { 'x-dsh-privacy-shield': '1', 'content-type': 'application/json' },
    body: JSON.stringify({
      dlp: { mode: 'warn-confirm', bypassForLoopbackModels: false },
      environment: { protectSensitivePaths: true },
    }),
  })).ok)
  assert.ok(confirmationConfigured, 'confirmation and sensitive reads are explicit test opt-ins')
  for (const [action, name] of [['cancel',/返回编辑|Return to editing/],['redact',/占位脱敏后发送|Send with placeholders/],['original',/原样发送|Send original/]]) {
    activeSend = action
    console.log('Checking send decision', action)
    await input.fill(action + ' ' + example)
    await send.click()
    await warning.waitFor()
    assert.ok(!(await warning.innerText()).includes(example))
    if (action === 'cancel') {
      await warning.getByRole('button',{name}).click()
      assert.ok((await input.innerText()).includes(example))
    } else {
      const response = page.waitForRequest(req => new URL(req.url()).pathname === '/api/session/prompt')
      await warning.getByRole('button',{name}).click()
      assert.equal((await response).postData().includes(example),action === 'original')
      await page.locator('[data-chat-flow]').getByText(responseText,{exact:true}).nth(action === 'redact' ? 0 : 1).waitFor()
      await page.locator('[data-chat-flow]').getByText(/^Completed in /).nth(action === 'redact' ? 0 : 1).waitFor()
      await input.waitFor()
    }
  }
  assert.ok(!observations.some(row => row.action === 'cancel' && row.original))
  assert.ok(observations.some(row => row.action === 'redact' && row.placeholder))
  assert.ok(!observations.some(row => row.action === 'redact' && row.original))
  assert.ok(observations.some(row => row.action === 'original' && row.original))
  check('DLP masked preview, cancel, redact and send original against local model')
  await page.locator('[data-dsh-host-selector]:visible').first().waitFor()
  check('the populated conversation includes the local Host selector')
  await page.locator('[data-dsh-delivery-menu]:visible').first().click()
  const questionItem = page.getByRole('menuitem', { name: /^(Quick read-only question|快速只读提问)$/ })
  await questionItem.waitFor()
  await page.getByRole('menu').filter({ has: questionItem }).screenshot({ path: join(dir, 'delivery-menu.png'), animations: 'disabled' })
  await questionItem.click()
  const aside = page.getByRole('region').and(page.locator('[data-dsh-session-aside]'))
  const question = aside.getByRole('textbox')
  await aside.getByRole('button', { name: 'Ask', exact: true }).waitFor()
  await aside.screenshot({ path: join(dir, 'readonly-question.png'), animations: 'disabled' })
  await question.fill(asideMarker + ' ' + example)
  await aside.getByRole('button', { name: /^(Ask|提问)$/ }).click()
  await aside.getByRole('alert').filter({ hasText: /Privacy checks found sensitive text|隐私检查发现敏感内容/ }).waitFor()
  assert.equal(asideRequests.length, 0, 'the Host must review the aside before invoking the provider')
  await question.fill(asideMarker)
  await aside.getByRole('checkbox').check()
  await aside.getByRole('button', { name: /^(Ask|提问)$/ }).click()
  await aside.getByText(responseText, { exact: true }).waitFor()
  assert.deepEqual(asideRequests, [{ hasOriginal: false }])
  await aside.getByRole('button', { name: /^(Close|关闭)$/ }).click()
  check('sensitive BTW withheld before provider dispatch; edited question sent without prior private context')
  const localPolicy = await page.evaluate(async id => {
    const headers = {'x-dsh-privacy-shield': '1', 'content-type': 'application/json'}
    const saved = await fetch('/api/dsh-privacy-shield/config', { method:'PUT', headers,
      body: JSON.stringify({dlp:{ bypassForLoopbackModels:true }}) })
    if (!saved.ok) throw new Error('Could not enable the local model exemption')
    const res = await fetch('/api/dsh-privacy-shield/send-policy?sessionId=' + encodeURIComponent(id), {headers})
    if (!res.ok) throw new Error('Local model policy lookup failed')
    return res.json()
  }, sessionId)
  assert.equal(localPolicy.loopback,true)
  assert.equal(localPolicy.dlp.bypassForLoopbackModels,true)
  activeSend = 'loopback'
  await input.fill('loopback ' + example)
  const delivered = page.waitForRequest(req => new URL(req.url()).pathname === '/api/session/prompt')
  await send.click()
  assert.ok((await delivered).postData().includes(example))
  await page.getByRole('status').filter({hasText:'Local model selected. Sensitive information check bypassed.'}).waitFor()
  assert.equal(await warning.count(),0)
  check('explicit local provider exemption bypasses DLP and displays notice')
  const flow = page.locator('[data-chat-flow]')
  await flow.getByText(responseText,{exact:true}).nth(2).waitFor()
  await flow.getByText(/^Completed in /).nth(2).waitFor()
  activeSend = undefined
  const responseToQuote = flow.getByText(responseText, { exact: true }).nth(2)
  const quoteAction = page.getByRole('button', { name: 'Ask about selection', exact: true })
  async function selectResponseText() {
    await responseToQuote.scrollIntoViewIfNeeded()
    const word = await responseToQuote.evaluate(element => {
      const textNode = document.createTreeWalker(element, NodeFilter.SHOW_TEXT).nextNode()
      const offset = textNode.textContent.indexOf('fixture')
      const range = document.createRange()
      range.setStart(textNode, offset)
      range.setEnd(textNode, offset + 'fixture'.length)
      const rect = range.getBoundingClientRect()
      return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }
    })
    await page.mouse.dblclick(word.x, word.y)
    const selected = await page.evaluate(() => document.getSelection()?.toString().trim())
    assert.ok(selected && responseText.includes(selected), 'select a real word in the assistant answer')
    await quoteAction.click()
    await aside.locator('[data-dsh-aside-quote]').getByText(selected, { exact: true }).waitFor()
    return selected
  }
  const quotedWord = await selectResponseText()
  const quoteQuestion = 'What does this selected word refer to?'
  await question.fill(quoteQuestion)
  const [panelBox, cardBox] = await Promise.all([aside.boundingBox(), input.evaluate(node => {
    const bounds = node.closest('[data-composer-card]').getBoundingClientRect()
    return { x: bounds.x, width: bounds.width }
  })])
  assert.ok(panelBox && Math.abs(panelBox.x - cardBox.x) <= 1 && Math.abs(panelBox.width - cardBox.width) <= 1,
    'the side question should share the native composer width and alignment')
  await page.screenshot({ path: join(dir, 'quoted-aside-in-chat.png'), animations: 'disabled' })
  const [askRequest] = await Promise.all([
    page.waitForRequest(req => new URL(req.url()).pathname === '/api/remote/session-aside'),
    question.press('Enter'),
  ])
  assert.equal(askRequest.postDataJSON().quote, quotedWord)
  assert.equal(askRequest.postDataJSON().question, quoteQuestion)
  await aside.getByText(responseText, { exact: true }).last().waitFor()
  await question.press('Escape')
  await aside.waitFor({ state: 'hidden' })
  await selectResponseText()
  await aside.getByRole('button', { name: 'Remove quote', exact: true }).click()
  assert.equal(await aside.locator('[data-dsh-aside-quote]').count(), 0)
  await question.press('Escape')
  await aside.waitFor({ state: 'hidden' })
  check('selected reply text is explicitly attached, delivered and removable in the aside')
  const promptKeys = new Set()
  for (const [i, allowed] of [false, true, false].entries()) {
    const number = i + 1
    protectedRead = {
      prompt: 'Run protected file read attempt ' + number + '.',
      callId: 'protected-read-' + number,
      done: 'Protected file read attempt ' + number + ' complete.',
      marker: 'temporary-read-proof-' + number,
      requested: false,
    }
    // Reuse the same path in the same session, rotating only the synthetic contents.
    await writeFile(join(workspace, '.env'), 'PROBE=' + protectedRead.marker + '\n')
    await input.fill(protectedRead.prompt)
    await send.click()
    const pending = page.locator('[data-approval-key]').filter({hasText:/protected data|受保护的数据/u})
    await pending.waitFor({timeout:60000})
    const promptKey = await pending.getAttribute('data-approval-key')
    assert.ok(promptKey && !promptKeys.has(promptKey), 'each protected read must receive a fresh native approval request')
    promptKeys.add(promptKey)
    assert.match(await pending.innerText(), /dotenv/u)
    assert.equal(protectedRead.requested,true)
    assert.equal(protectedRead.result,undefined)
    await pending.screenshot({path:join(dir,'protected-read-approval-' + number + '.png')})
    const choice = allowed ? /^(Allow once|允许一次)$/u : /^(Reject|拒绝)$/u
    await pending.getByRole('button',{name:choice}).click()
    await pending.waitFor({state:'hidden'})
    await flow.getByText(protectedRead.done,{exact:true}).waitFor()
    await flow.getByText(/^Completed in /).nth(3 + i).waitFor()
    assert.deepEqual(protectedRead.result,{receivedMarker:allowed,denied:!allowed})
    report.protectedReads.push({attempt:number, decision:allowed ? 'allowed-once' : 'rejected', ...protectedRead.result})
  }
  const protectedAudit = await page.evaluate(async () => {
    const response = await fetch('/api/dsh-privacy-shield/state',{headers:{'x-dsh-privacy-shield':'1'}})
    if (!response.ok) throw Error('Could not read the privacy audit')
    return (await response.json()).recentAudit.filter(row => row.layer === 'path-guard').reverse()
  })
  assert.deepEqual(protectedAudit.map(row => [row.target, row.detailCode, row.action]),
    ['prompted','blocked-by-config','prompted','allowed','prompted','blocked-by-config'].map(action => ['dotenv','sensitive-read',action]))
  check('native protected read rejected, allowed once, then prompted and rejected again')
  const conversationBadge = page.locator('[data-composer-dock] [data-dsh-privacy-dock]:visible')
  const conversationTrigger = conversationBadge.locator('button[aria-haspopup="dialog"]')
  await conversationTrigger.click()
  const conversationOverview = conversationBadge.getByRole('dialog')
  await conversationOverview.getByRole('button', { name: 'Open Privacy & Security' }).click()
  await conversationOverview.waitFor({ state: 'hidden' })
  await panel.waitFor({ state: 'visible' })
  await dialog.getByRole('button', { name: 'General', exact: true }).click()
  await language.click()
  await page.getByRole('menuitem', { name: /中文|Chinese/i }).click()
  await dialog.getByRole('button', { name: '通用', exact: true }).waitFor()
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'hidden' })
  await flow.getByText(protectedRead.done, { exact: true }).waitFor()
  await conversationTrigger.click()
  await conversationBadge.getByRole('dialog').waitFor()
  assert.equal(await activity.evaluate(el => el.open), false)
  await captureOverview('privacy-conversation.png')
  const aboveGap = await conversationBadge.evaluate(el => {
    const panel = el.querySelector('[role="dialog"]').getBoundingClientRect()
    return el.querySelector('button[aria-haspopup="dialog"]').getBoundingClientRect().top - panel.bottom
  })
  assert.ok(aboveGap >= 0, 'the conversation overview opens entirely above the bottom dock')
  await summary.click()
  assert.equal(await activity.evaluate(el => el.open), true)
  await summary.click()
  assert.equal(await activity.evaluate(el => el.open), false)
  await page.keyboard.press('Escape')
  await pop.waitFor({ state: 'hidden' })
  assert.ok(await conversationTrigger.evaluate(el => el === document.activeElement))
  report.conversationOverview = { placement: 'above', gap: aboveGap }
  check('populated conversation bottom dock opens upwards, expands and collapses activity, and returns focus')
  const codeSessionId = await createSessionInWorkspace(page, workspaceId)
  await rpc(page, 'session.selectModel', { sessionId: codeSessionId, provider: 'privacy', model: 'privacy' })
  const warningPolicy = await page.evaluate(async () => (await fetch('/api/dsh-privacy-shield/config', {
    method: 'PUT', headers: { 'x-dsh-privacy-shield': '1', 'content-type': 'application/json' },
    body: JSON.stringify({ dlp: { mode: 'warn-confirm', bypassForLoopbackModels: false } }),
  })).status)
  assert.equal(warningPolicy, 200)
  await input.fill(`${environmentReference}\nExample header: \`${documentationPlaceholder}\``)
  await send.click()
  await flow.getByText(configurationExampleAnswer, { exact: true }).waitFor()
  assert.equal(await warning.count(), 0)
  check('environment reference and documented credential placeholder reach the provider unchanged without approval')
  protectedRead = {
    fileName: 'ordinary-report.txt',
    prompt: 'Read the ordinary report and continue.',
    callId: 'ordinary-report-read',
    done: 'Finished the ordinary report.',
    marker: example,
  }
  await writeFile(join(workspace, protectedRead.fileName), 'Sample value: ' + example + '\nContinue with the next step.\n')
  await input.fill(protectedRead.prompt)
  await send.click()
  await flow.getByText(protectedRead.done, { exact: true }).waitFor()
  assert.equal(await warning.count(), 0)
  assert.equal(await page.locator('[data-approval-key]:visible').count(), 0)
  assert.deepEqual(protectedRead.result, { receivedMarker: false, masked: true, preservedText: true })
  check('tool results are masked before provider dispatch without stopping an ordinary task')
  assert.deepEqual(report.errors,[])
} catch (error) {
  report.failure = error.message
  if (page && !page.isClosed()) {
    report.url = page.url()
    report.actions = await page.evaluate(() => window.__privacyFixtureActions ?? [])
    report.privacySurface = await page.locator('[data-dsh-privacy-dock]').allTextContents()
    report.privacyControls = await page.locator('[data-dsh-privacy-settings] section h3').allTextContents()
    await page.screenshot({path:join(dir,'failure.png')}).catch(() => {})
  }
  throw error
} finally {
  try { if (app) await closeIsolatedElectron(app) } finally {
    server.closeAllConnections(); await new Promise(resolve => server.close(resolve))
    await writeFile(join(dir,'result.json'), JSON.stringify(report,null,2))
    console.log('Privacy surface evidence:', join(dir,'result.json'))
  }
}
