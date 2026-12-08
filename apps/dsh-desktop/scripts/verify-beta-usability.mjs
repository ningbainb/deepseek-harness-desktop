import assert from 'node:assert/strict'
import { createFixtureWorkspace } from './agent-workspace-navigation-fixture.mjs'
import { rpc } from './runtime-rpc-fixture.mjs'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import electronPath from 'electron'
import { _electron as electron } from 'playwright'
import { seedPrimaryRuntimePermissionForTest } from './primary-runtime-permission-fixture.mjs'
import { useChineseFixtureLocale } from './dock-settings-fixture.mjs'
import { closeIsolatedElectron } from './electron-cleanup-fixture.mjs'
import { STAR_PROMPT_VERSION } from '../src/star-prompt.mjs'
import { SIDEBAR_TOOLS_SCRIPT } from '../src/sidebar-tools.mjs'
import { useOriginalPetForTest } from './original-pet-preference-fixture.mjs'
import { installObserverAttribution } from './observer-attribution-fixture.mjs'

const appDir = resolve(import.meta.dirname, '..')
const executable = process.env.DSH_DESKTOP_E2E_EXECUTABLE
const baseline = process.argv.includes('--baseline')
const diagnoseObservers = process.env.DSH_DESKTOP_DIAGNOSE_OBSERVERS === '1'
const observerAttributions = []
const diagnoseStartup = process.argv.includes('--diagnose-startup') || process.env.DSH_DESKTOP_DIAGNOSE_STARTUP === '1'
const startupLaunches = []
const startupCaptures = []
let startupWrite = Promise.resolve()
const output = resolve(process.argv.find(argument => argument.startsWith('--output='))?.slice(9)
  ?? process.env.DSH_DESKTOP_BETA_SCREENSHOTS
  ?? join(tmpdir(), `dsh-beta-usability-${baseline ? 'baseline' : 'candidate'}`))
await mkdir(output, { recursive: true })
const temporary = await mkdtemp(join(tmpdir(), 'dsh-beta-usability-'))
const userData = join(temporary, 'user-data')
const dshHome = join(temporary, 'dsh-home')
const workspacePath = join(temporary, 'workspace')
const chunks = Array.from({ length: 120 }, (_, index) => `片段${String(index + 1).padStart(3, '0')}：流式输出保留完整内容。`)
const paragraph = chunks.join('')
const ending = '\n\n```js\nconst complete = true;\n```\n\nSTREAM-COMPLETE'
let app
let page
let restoreCompanionPreference
let requests = 0
const modelRequests = []
const promptRequests = []
const modelTimeline = []
let failure
let measuredStreamTiming
const server = createServer(async (request, response) => {
  const timing = { id: modelTimeline.length + 1, arrived: performance.now(), chunks: 0, backpressure: 0, maxGapMs: 0 }
  modelTimeline.push(timing)
  response.on('finish', () => { timing.finished = performance.now() })
  response.on('close', () => { timing.closed = performance.now(); timing.writableFinished = response.writableFinished })
  response.on('error', error => { timing.error = { name: error.name, code: error.code } })
  try {
    const body = []
    for await (const chunk of request) body.push(chunk)
    const payload = JSON.parse(Buffer.concat(body).toString('utf8'))
    timing.bodyRead = performance.now()
    const agent = Array.isArray(payload.tools) && payload.tools.length > 0
    timing.agent = agent
    modelRequests.push({ model: payload.model, tools: payload.tools?.length ?? 0, agent })
    if (agent) requests++
    response.writeHead(200, { 'content-type': 'text/event-stream' })
    const send = (content, finishReason = null) => {
      const now = performance.now()
      timing.firstChunk ??= now
      if (timing.lastChunk !== undefined) timing.maxGapMs = Math.max(timing.maxGapMs, now - timing.lastChunk)
      timing.lastChunk = now
      timing.chunks += 1
      if (content === ending) timing.ending = now
      const accepted = response.write(`data: ${JSON.stringify({
      id: 'chatcmpl-beta-usability', object: 'chat.completion.chunk', created: 0,
      model: 'beta-fixture', choices: [{ index: 0, delta: { content }, finish_reason: finishReason }],
      })}\n\n`)
      if (!accepted) timing.backpressure += 1
      return accepted
    }
    for (const content of agent ? [...chunks, ending] : ['Beta usability']) {
      if (response.destroyed) break
      send(content)
      if (agent) await delay(30)
    }
    if (!response.destroyed) {
      send('', 'stop')
      response.end('data: [DONE]\n\n')
      timing.done = performance.now()
    }
  } catch (error) {
    response.destroy(error)
  }
})
await new Promise(resolveListen => server.listen(0, '127.0.0.1', resolveListen))
const port = server.address().port

function startupResource(value) {
  // Keep fixed route groups and paths to application bundles in the receipt.
  const url = URL.parse(value)
  if (url?.protocol !== 'dsh-runtime:' || url.hostname !== 'app') return 'other-origin'
  const path = url.pathname
  if (path === '/') return path
  if (/^\/(?:assets\/[\w.-]+|plugins\/(?:@(?:deepseek-ai|linxin666|ningbainb)\/)?[\w.-]+(?:\/[\w.-]+)*)\.(?:m?js|css|wasm)$/u.test(path)
    && path.length <= 160) return path
  const api = path.match(/^\/api\/(auth|client|models?|session|settings|workspace)(?:\/|$)/u)?.[0]
  return api ?? (path.startsWith('/api/') ? 'runtime-api' : 'runtime-resource')
}

