import assert from 'node:assert/strict'
import { rpc } from './runtime-rpc-fixture.mjs'
import { access, mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import electronPath from 'electron'
import { _electron as electron, chromium } from 'playwright'
import { useChineseFixtureLocale } from './dock-settings-fixture.mjs'
import { navigateNativeBrowserSession } from './native-browser-session-fixture.mjs'
import { dismissRuntimeOnboarding } from './dismiss-onboarding-fixture.mjs'
import { seedPrimaryRuntimePermissionForTest } from './primary-runtime-permission-fixture.mjs'
import { readSessionLogText, waitForSessionLog } from './session-log-fixture.mjs'
import { closeIsolatedElectron } from './electron-cleanup-fixture.mjs'
import { verifyDafeiyuComposerClearance } from './dafeiyu-composer-clearance-fixture.mjs'
import { STAR_PROMPT_VERSION } from '../src/star-prompt.mjs'

const appDir = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const temporary = await mkdtemp(join(tmpdir(), 'dsh-control-approval-'))
const home = join(temporary, 'dsh-home'), userData = join(temporary, 'user-data')
const workspace = join(temporary, 'workspace'), documents = join(temporary, 'documents')
const toolName = 'mcp__playwright-mcp__browser_navigate'
const includeReplay = process.argv.includes('--dshplay')
let attempt = 0, port, app, page, failure, rendererExits
const hits = [], requests = [], serverErrors = []
const snapshotTool = 'mcp__playwright-mcp__browser_snapshot'
const clickTool = 'mcp__playwright-mcp__browser_click'
const typeTool = 'mcp__playwright-mcp__browser_type'
const replayNotes = []
let replayId
const fixtureFailure = Promise.withResolvers()
let confirmed = 0, previousTarget
const report = { passed: false, temporary, checks: [], errors: [], fullBodyClearance: [], cleanupPassed: false,
  boundary: 'Native Windows Electron UI, real official Playwright MCP and isolated browser. Synthetic model on loopback; no live provider credential.' }
function chunk(delta, finishReason = null) {
  return { id: `control-${attempt}`, object: 'chat.completion.chunk', created: 0,
    model: 'control-fixture', choices: [{ index: 0, delta, finish_reason: finishReason }] }
}
function sendTool(res, id, name, args) {
  res.write(`data: ${JSON.stringify(chunk({ role: 'assistant', tool_calls: [{ index: 0, id,
    type: 'function', function: { name, arguments: JSON.stringify(args) } }] }))}\n\n`)
  res.write(`data: ${JSON.stringify(chunk({}, 'tool_calls'))}\n\n`)
  res.end('data: [DONE]\n\n')
}
function sendObservationStep(res, body) {
  const result = id => body.messages.find(message => message.role === 'tool' && message.tool_call_id === `${attempt}-${id}`)
  const call = (id, name, args) => sendTool(res, `${attempt}-${id}`, name, args)
  if (attempt === 3) {
    assert.ok(body.tools.some(tool => tool.function?.name === 'ningbaiuse'), 'an explicitly requested helper is discoverable')
    if (!result('prepare-view')) return call('prepare-view', 'ningbaiuse', { surface: 'browser', query: 'Ningbai target 12' })
    assert.match(JSON.stringify(result('prepare-view').content), /mcp__playwright-mcp__browser_snapshot/)
  }
  if (!result('read-view')) {
    if (attempt >= 4) assert.ok(!body.tools.some(tool => tool.function?.name === 'ningbaiuse'), 'a direct first observation must omit the manual helper schema')
    return call('read-view', snapshotTool, {})
  }
  const view = JSON.stringify(result('read-view').content)
  if (attempt === 5) {
    assert.match(view, /No matching control/i)
    assert.ok(previousTarget, 'use a real reference seen in the previous round')
    if (!result('guessed-click')) return call('guessed-click', clickTool, { target: previousTarget, element: 'Archive project' })
    assert.match(JSON.stringify(result('guessed-click').content), /No confirmed target|not shown|refine the search/i)
    return false
  }
  if (attempt === 3) assert.match(view, /ningbaiuse: 1\/1 matching rows/)
  assert.doesNotMatch(view, /Unrelated control/)
  assert.doesNotMatch(view, /Ningbai target 120/)
  const ref = view.match(/\[ref=((?:f\d+)?e\d+)\]/u)?.[1]
  assert.ok(ref, 'the focused view must carry the actual Playwright target')
  previousTarget = ref
  if (!result('activate-target')) return call('activate-target', clickTool, { target: ref, element: 'Ningbai target 12' })
  if (!result('verify-view')) return call('verify-view', snapshotTool, {})
  const full = JSON.stringify(result('verify-view').content)
  assert.match(full, /Ningbai saved/)
  if (attempt === 6) {
    assert.match(full, /Visible status: Ningbai saved/)
    assert.doesNotMatch(full, /Unrelated control/)
  } else assert.match(full, /Unrelated control/, 'an unarmed native snapshot must remain complete')
  return false
}

function sendReplayStep(res, body) {
  const result = id => body.messages.find(message => message.role === 'tool' && message.tool_call_id === attempt + '-' + id)?.content
  const call = (id, name, args) => sendTool(res, attempt + '-' + id, name, args)
  if (attempt === 7) {
    if (!result('open-fixture')) return call('open-fixture', toolName, { url: 'http://127.0.0.1:' + port + '/replay-target' })
    assert.match(JSON.stringify(result('open-fixture')), /Local note fixture/u)
    return false
  }
  if (attempt === 8) {
    const target = (id, label) => {
      const row = String(result(id)).split('\n').find(line => line.includes(label))
      return /\[ref=((?:f\d+)?e\d+)\]/u.exec(row ?? '')?.[1]
    }
    if (!result('note-snapshot')) return call('note-snapshot', snapshotTool, {})
    if (!result('type-note')) {
      assert.match(JSON.stringify(result('note-snapshot')), /textbox.*Note/u)
      const ref = target('note-snapshot', 'textbox "Note"')
      assert.ok(ref)
      return call('type-note', typeTool, { target: ref, text: 'synthetic capture note' })
    }
    assert.doesNotMatch(String(result('type-note')), /^Error:/u)
    if (!result('save-snapshot')) return call('save-snapshot', snapshotTool, {})
    if (!result('save-note')) {
      assert.match(JSON.stringify(result('save-snapshot')), /button.*Save note/u)
      const ref = target('save-snapshot', 'button "Save note"')
      assert.ok(ref)
      return call('save-note', clickTool, { target: ref })
    }
    assert.doesNotMatch(String(result('save-note')), /^Error:/u)
    if (!result('verify-capture')) return call('verify-capture', snapshotTool, {})
    const verified = JSON.stringify(result('verify-capture'))
    assert.match(verified, /Note recorded/u)
    replayId = /Replay ID: ([a-f0-9]{32})/u.exec(verified)?.[1]
    assert.ok(replayId, 'the ordinary user workflow must issue a reusable replay ID')
    return false
  }
  if (!result('run-replay')) {
    assert.ok(body.tools.some(tool => tool.function?.name === 'ningbaiuse'), 'explicit replay makes the helper available')
    return call('run-replay', 'ningbaiuse', { surface: 'browser', play: replayId })
  }
  const replayResult = JSON.stringify(result('run-replay'))
  assert.match(replayResult, attempt === 9
    ? /Replay 1\/1 rows verified\. 1 cached, 1 healed\./u
    : /Replay 1\/1 rows verified\. 2 cached, 0 healed\./u)
  return false
}

const server = createServer(async (req, res) => {
  try {
    if (req.method === 'POST' && req.url === '/confirmed') {
      confirmed++
      res.writeHead(204).end()
      return
    }
    if (includeReplay && req.url === '/replay-target') {
      hits.push(req.url)
      res.writeHead(200, { 'content-type': 'text/html' }).end(`<!doctype html>
        <title>Local note fixture</title>
        <section aria-label="Local notes">
          <label>Note <input></label>
          <button>Save note</button>
          <p role="status"></p>
        </section>
        <script>
          const input = document.querySelector('input')
          const status = document.querySelector('[role=status]')
          input.addEventListener('input', () => { status.textContent = '' })
          const save = async () => {
            const response = await fetch('/replay-note', { method: 'POST', body: input.value })
            if (!response.ok) return
            status.textContent = 'Note recorded'
            if (response.headers.get('x-replace-control') === 'yes') {
              const previous = document.querySelector('button')
              const replacement = previous.cloneNode(true)
              const neighbor = document.createElement('button')
              neighbor.textContent = 'Preview note'
              replacement.onclick = save
              previous.replaceWith(neighbor, replacement)
            }
          }
          document.querySelector('button').onclick = save
        </script>`)
      return
    }
    if (includeReplay && req.method === 'POST' && req.url === '/replay-note') {
      const note = Buffer.concat(await Array.fromAsync(req)).toString('utf8')
      const expected = ['synthetic capture note', 'synthetic repaired note', 'synthetic cached note'][replayNotes.length]
      assert.equal(note, expected, 'only approved synthetic input can reach the fixture')
      replayNotes.push(note)
      res.writeHead(204, replayNotes.length === 1 ? { 'x-replace-control': 'yes' } : {}).end()
      return
    }
    if (req.url?.startsWith('/browser-target')) {
      hits.push(req.url)
      const controls = Array.from({ length: 34 }, (_, i) => `<button>Unrelated control ${i}</button>`).join('')
      res.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html><title>Control fixture</title><p>Local browser approval target</p>' + controls
        + '<button>Ningbai target 120</button><button id="target">Ningbai target 12</button><p id="result"></p><script>document.querySelector("#target").onclick=async()=>{await fetch("/confirmed",{method:"POST"});document.querySelector("#result").textContent="Ningbai saved"}</script>')
      return
    }
    if (req.method !== 'POST' || req.url !== '/v1/chat/completions') { res.writeHead(404).end(); return }
    const parts = []
    for await (const part of req) parts.push(part)
    const body = JSON.parse(Buffer.concat(parts).toString())
    assert.equal(req.headers.authorization, 'Bearer synthetic-control-key')
    requests.push(body)
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
    if (body.tools?.length) {
      assert.ok(body.tools.some(tool => tool.function?.name === toolName), 'real Browser Use must expose navigation')
      if (includeReplay && attempt >= 7) {
        if (sendReplayStep(res, body) !== false) return
      } else if (attempt >= 3) {
        if (sendObservationStep(res, body) !== false) return
      } else if (!body.messages.some(message => message.role === 'tool' && message.tool_call_id === `browser-${attempt}`)) {
        return sendTool(res, `browser-${attempt}`, toolName, { url: `http://127.0.0.1:${port}/browser-target?attempt=${attempt}` })
      }
    }
    res.write(`data: ${JSON.stringify(chunk({ role: 'assistant', content: body.tools?.length ? `Control attempt ${attempt} complete.` : 'Control verification' }))}\n\n`)
    res.write(`data: ${JSON.stringify(chunk({}, 'stop'))}\n\n`)
    res.end('data: [DONE]\n\n')
  } catch (error) {
    serverErrors.push(error.message)
    report.fixtureErrors = [...serverErrors]
    fixtureFailure.resolve(error)
    if (!res.headersSent) res.writeHead(500)
    res.end()
  }
})
try {
  assert.equal(process.platform, 'win32', 'native Windows approval acceptance only')
  await Promise.all([home, userData, workspace, documents].map(path => mkdir(path, { recursive: true })))
  await new Promise(done => server.listen(0, '127.0.0.1', done))
  port = server.address().port
  await seedPrimaryRuntimePermissionForTest({ userData })
  await writeFile(join(userData, 'star-prompt-state.json'), JSON.stringify({ schemaVersion: 1, shownVersions: [STAR_PROMPT_VERSION] }))
  await writeFile(join(home, 'desktop-control-center.json'), JSON.stringify({ version: 1,
    browser: { enabled: true, provider: 'playwright' }, computer: { enabled: false, provider: 'cua-native' } }))
  const replayBrowser = includeReplay ? chromium.executablePath() : undefined
  if (replayBrowser) await access(replayBrowser)
  await writeFile(join(home, 'cordis.patch.yml'), `- id: workspace-controller\n  config:\n    documentsDirectory: ${JSON.stringify(documents)}\n- id: ui-settings-account\n  config:\n    step: done\n    completion: skipped\n`
    + (replayBrowser ? `- id: desktop-browser-provider\n  config:\n    mode: launch\n    headless: true\n    executablePath: ${JSON.stringify(replayBrowser)}\n` : ''))
  await writeFile(join(home, 'settings.yaml'), JSON.stringify({ 'llm-pi-ai': { providers: {
    'control-fixture': { api: 'openai-completions', displayName: 'Control fixture', apiKeyEnv: 'DSH_CONTROL_FIXTURE_KEY',
      baseURL: `http://127.0.0.1:${port}/v1`, models: [{ id: 'control-fixture', name: 'Control fixture' }] },
  } } }))
  const env = { ...process.env }
  for (const key of Object.keys(env)) if (/^(?:DSH_|DEEPSEEK|OPENAI|ANTHROPIC|BAI_|ELECTRON_|NODE_OPTIONS$|NODE_PATH$)|(?:KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL|AUTH)(?:_|$)/iu.test(key)) delete env[key]
  Object.assign(env, { DSH_HOME: home, DSH_DESKTOP_USER_DATA: userData, DSH_AGENTS_HOME: join(temporary, 'agents'),
    DSH_DESKTOP_DISABLE_UPDATES: '1', DSH_DESKTOP_VERIFY_UPDATER: '0', DSH_DESKTOP_DISABLE_PROTOCOL_REGISTRATION: '1',
    DSH_TELEMETRY_DISABLED: '1', DSH_CONTROL_FIXTURE_KEY: 'synthetic-control-key', TEMP: temporary, TMP: temporary })
  const executable = process.env.DSH_DESKTOP_E2E_EXECUTABLE
  app = await electron.launch({ executablePath: executable ?? electronPath,
    args: executable ? [] : [join(appDir, 'src/main.mjs')], cwd: executable ? dirname(executable) : appDir,
    env, timeout: 600_000 })
  report.executable = executable ?? join(appDir, 'src/main.mjs')
  rendererExits = await app.evaluateHandle(({ app }) => {
    const exits = []
    app.on('render-process-gone', (_event, contents, { reason, exitCode }) => {
      exits.push({ id: contents.id, reason, exitCode })
    })
    return exits
  })
  await useChineseFixtureLocale(app)
  page = await app.firstWindow({ timeout: 600_000 })
  page.on('pageerror', error => report.errors.push(error.message))
  await page.waitForURL(/^dsh-runtime:\/\/app\//u, { timeout: 600_000 })
  await page.locator('[data-dsh-frame]').waitFor({ state: 'visible', timeout: 600_000 })
  await dismissRuntimeOnboarding(page)
  const created = await rpc(page, 'workspace.create', { path: workspace })
  const { sessionId } = await rpc(page, 'session.create', { workspaceId: created.workspace.workspaceId })
  await rpc(page, 'session.selectModel', { sessionId, provider: 'control-fixture', model: 'control-fixture' })
  await navigateNativeBrowserSession(await app.browserWindow(page), sessionId)
  await page.locator(`[data-row-key="session:${sessionId}"][aria-selected="true"]`).waitFor({ timeout: 30_000 })
  const overlay = await readFile(join(userData, 'runtime-overlays/primary-full-user.yml'), 'utf8')
  assert.match(overlay, /mode: danger-full-access/u)
  const composer = page.locator('[data-composer-card] textarea:not([disabled]), [data-composer-card] [contenteditable="true"]:not([aria-disabled="true"])').first()
  const pendingClick = page.locator('[data-approval-key]')
  if (!includeReplay) {
    for (const [choice, outcome] of [['拒绝', 'rejected'], ['允许一次', 'allowed-once']]) {
      attempt++
      console.log(`control approval attempt ${attempt}: ${outcome}`)
      report.fullBodyClearance.push(await verifyDafeiyuComposerClearance({ app, page, sessionId, exerciseDrag: attempt === 2 }))
        await composer.fill(`Navigate to the local fixture for approval attempt ${attempt}.`)
      await page.getByRole('button', { name: '发送消息', exact: true }).click()
      const pending = page.locator('[data-approval-key]')
      await pending.waitFor({ state: 'visible', timeout: 60_000 })
      assert.equal(hits.length, 0, 'browser must not navigate before approval')
      if (attempt === 1) {
        const entry = page.getByRole('button', { name: '任务动态', exact: true })
        await entry.click()
        const inbox = page.getByRole('dialog', { name: '审批收件箱' })
        const approval = inbox.locator('li').filter({ hasText: toolName, has: page.getByRole('button', { name: '审批列表', exact: true }) })
        await approval.waitFor({ state: 'visible', timeout: 30000 })
        const bottomGap = await inbox.evaluate(dialog => {
          const list = dialog.querySelector('ul')
          const footer = dialog.querySelector('footer')
          return footer.getBoundingClientRect().top - list.getBoundingClientRect().bottom
        })
        assert.ok(bottomGap >= 0 && bottomGap < 48, `short activity list should fit its content (gap ${bottomGap}px)`)
        await inbox.screenshot({ path: join(temporary, 'activity.png'), animations: 'disabled' })
        await approval.getByRole('button', { name: '审批列表', exact: true }).click()
        await inbox.getByRole('button', { name: '批准一次', exact: true }).waitFor()
        await inbox.getByRole('button', { name: '任务动态', exact: true }).click()
        await approval.getByRole('button', { name: '在会话中查看', exact: true }).click()
        await inbox.waitFor({ state: 'hidden' })
        await pending.waitFor({ state: 'visible' })
        assert.equal(hits.length, 0, 'reviewing activity destinations must leave approval pending')
        await entry.click()
        await inbox.getByRole('button', { name: '关闭' }).click()
      }
      await page.screenshot({ path: join(temporary, `approval-${attempt}.png`) })
      await pending.getByRole('button', { name: choice, exact: true }).click()
      await pending.waitFor({ state: 'hidden', timeout: 30_000 })
      await page.getByText(`Control attempt ${attempt} complete.`, { exact: true }).waitFor({ timeout: 60_000 })
      assert.deepEqual(hits, outcome === 'rejected' ? [] : ['/browser-target?attempt=2'])
      report.checks.push({ outcome, passed: true })
    }
    attempt = 3
    await composer.fill('Use ningbaiuse to find Ningbai target 12, click it once, and verify the saved message.')
    await page.getByRole('button', { name: '发送消息', exact: true }).click()
    await pendingClick.waitFor({ state: 'visible', timeout: 60_000 })
    assert.equal(confirmed, 0, 'observation must not activate a control')
    await pendingClick.getByRole('button', { name: '允许一次', exact: true }).click()
    await page.getByText('Control attempt 3 complete.', { exact: true }).waitFor({ timeout: 60_000 })
    assert.equal(confirmed, 1, 'only the approved click should reach the fixture')
    report.checks.push({ outcome: 'ningbaiuse-focused-snapshot-approved-click-verified', passed: true })
    attempt = 4
    await composer.fill('Click the button labeled "Ningbai target 12".')
    await page.getByRole('button', { name: '发送消息', exact: true }).click()
    await pendingClick.waitFor({ state: 'visible', timeout: 60_000 })
    assert.equal(confirmed, 1)
    await pendingClick.getByRole('button', { name: '允许一次', exact: true }).click()
    await page.getByText('Control attempt 4 complete.', { exact: true }).waitFor({ timeout: 60_000 })
    assert.equal(confirmed, 2)
    report.checks.push({ outcome: 'original-request-native-snapshot-approved-click', passed: true })
    attempt = 5
    await composer.fill('Click the button labeled "Archive project".')
    await page.getByRole('button', { name: '发送消息', exact: true }).click()
    await page.getByText('Control attempt 5 complete.', { exact: true }).waitFor({ timeout: 60_000 })
    assert.equal(confirmed, 2, 'a guessed real button after an empty search must have no side effect')
    assert.equal(await pendingClick.isVisible(), false)
    report.checks.push({ outcome: 'missing-control-refused-guessed-click', passed: true })
    attempt = 6
    await composer.fill('Click the button labeled "Ningbai target 12", then verify "Ningbai saved" is visible.')
    await page.getByRole('button', { name: '发送消息', exact: true }).click()
    await pendingClick.waitFor({ state: 'visible', timeout: 60_000 })
    assert.equal(confirmed, 2)
    await pendingClick.getByRole('button', { name: '允许一次', exact: true }).click()
    await page.getByText('Control attempt 6 complete.', { exact: true }).waitFor({ timeout: 60_000 })
    assert.equal(confirmed, 3, 'the verified action must have reached the local fixture')
    report.checks.push({ outcome: 'approved-click-literal-status-from-fresh-read', passed: true })
  }
  if (includeReplay) {
    const waitForFixture = operation => Promise.race([operation, fixtureFailure.promise.then(error => { throw error })])
    async function runReplayTurn(nextAttempt, prompt, approvals) {
      attempt = nextAttempt
      process.stdout.write('Control replay attempt ' + attempt + '\n')
      await composer.fill(prompt)
      await page.getByRole('button', { name: '发送消息', exact: true }).click()
      for (let index = 0; index < approvals; index++) {
        await waitForFixture(pendingClick.waitFor({ state: 'visible', timeout: 60_000 }))
        const approvalKey = await pendingClick.getAttribute('data-approval-key')
        await pendingClick.getByRole('button', { name: '允许一次', exact: true }).click()
        await page.locator('[data-approval-key=' + JSON.stringify(approvalKey) + ']').waitFor({ state: 'hidden', timeout: 30_000 })
      }
      await waitForFixture(page.getByText('Control attempt ' + attempt + ' complete.', { exact: true }).waitFor({ timeout: 30_000 }))
    }
    await runReplayTurn(7, 'Navigate to the local replay fixture.', 1)
    await runReplayTurn(8, 'Type "synthetic capture note" into the "Note" field, then click "Save note", then verify "Note recorded".', 2)
    const playRoot = join(home, 'profiles', 'desktop', 'state', 'ningbaiuse')
    const limit = Date.now() + 8_000
    let matches
    do {
      const files = await readdir(playRoot, { recursive: true }).catch(error => {
        if (error?.code === 'ENOENT') return []
        throw error
      })
      matches = files.filter(file => file.endsWith(replayId + '.dshplay'))
      if (!matches.length) await new Promise(resolve => setTimeout(resolve, 100))
    } while (!matches.length && Date.now() < limit)
    assert.equal(matches.length, 1)
    const file = join(playRoot, matches[0])
    const original = await readFile(file, 'utf8')
    assert.match(original, /^---\n/u)
    assert.equal(JSON.parse(original.slice(4)).steps.length, 2)
    await runReplayTurn(9, '/dshplay replay ' + replayId + '\n[["synthetic repaired note"]]', 2)
    const refreshed = await readFile(file, 'utf8')
    assert.notEqual(refreshed, original, 'a verified replacement must change the persisted locator cache')
    await runReplayTurn(10, '/dshplay replay ' + replayId + '\n[["synthetic cached note"]]', 2)
    assert.equal(await readFile(file, 'utf8'), refreshed)
    assert.deepEqual(replayNotes, ['synthetic capture note', 'synthetic repaired note', 'synthetic cached note'])
    for (const raw of [original, refreshed]) {
      for (const text of [...replayNotes, 'Note recorded', 'Local notes', '127.0.0.1', 'Save note']) assert.equal(raw.includes(text), false)
    }
    assert.deepEqual(hits, ['/replay-target'])
    report.checks.push({ outcome: 'automatic-replay-capture-and-verified-locator-cache-reuse', passed: true })
  }
  const log = await waitForSessionLog(join(home, 'sessions'), sessionId)
  let decisions = []
  const deadline = Date.now() + 30_000
  do {
    const events = (await readSessionLogText(log)).trim().split(/\r?\n/).map(line => JSON.parse(line))
    decisions = events.filter(event => event.type === 'approval/decided').map(event => event.data.outcome)
    if (decisions.length >= (includeReplay ? 7 : 5)) break
    await new Promise(done => setTimeout(done, 100))
  } while (Date.now() < deadline)
  assert.deepEqual(decisions, includeReplay ? Array(7).fill('allowed-once') : ['rejected', ...Array(4).fill('allowed-once')])
  assert.deepEqual(serverErrors, [])
  assert.deepEqual(report.errors, [])
  report.passed = true
} catch (error) {
  failure = error
  report.failure = { message: error.message, stack: error.stack }
  if (rendererExits) report.rendererExits = await rendererExits.jsonValue().catch(() => [])
  if (page && !page.isClosed()) await page.screenshot({ path: join(temporary, 'failure.png') }).catch(() => {})
} finally {
  try {
    if (app) await closeIsolatedElectron(app, { child: app.process() })
    report.cleanupPassed = true
  } catch (error) { report.cleanupError = error.message; report.passed = false; failure ??= error }
  server.closeAllConnections()
  await new Promise(done => server.close(done))
  report.finishedAt = new Date().toISOString()
  report.modelRequests = requests.length
  report.browserHits = hits
  await writeFile(join(temporary, 'result.json'), JSON.stringify(report, null, 2) + '\n')
}
console.log(JSON.stringify({ passed: report.passed, evidence: join(temporary, 'result.json') }))
if (failure) { console.error(failure); process.exitCode = 1 }