function startupErrorKind(message) {
  const reactCode = message.match(/Minified React error #(\d{1,4})\b/u)?.[1]
  if (reactCode) return `react-${reactCode}`
  const kinds = [
    [ 'client-module-load', /dynamic(?:ally imported)? module|module script|failed to import|required client module|\[dsh-web\]/iu ],
    [ 'content-security-policy', /content security policy|Refused to (?:load|execute|connect)/iu ],
    [ 'renderer-transport', /runtime carrier|duplex|pipe.*(?:closed|disconnected)|transport/iu ],
    [ 'network', /failed to (?:load resource|fetch)|net::ERR_|networkerror/iu ],
    [ 'property-access', /cannot read propert(?:y|ies)|cannot set propert(?:y|ies)/iu ],
    [ 'undefined-reference', /is not defined|is not a function/iu ],
  ]
  return kinds.find(([, pattern]) => pattern.test(message))?.[0] ?? 'other'
}

function watchRuntimeStartup(context) {
  const started = performance.now()
  const receipt = { launch: startupLaunches.length + 1, samples: [], errors: [], responses: [], httpErrors: [], requestFailures: [], dropped: {} }
  startupLaunches.push(receipt)
  const elapsedMs = () => Math.round(performance.now() - started)
  const save = () => {
    startupWrite = startupWrite.then(() => writeFile(join(output, 'startup-diagnostics.json'), JSON.stringify(startupLaunches, null, 2) + '\n'))
      .catch(() => console.error('Beta startup diagnostics could not be saved'))
  }
  const record = (key, limit, data) => {
    if (receipt[key].length < limit) {
      receipt[key].push({ elapsedMs: elapsedMs(), ...data })
      return true
    }
    receipt.dropped[key] = (receipt.dropped[key] ?? 0) + 1
    return false
  }
  const webError = event => {
    const problem = event.error()
    const name = /^(?:Error|TypeError|ReferenceError|SyntaxError|RangeError|AbortError)$/u.test(problem.name) ? problem.name : 'Error'
    const frames = [...(problem.stack ?? '').slice(0, 4096).matchAll(/(dsh-runtime:\/\/app\/[^\s():]{0,300}):(\d{1,6}):(\d{1,6})/gu)]
      .slice(0, 5).map(([, url, line, column]) => ({ resource: startupResource(url), line: Number(line), column: Number(column) }))
    if (record('errors', 40, { channel: 'weberror', name, kind: startupErrorKind(problem.message.slice(0, 2000)), frames })) save()
  }
  const consoleMessage = message => {
    const level = message.type()
    if (level !== 'error' && level !== 'warning') return
    const { url, lineNumber, columnNumber } = message.location()
    record('errors', 40, { channel: 'console', level, kind: startupErrorKind(message.text().slice(0, 2000)),
      resource: startupResource(url), line: lineNumber, column: columnNumber })
  }
  const receivedResponse = response => {
    const resource = startupResource(response.url())
    const status = response.status()
    if (status >= 400) record('httpErrors', 30, { resource, status })
    else if (resource !== 'other-origin') record('responses', 120, { resource, status })
  }
  const requestFailed = request => {
    const failure = request.failure()?.errorText ?? ''
    record('requestFailures', 30, { resource: startupResource(request.url()),
      code: /^net::ERR_[A-Z_0-9]{1,70}$/u.test(failure) ? failure : 'other' })
  }
  const handlers = { weberror: webError, console: consoleMessage, response: receivedResponse, requestfailed: requestFailed }
  for (const [event, listener] of Object.entries(handlers)) context.on(event, listener)

  function sample(stage, page) {
    const at = elapsedMs()
    const deadline = new AbortController()
    const observed = page?.evaluate(() => {
      const state = selector => {
        const element = document.querySelector(selector)
        if (!element) return null
        const { width, height } = element.getBoundingClientRect()
        const { display, visibility, opacity } = getComputedStyle(element)
        return { children: element.childElementCount, width, height, display, visibility, opacity }
      }
      const runtimeDocument = location.protocol === 'dsh-runtime:' && location.hostname === 'app'
      return { runtimeDocument, readyState: document.readyState, bodyChildren: document.body?.childElementCount ?? 0,
        mainPreload: Boolean(globalThis.dshDesktop), transportPreload: Boolean(globalThis.dshDesktopTransport),
        bridgeInstalled: Boolean(globalThis.__DSH_TRANSPORT__), boot: state('[data-dsh-boot]'), root: state('#root'),
        frame: state('[data-dsh-frame]'), sidebar: state('[data-pane="sidebar"]'), nativeSidebar: state('[class*="sidebarCol"]'),
        dialog: state('[role="dialog"], dialog[open]') }
    })
    const expired = delay(2_000, null, { signal: deadline.signal, ref: false }).catch(() => null)
    startupCaptures.push(Promise.race([observed, expired]).catch(() => null).then(dom => {
      deadline.abort()
      receipt.samples.push({ stage, elapsedMs: at, dom: dom ?? null })
      save()
    }))
  }
  let checkpoints = []
  return {
    sample,
    runtimeReached(page) {
      sample('runtime-url', page)
      checkpoints = [5_000, 30_000, 120_000].map(ms => setTimeout(() => sample(`runtime-url-plus-${ms}ms`, page), ms).unref())
    },
    finish(stage, page) {
      for (const checkpoint of checkpoints) clearTimeout(checkpoint)
      for (const [event, listener] of Object.entries(handlers)) context.off(event, listener)
      sample(stage, page)
    },
  }
}

async function launch() {
  app = await electron.launch({ executablePath: executable ?? electronPath, timeout: 600_000,
    args: executable ? [] : [join(appDir, 'src', 'main.mjs')], cwd: appDir,
    env: { ...process.env, NODE_ENV: 'test', DSH_DESKTOP_USER_DATA: userData,
      DSH_HOME: dshHome, DSH_AGENTS_HOME: join(temporary, 'agents'),
      DSH_DESKTOP_DISABLE_UPDATES: '1', DSH_DESKTOP_VERIFY_UPDATER: '0',
      DSH_DESKTOP_DISABLE_PROTOCOL_REGISTRATION: '1', DSH_BETA_FIXTURE_KEY: 'synthetic-test-key' } })
  const startup = diagnoseStartup ? watchRuntimeStartup(app.context()) : undefined
  let startupPage
  let startupStage = 'first-window'
  try {
    if (diagnoseObservers) await app.context().addInitScript(installObserverAttribution)
    await useChineseFixtureLocale(app)
    // Profile/package discovery can precede the first native window on a cold HDD.
    page = startupPage = await app.firstWindow({ timeout: 600_000 })
    startup?.sample('first-window', page)
    page.setDefaultTimeout(60_000)
    startupStage = 'runtime-url'
    await page.waitForURL(/^dsh-runtime:\/\/app\//u, { timeout: 600_000 })
    // Electron may create/load its first document before launch resolves. Reload
    // only in explicit diagnostic mode so all renderer observers have provenance.
    if (diagnoseObservers) await page.reload({ waitUntil: 'domcontentloaded', timeout: 600_000 })
    startup?.runtimeReached(page)
    startupStage = 'sidebar'
    await page.locator('[data-pane="sidebar"]').waitFor({ state: 'visible', timeout: 600_000 })
    startupStage = 'sidebar-visible'
  } finally {
    startup?.finish(startupStage, startupPage)
  }
  const expand = page.getByRole('button', { name: /^(打开侧边栏|Open sidebar)$/u })
  if (await expand.count()) await expand.click()
  await page.locator('[data-row-key^="workspace:"]').first().waitFor({ state: 'visible', timeout: 600_000 })
  await page.waitForTimeout(1500)
}

async function captureObserverAttribution(stage) {
  if (!diagnoseObservers || !page || page.isClosed()) return
  const attribution = await page.evaluate(() => globalThis.betaObserverAttribution?.snapshot())
  observerAttributions.push({ stage, document: page.url(), diagnosticReload: true, attribution })
  await writeFile(join(output, 'observer-attribution.json'), JSON.stringify(observerAttributions, null, 2) + '\n')
  console.log('Beta observer attribution', JSON.stringify({ stage, attribution }))
}

async function recordFrame(label) {
  const geometry = await page.evaluate(() => [...document.querySelectorAll('#root, [data-dsh-frame], [data-pane="conversation"]')].map(element => ({
    class: element.className, rect: element.getBoundingClientRect().toJSON(), scrollLeft: element.scrollLeft,
    scrollWidth: element.scrollWidth, grid: getComputedStyle(element).gridTemplateColumns, overflow: getComputedStyle(element).overflow,
  })))
  await writeFile(join(output, `frame-${label}.json`), JSON.stringify(geometry, null, 2))
}

async function createSession(group) {
  const workspaceId = (await group.getAttribute('data-row-key')).slice('workspace:'.length)
  await group.hover()
  const [created] = await Promise.all([
    page.waitForResponse(response => new URL(response.url()).pathname === '/api/session/create'
      && response.request().postDataJSON()?.payload?.args?.request?.workspaceId === workspaceId),
    group.locator('button').last().click(),
  ])
  const envelope = await created.json()
  assert.equal(envelope.result?.ok, true)
  const sessionId = envelope.result.value.sessionId
  await page.locator(`[data-row-key="session:${sessionId}"][aria-selected="true"]`).waitFor()
  return sessionId
}

async function resizeWindow(size) {
  const actual = await app.evaluate(({ BrowserWindow }, size) => {
    const main = BrowserWindow.getAllWindows().find(window => window.webContents.getURL().startsWith('dsh-runtime://app/'))
    main.setContentSize(size.width, size.height)
    const [width, height] = main.getContentSize()
    return { width, height }
  }, size)
  await page.waitForFunction(size => innerWidth === size.width && innerHeight === size.height, actual)
  await page.waitForTimeout(500)
  const expand = page.getByRole('button', { name: /^(打开侧边栏|Open sidebar)$/u })
  if (await expand.count()) await expand.click()
  await page.locator('[data-row-key^="session:"][aria-selected="true"]').waitFor({ state: 'visible' })
  await page.waitForFunction(() => [
    '[data-dsh-workspace-region]',
    '[data-row-key^="session:"][aria-selected="true"]',
    '[data-dsh-tools-toggle]',
    '[data-dsh-extension-dock-entry] button',
    '[data-slot="sidebar.settings"] button',
  ].every(selector => {
    const element = document.querySelector(selector)
    return element && element.getBoundingClientRect().width > 0 && element.getBoundingClientRect().height > 0
  }))
  await page.waitForTimeout(500)
  if (await expand.count()) await expand.click()
  await page.locator('[data-row-key^="session:"][aria-selected="true"]').waitFor({ state: 'visible' })
}

async function verifyContextHover(label) {
  const meter = page.locator('button[aria-haspopup="dialog"]').filter({ has: page.locator('svg[viewBox="0 0 14 14"]') })
  await meter.waitFor({ state: 'visible' })
  const initial = await meter.boundingBox()
  await meter.evaluate(button => {
    const dock = button.closest('[data-composer-dock]') ?? button.parentElement
    const identities = new WeakMap(), records = []
    let identity = 0, pointer
    const identify = node => {
      if (!node || typeof node !== 'object') return null
      if (!identities.has(node)) identities.set(node, ++identity)
      return identities.get(node)
    }
    const save = record => { records.push({ at: performance.now(), ...record }); if (records.length > 160) records.shift() }
    const sample = () => {
      const current = dock.querySelector('button[aria-haspopup="dialog"]:has(svg[viewBox="0 0 14 14"])')
      const tooltip = current && [...current.ownerDocument.querySelectorAll('[role="tooltip"]')]
        .find(element => element.textContent?.trim() === current.getAttribute('aria-label'))
      const hint = dock.querySelector('[data-dsh-prompt-shortcut]')
      const style = tooltip && getComputedStyle(tooltip)
      const hit = pointer && document.elementFromPoint(pointer.x, pointer.y)
      const record = { kind: 'sample', anchor: identify(current), originalAnchor: identify(button),
        originalConnected: button.isConnected, dock: identify(dock), dockConnected: dock.isConnected,
        currentDock: identify(document.querySelector('[data-conversation-session][data-phase="active"] [data-composer-dock]')),
        rect: current?.getBoundingClientRect().toJSON(),
        tooltip: identify(tooltip), tooltipRect: tooltip?.getBoundingClientRect().toJSON(),
        visibility: style?.visibility, opacity: style?.opacity, display: style?.display,
        animations: tooltip?.getAnimations().map(animation => ({ state: animation.playState, time: animation.currentTime })),
        inlineStyle: tooltip?.getAttribute('style'),
        hovered: current?.matches(':hover'), expanded: current?.getAttribute('aria-expanded'),
        pointer, hit: identify(hit), hitTag: hit?.tagName, hitClass: hit?.className,
        hintRect: hint?.getBoundingClientRect().toJSON(), hintDisplay: hint && getComputedStyle(hint).display,
        hidden: document.hidden, focused: document.hasFocus() }
      save(record)
      return record
    }
    const onEvent = event => {
      if ('clientX' in event) pointer = { x: event.clientX, y: event.clientY }
      if ((event.target instanceof Node && dock.contains(event.target))
        || (event.relatedTarget instanceof Node && dock.contains(event.relatedTarget))) save({ kind: event.type,
        target: identify(event.target), related: identify(event.relatedTarget), pointer })
    }
    const eventTypes = ['pointermove', 'pointerover', 'pointerout', 'mouseover', 'mouseout', 'focusin', 'focusout']
    for (const type of eventTypes) document.addEventListener(type, onEvent, true)
    const observer = new MutationObserver(mutations => {
      for (const mutation of mutations.slice(0, 8)) save({ kind: 'mutation', type: mutation.type,
        target: identify(mutation.target), attribute: mutation.attributeName,
        added: [...mutation.addedNodes].slice(0, 4).map(identify), removed: [...mutation.removedNodes].slice(0, 4).map(identify) })
    })
    observer.observe(dock, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'style'] })
    globalThis.betaContextHoverDiagnostic = { sample, dispose() {
      observer.disconnect()
      for (const type of eventTypes) document.removeEventListener(type, onEvent, true)
      return records
    } }
    sample()
  })
  const samples = []
  try {
  await meter.hover()
  await page.waitForTimeout(500)
  for (let index = 0; index < 25; index++) {
    const sample = await meter.evaluate(button => {
      const tooltip = [...button.ownerDocument.querySelectorAll('[role="tooltip"]')]
        .find(element => element.textContent?.trim() === button.getAttribute('aria-label'))
      const rect = button.getBoundingClientRect()
      const style = tooltip && getComputedStyle(tooltip)
      return { left: rect.left, top: rect.top, visible: Boolean(tooltip && style.visibility === 'visible' && Number(style.opacity) === 1),
        scroll: button.closest('[data-conversation-scroll]').scrollTop,
        observation: globalThis.betaContextHoverDiagnostic?.sample() }
    })
    if (!sample.visible || Math.abs(sample.top - initial.y) > 1 || Math.abs(sample.left - initial.x) > 1) {
      try {
      const diagnostic = await meter.evaluate(button => {
        const tooltip = [...button.ownerDocument.querySelectorAll('[role="tooltip"]')]
          .find(element => element.textContent?.trim() === button.getAttribute('aria-label'))
        const describe = element => {
          const style = getComputedStyle(element)
          return { tag: element.tagName, className: element.className, slot: element.getAttribute('data-slot'),
            rect: element.getBoundingClientRect().toJSON(), visibility: style.visibility, opacity: style.opacity,
            position: style.position, transform: style.transform, filter: style.filter,
            backdropFilter: style.backdropFilter, overflow: style.overflow, pointerEvents: style.pointerEvents,
            hovered: element.matches(':hover') }
        }
        const ancestors = []
        for (let element = button; element; element = element.parentElement) ancestors.push(describe(element))
        const rect = button.getBoundingClientRect()
        const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)
        return { trigger: button.outerHTML, tooltip: tooltip?.outerHTML, tooltipStyle: tooltip && describe(tooltip),
          ancestors, hit: hit?.outerHTML.slice(0, 4000),
          dock: button.closest('[data-composer-dock]')?.outerHTML.slice(0, 24000),
          viewport: { width: innerWidth, height: innerHeight, dpr: devicePixelRatio } }
      })
      await writeFile(join(output, `context-hover-failure-${label}.json`), JSON.stringify({ label, initial, samples, sample, diagnostic }, null, 2) + '\n')
      } catch (diagnosticError) { console.error('Context hover failure capture failed:', diagnosticError.message) }
    }
    assert.equal(sample.visible, true, `${label}: tooltip must stay visible without blinking`)
    assert.ok(Math.abs(sample.left - initial.x) <= 1, `${label}: context trigger must not move horizontally: ${JSON.stringify(sample)}`)
    assert.ok(Math.abs(sample.top - initial.y) <= 1, `${label}: context trigger must not jump: ${JSON.stringify(sample)}`)
    samples.push(sample)
    await page.waitForTimeout(100)
  }
  await meter.click()
  assert.equal(await meter.getAttribute('aria-expanded'), 'true')
  await page.keyboard.press('Escape')
  assert.equal(await meter.getAttribute('aria-expanded'), 'false')
  await page.mouse.move(400, 100)
  return { label, samples }
  } finally {
    try {
      const records = await page.evaluate(() => {
        const records = globalThis.betaContextHoverDiagnostic?.dispose()
        delete globalThis.betaContextHoverDiagnostic
        return records
      })
      await writeFile(join(output, `context-hover-trace-${label}.json`), JSON.stringify({ label, initial, samples, records }, null, 2) + '\n')
    } catch (diagnosticError) { console.error('Context hover trace capture failed:', diagnosticError.message) }
  }
}

async function switchFixtureSkin(active, sessionId) {
  await page.evaluate(async active => {
    const response = await fetch('/api/skin-center/v2/active', { method: 'POST',
      headers: { 'content-type': 'application/json' }, body: JSON.stringify({ active }) })
    if (!response.ok) throw new Error('fixture skin selection failed')
  }, active)
  await page.reload()
  await page.locator('[data-pane="sidebar"]').waitFor({ state: 'visible' })
  const expand = page.getByRole('button', { name: /^(打开侧边栏|Open sidebar)$/u })
  if (await expand.count()) await expand.click()
  await page.locator(`[data-row-key="session:${sessionId}"]`).click()
  await page.getByText('STREAM-COMPLETE', { exact: true }).waitFor()
}

try {
  await Promise.all([userData, dshHome, workspacePath, join(temporary, 'documents')].map(path => mkdir(path, { recursive: true })))
  await seedPrimaryRuntimePermissionForTest({ userData })
  await writeFile(join(userData, 'star-prompt-state.json'), JSON.stringify({ schemaVersion: 1, shownVersions: [STAR_PROMPT_VERSION] }))
  await writeFile(join(dshHome, 'cordis.patch.yml'), `- id: workspace-controller\n  config:\n    documentsDirectory: ${JSON.stringify(join(temporary, 'documents'))}\n`)
  await writeFile(join(dshHome, 'settings.yaml'), JSON.stringify({
    'ui-onboarding': { welcomeNoticeVersion: '2026-08-13.1' },
    'llm-pi-ai': { providers: { 'beta-fixture': { displayName: 'Beta Fixture',
      apiKeyEnv: 'DSH_BETA_FIXTURE_KEY', api: 'openai-completions', baseURL: `http://127.0.0.1:${port}/v1`,
      models: [{ id: 'beta-fixture', name: 'Beta Fixture', contextWindow: 100_000, maxTokens: 8000 }] } } },
  }))
  await launch()
  restoreCompanionPreference = await useOriginalPetForTest(page)
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  page.on('request', request => {
    if (new URL(request.url()).pathname === '/api/session/prompt') {
      promptRequests.push(request.postDataJSON()?.payload?.args?.request?.sessionId)
    }
  })
  await writeFile(join(output, 'sidebar-dom.html'), await page.locator('[data-pane="sidebar"]').evaluate(element => element.outerHTML))
  await page.screenshot({ path: join(output, 'initial.png') })
  const workspaceId = await createFixtureWorkspace(page, workspacePath)
  const group = page.locator(`[role="treeitem"][data-row-key="workspace:${workspaceId}"]`)
  await group.waitFor({ state: 'visible' })
  const sessionId = await createSession(group)
  const selectedModel = await rpc(page, 'session.selectModel', { sessionId, provider: 'beta-fixture', model: 'beta-fixture' })
  assert.equal(selectedModel.selected.provider, 'beta-fixture')
  assert.equal(selectedModel.selected.model, 'beta-fixture')
  const pet = page.locator('[data-dsh-pet-root] [role="button"]').first()
  await pet.waitFor({ state: 'visible' })
  const petBounds = await pet.boundingBox()
  const petTarget = await page.evaluate(() => ({ x: innerWidth - 90, y: 240 }))
  await page.mouse.move(petBounds.x + petBounds.width / 2, petBounds.y + petBounds.height / 2)
  await page.mouse.down()
  await page.mouse.move(petTarget.x, petTarget.y, { steps: 8 })
  await page.mouse.up()
  await page.waitForTimeout(500)
  assert.ok((await pet.boundingBox()).y + petBounds.height < 400, 'isolated streaming fixture keeps the movable pet away from the composer')
  await page.evaluate(() => {
    const originalQuery = document.querySelector
    const samples = [], queryOrigins = new Map()
    const frameGaps = [], longFrames = [], longTasks = [], visibilityEvents = [], performanceObservationErrors = []
    const supportedPerformanceEntries = PerformanceObserver.supportedEntryTypes ?? []
    const collectPerformanceEntry = entry => {
      const target = entry.entryType === 'long-animation-frame' ? longFrames : longTasks
      target.push({ startTime: entry.startTime, duration: entry.duration, blockingDuration: entry.blockingDuration,
        renderStart: entry.renderStart, styleAndLayoutStart: entry.styleAndLayoutStart,
        scripts: entry.scripts?.slice(0, 8).map(script => ({ invoker: script.invoker, invokerType: script.invokerType,
          sourceURL: script.sourceURL, sourceFunctionName: script.sourceFunctionName, duration: script.duration,
          forcedStyleAndLayoutDuration: script.forcedStyleAndLayoutDuration, pauseDuration: script.pauseDuration })) })
      if (target.length > 24) target.shift()
    }
    const timingObservers = []
    for (const type of ['long-animation-frame', 'longtask']) if (supportedPerformanceEntries.includes(type)) {
      let timingObserver
      try {
        timingObserver = new PerformanceObserver(list => list.getEntries().forEach(collectPerformanceEntry))
        timingObserver.observe({ type })
        timingObservers.push(timingObserver)
      } catch (error) {
        timingObserver?.disconnect()
        performanceObservationErrors.push({ type, name: error.name, message: error.message })
      }
    }
    const recordVisibility = event => {
      visibilityEvents.push({ at: performance.now(), type: event.type, hidden: document.hidden, focused: document.hasFocus() })
      if (visibilityEvents.length > 24) visibilityEvents.shift()
    }
    document.addEventListener('visibilitychange', recordVisibility)
    window.addEventListener('focus', recordVisibility)
    window.addEventListener('blur', recordVisibility)
    let frame, previous, disposed = false, shimQueries = 0, partial = false, textUpdates = 0
    document.querySelector = function(selector) {
      if (selector === '[data-pane="sidebar"], [class*="sidebarCol"]') {
        shimQueries++
        const origin = new Error().stack.split('\n').slice(2, 4).join('\n')
        queryOrigins.set(origin, (queryOrigins.get(origin) ?? 0) + 1)
      }
      return originalQuery.call(this, selector)
    }
    const flow = originalQuery.call(document, '[data-pane="conversation"]')
    const observer = new MutationObserver(() => {
      textUpdates++
      const text = flow.textContent ?? ''
      if (text.includes('片段001') && !text.includes('STREAM-COMPLETE')) partial = true
    })
    observer.observe(flow, { childList: true, characterData: true, subtree: true })
    const tick = now => {
      if (previous !== undefined) {
        const duration = now - previous
        samples.push(duration)
        if (duration > 50) {
          frameGaps.push({ startTime: previous, duration, hidden: document.hidden, focused: document.hasFocus() })
          frameGaps.sort((left, right) => right.duration - left.duration)
          if (frameGaps.length > 12) frameGaps.pop()
        }
      }
      previous = now; frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    const dispose = () => {
      if (disposed) return
      disposed = true
      cancelAnimationFrame(frame)
      observer.disconnect()
      for (const timingObserver of timingObservers) {
        timingObserver.takeRecords().forEach(collectPerformanceEntry)
        timingObserver.disconnect()
      }
      document.removeEventListener('visibilitychange', recordVisibility)
      window.removeEventListener('focus', recordVisibility)
      window.removeEventListener('blur', recordVisibility)
      document.querySelector = originalQuery
    }
    window.betaPerformance = { dispose, stop() {
      dispose()
      const sorted = [...samples].sort((left, right) => left - right)
      return { shimQueries, queryOrigins: Object.fromEntries(queryOrigins), partial, textUpdates, frames: samples.length,
        frameP50Ms: sorted[Math.floor(sorted.length * 0.5)], frameP95Ms: sorted[Math.floor(sorted.length * 0.95)],
        maxFrameMs: Math.max(...samples), timeOrigin: performance.timeOrigin,
        supportedPerformanceEntries, performanceObservationErrors, frameGaps, longFrames, longTasks, visibilityEvents }
    } }
  })
  const composer = page.locator('[data-composer-card] [data-composer-input][contenteditable="true"]').first()
  await page.locator(`[data-row-key="session:${sessionId}"]`).click()
  await page.locator(`[data-row-key="session:${sessionId}"][aria-selected="true"]`).waitFor()
  await page.locator('[data-composer-card]').getByText('Beta Fixture', { exact: true }).waitFor()
  await recordFrame('before-fill')
  await composer.fill('请逐段返回测试内容，不执行工具。')
  await recordFrame('after-fill')
  const prompted = page.waitForRequest(request => new URL(request.url()).pathname === '/api/session/prompt')
  await page.getByRole('button', { name: '发送消息', exact: true }).click()
  assert.equal((await prompted).postDataJSON()?.payload?.args?.request?.sessionId, sessionId,
    'the composer sends to the selected workspace session')
  await page.getByText('STREAM-COMPLETE', { exact: true }).waitFor({ state: 'visible', timeout: 90_000 })
  const performance = await page.evaluate(() => window.betaPerformance.stop())
  await captureObserverAttribution('stream-complete')
  const columns = await page.locator('[data-pane], [class*="sidebarCol"], [class*="centerCol"], [class*="detailsCol"]')
    .evaluateAll(elements => elements.map(element => ({ pane: element.getAttribute('data-pane'), className: element.className })))
  await writeFile(join(output, 'performance.json'), JSON.stringify({ performance, columns }, null, 2) + '\n')
  const rendered = await page.locator('[data-chat-flow] p').evaluateAll(elements =>
    elements.find(element => element.textContent?.startsWith('片段001'))?.textContent)
  assert.equal(rendered, paragraph, 'streamed Chinese text must be complete and ordered')
  assert.equal(await page.locator('[data-chat-flow] code').last().textContent(), 'const complete = true;')
  assert.equal(performance.partial, true, 'output must appear progressively, not only at completion')
  assert.ok(requests >= 1, 'real local provider must receive the prompt')
  assert.deepEqual(errors, [])
  await recordFrame('before-screenshot')
  await page.screenshot({ path: join(output, 'stream-complete.png') })
  await recordFrame('after-screenshot')
  const skin = JSON.parse(await readFile(join(dshHome, 'skin-center-active.json'), 'utf8'))
  const layouts = []
  if (!baseline) {
    assert.equal(skin.active, null)
    assert.equal(skin.initialized, true)
    assert.equal(await page.locator('canvas[data-dsh-particle-theme]').count(), 0)
    assert.equal(await page.locator('html[data-dsh-skin]').count(), 0)
    assert.equal(await page.locator('link[href*="/skins/"][rel="stylesheet"], [data-skin-chrome="titlebar"]').count(), 0)
    assert.equal(await page.locator('body[data-dsh-skin-center]').count(), 1)
    assert.ok(performance.shimQueries < 20, `stream must not repeatedly sweep sidebar: ${performance.shimQueries}`)
    measuredStreamTiming = { p95Ms: performance.frameP95Ms, limitMs: 35 }
    const toggle = page.locator('[data-dsh-tools-toggle]')
    const dockEntry = page.locator('[data-dsh-extension-dock-entry] button')
    assert.equal(await dockEntry.count(), 1)
    assert.equal(await page.locator('[data-dsh-dock-entry]').count(), 0, 'only the lower Dock entry remains')
    assert.equal(await page.locator('[data-dsh-usage-foot-card] button[data-dsh-part="foot-card-main"]').count(), 1)
    assert.equal(await page.locator('[data-dsh-balance-entry]').count(), 0, 'Today spending is the only sidebar usage entry')
    assert.equal(await toggle.count(), 1)
    assert.equal(await toggle.getAttribute('aria-expanded'), 'false')
    for (const size of [{ width: 1280, height: 800 }, { width: 1024, height: 720 }, { width: 880, height: 600 }]) {
      await resizeWindow(size)
      await writeFile(join(output, `sidebar-${size.width}.html`), await page.locator('[data-pane="sidebar"]').evaluate(element => element.outerHTML))
      await page.locator('[data-dsh-workspace-region]').waitFor({ state: 'visible' })
      await page.locator('[data-row-key^="session:"][aria-selected="true"]').waitFor({ state: 'visible' })
      const geometry = await page.evaluate(() => {
        const workspace = document.querySelector('[data-dsh-workspace-region]').getBoundingClientRect()
        const selected = document.querySelector('[data-row-key^="session:"][aria-selected="true"]').getBoundingClientRect()
        const controls = ['[data-dsh-tools-toggle]', '[data-dsh-extension-dock-entry] button', '[data-slot="sidebar.settings"] button']
          .map(selector => document.querySelector(selector).getBoundingClientRect())
        return { workspaceHeight: workspace.height, sessionVisible: selected.height > 0 && selected.top >= 0 && selected.bottom <= innerHeight && selected.left >= 0 && selected.right <= innerWidth,
          controlsVisible: controls.every(bounds => bounds.width > 0 && bounds.height > 0 && bounds.top >= 0 && bounds.bottom <= innerHeight && bounds.left >= 0 && bounds.right <= innerWidth),
          selected: selected.toJSON(), controls: controls.map(bounds => bounds.toJSON()),
          viewport: { width: innerWidth, height: innerHeight, scrollX, scrollY, dpr: devicePixelRatio,
            visualWidth: visualViewport.width, visualHeight: visualViewport.height, visualScale: visualViewport.scale },
          sidebar: document.querySelector('[data-pane="sidebar"]').getBoundingClientRect().toJSON(),
          containers: [...document.querySelectorAll('#root, [data-dsh-frame], [data-pane="conversation"]')].map(element => ({
            class: element.className, rect: element.getBoundingClientRect().toJSON(), scrollLeft: element.scrollLeft,
            scrollWidth: element.scrollWidth, grid: getComputedStyle(element).gridTemplateColumns, overflow: getComputedStyle(element).overflow,
          })),
          hiddenTools: [...document.querySelectorAll('[data-dsh-collapsible-tool]')].every(tool => getComputedStyle(tool).display === 'none') }
      })
      await writeFile(join(output, `layout-${size.width}.json`), JSON.stringify(geometry, null, 2))
      assert.ok(geometry.workspaceHeight >= 120, JSON.stringify({ size, geometry }))
      assert.equal(geometry.sessionVisible, true, JSON.stringify(geometry))
      assert.equal(geometry.controlsVisible, true, JSON.stringify(geometry))
      assert.equal(geometry.hiddenTools, true)
      layouts.push({ size, ...geometry })
      await page.screenshot({ path: join(output, `collapsed-${size.width}.png`) })
    }
    await resizeWindow({ width: 1024, height: 720 })
    await toggle.focus()
    await page.keyboard.press('Enter')
    assert.equal(await toggle.getAttribute('aria-expanded'), 'true')
    await page.getByRole('button', { name: '插件', exact: true }).waitFor({ state: 'visible' })
    await page.getByRole('button', { name: '技能中心', exact: true }).waitFor({ state: 'visible' })
    assert.ok((await page.locator('[data-dsh-workspace-region]').boundingBox()).height >= 120)
    await page.screenshot({ path: join(output, 'expanded.png') })
    await page.evaluate(() => {
      window.betaNativeButtons = [...document.querySelectorAll('[data-dsh-collapsible-tool] button')]
    })
    await page.evaluate(SIDEBAR_TOOLS_SCRIPT)
    await page.evaluate(SIDEBAR_TOOLS_SCRIPT)
    assert.equal(await toggle.count(), 1)
    assert.equal(await page.evaluate(() => window.betaNativeButtons.every(button => button.isConnected)), true)
    await toggle.focus()
    await page.keyboard.press('Space')
    assert.equal(await toggle.getAttribute('aria-expanded'), 'false')
    const alternateSession = await createSession(group)
    assert.notEqual(alternateSession, sessionId)
    assert.equal(await page.getByText('STREAM-COMPLETE', { exact: true }).count(), 0)
    await page.locator(`[data-row-key="session:${sessionId}"]`).click()
    await page.getByText('STREAM-COMPLETE', { exact: true }).waitFor()
    assert.equal(await page.locator('[data-chat-flow] p').evaluateAll(elements =>
      elements.find(element => element.textContent?.startsWith('片段001'))?.textContent), paragraph)
    const feedback = [await verifyContextHover('official')]
    await switchFixtureSkin('blue-fantasy', sessionId)
    feedback.push(await verifyContextHover('blue-fantasy'))
    await writeFile(join(output, 'context-hover.json'), JSON.stringify(feedback, null, 2) + '\n')
    await page.getByRole('button', { name: '账号菜单', exact: true }).click()
    await page.getByRole('menuitem', { name: /^设置/u }).click()
    const settingsDialog = page.locator('[role="dialog"].dsh-desktop-settings-window:visible').last()
    await settingsDialog.waitFor()
    await settingsDialog.getByRole('button', { name: '深色', exact: true }).click()
    await page.waitForFunction(() => document.body.hasAttribute('data-ds-dark-theme'))
    await page.keyboard.press('Escape')
    await settingsDialog.waitFor({ state: 'hidden' })
    await dockEntry.click()
    const dockDeadline = Date.now() + 60_000
    let dock
    while (!dock && Date.now() < dockDeadline) {
      dock = app.windows().find(window => window.url().includes('extensions.html'))
      if (!dock) await delay(100)
    }
    assert.ok(dock, 'Dock must remain available with tools collapsed')
    await dock.locator('#plugins-hub-tab').waitFor({ state: 'visible' })
    await dock.waitForFunction(() => document.documentElement.dataset.dshDesktopTheme === 'dark')
    const dockColors = await dock.evaluate(() => {
      const style = getComputedStyle(document.body)
      const luminance = color => color.match(/\d+/gu).slice(0, 3).map(channel => Number(channel) / 255)
        .map(channel => channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4)
        .reduce((sum, channel, index) => sum + channel * [0.2126, 0.7152, 0.0722][index], 0)
      const background = luminance(style.backgroundColor), foreground = luminance(style.color)
      return { background: style.backgroundColor, foreground: style.color,
        contrast: (Math.max(background, foreground) + 0.05) / (Math.min(background, foreground) + 0.05) }
    })
    assert.ok(dockColors.contrast >= 4.5, JSON.stringify(dockColors))
    await dock.screenshot({ path: join(output, 'dock-dark.png') })
    await writeFile(join(output, 'feedback.json'), JSON.stringify({ feedback, dockColors }, null, 2) + '\n')
    await dock.close()
    await switchFixtureSkin(null, sessionId)
    await toggle.click()
    assert.equal(await toggle.getAttribute('aria-expanded'), 'true')
    await closeIsolatedElectron(app)
    app = undefined
    await launch()
    assert.equal(await page.locator('[data-dsh-tools-toggle]').getAttribute('aria-expanded'), 'true')
    assert.equal(await page.locator('canvas[data-dsh-particle-theme]').count(), 0)
    assert.equal(await page.locator('html[data-dsh-skin]').count(), 0)
    assert.equal(await page.locator('link[href*="/skins/"][rel="stylesheet"], [data-skin-chrome="titlebar"]').count(), 0)
    assert.equal(await page.locator('body[data-dsh-skin-center]').count(), 1)
    assert.equal(await page.locator('[data-dsh-tools-toggle]').count(), 1)
    assert.equal(await page.locator('[data-dsh-extension-dock-entry] button').count(), 1)
    assert.equal(await page.locator('[data-dsh-dock-entry]').count(), 0)
    await page.locator('[data-dsh-usage-foot-card] button[data-dsh-part="foot-card-main"]').waitFor({ state: 'visible' })
    assert.equal(await page.locator('[data-dsh-balance-entry]').count(), 0)
    await page.locator(`[data-row-key="session:${sessionId}"]`).click()
    await page.getByText('STREAM-COMPLETE', { exact: true }).waitFor()
    assert.deepEqual(JSON.parse(await readFile(join(dshHome, 'skin-center-active.json'), 'utf8')), skin)
    await page.screenshot({ path: join(output, 'restarted.png') })
  }
  await writeFile(join(output, 'result.json'), JSON.stringify({ baseline, temporary, skin, performance, layouts, requests, errors }, null, 2) + '\n')
  console.log(JSON.stringify({ baseline, output, skin, performance, layouts, requests }))
} catch (error) {
  const failureTimeline = structuredClone({ at: performance.now(), modelTimeline })
  failure = error
  await writeFile(join(output, 'failure-requests.json'), JSON.stringify({ requests, modelRequests, promptRequests, temporary, failureTimeline }, null, 2) + '\n')
  await page?.screenshot({ path: join(output, 'failure.png') }).catch(() => {})
  const runtimeLog = await readFile(join(userData, 'logs', 'runtime.log'), 'utf8').catch(() => '')
  console.error(runtimeLog.slice(-5000))
  throw error
} finally {
  await captureObserverAttribution(failure ? 'failure' : 'final').catch(error => {
    console.error('Beta observer attribution capture failed:', error.message)
  })
  if (page && !page.isClosed()) await page.evaluate(() => window.betaPerformance?.dispose?.()).catch(error => {
    console.error('Beta performance diagnostic cleanup failed:', error.message)
  })
  await restoreCompanionPreference?.(page)
  console.log('Beta fixture transport timeline', JSON.stringify({ cleanupStart: performance.now(), modelTimeline }))
  server.closeAllConnections()
  await new Promise(resolveClose => server.close(resolveClose))
  try { await closeIsolatedElectron(app) } catch (error) {
    throw new AggregateError([failure, error].filter(Boolean), 'beta usability cleanup failed')
  } finally {
    await Promise.allSettled(startupCaptures)
    await startupWrite
  }
}

if (measuredStreamTiming) {
  assert.ok(measuredStreamTiming.p95Ms <= measuredStreamTiming.limitMs,
    `DSH_STREAM_FRAME_P95 ${JSON.stringify(measuredStreamTiming)}`)
}
