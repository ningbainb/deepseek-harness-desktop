import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, realpath, readdir, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, basename } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import electronPath from 'electron'
import { unzipSync, strFromU8 } from 'fflate'
import { _electron as electron } from 'playwright'
import { STAR_PROMPT_VERSION } from '../src/star-prompt.mjs'
import { createFixtureWorkspace } from './agent-workspace-navigation-fixture.mjs'
import { dismissFirstRunModelChooserWhenShown, useChineseFixtureLocale } from './dock-settings-fixture.mjs'
import { closeIsolatedElectron } from './electron-cleanup-fixture.mjs'
import { navigateNativeBrowserSession } from './native-browser-session-fixture.mjs'
import { seedPrimaryRuntimePermissionForTest } from './primary-runtime-permission-fixture.mjs'
import { rpc } from './runtime-rpc-fixture.mjs'

const root = await realpath(await mkdtemp(join(await realpath(tmpdir()), 'dsh-utility-kit-e2e-')))
const appDir = join(import.meta.dirname, '..')
const home = join(root, 'dsh-home')
const userData = join(root, 'user-data')
const userHome = join(root, 'user-home')
const appData = join(root, 'app-data')
const localAppData = join(root, 'local-app-data')
const workspace = join(root, 'workspace')
const provider = 'utility-kit-fixture'
const tool = 'utility_kit'
const fixtureKey = 'synthetic-utility-kit-key'
const chineseFile = '会议纪要.txt'
const original = '测试会议纪要\r\n确认交付格式。\r\n'
const skillBody = '# 测试准备\n\n记录时间和负责人，检查合成资料。'
const book = { title: '合成项目电子书', author: '测试作者', language: 'zh-CN',
  chapters: [{ title: '第一章', body: '可编辑章节内容。\n\nA & B' }] }
const attempts = [
  { id: 'zip', filename: '合成会议归档.zip', args: { operation: 'zip', paths: [chineseFile], filename: '合成会议归档.zip' } },
  { id: 'skill-draft', filename: 'SKILL.md', args: { operation: 'skill-draft',
    skill: { name: 'fixture-handoff', description: '合成项目交接草稿', body: skillBody } } },
  { id: 'ics', filename: '测试日历.ics', args: { operation: 'ics', filename: '测试日历.ics',
    events: [{ summary: '合成项目交接', start: '2027-01-06T10:00:00+08:00', end: '2027-01-06T11:00:00+08:00' }] } },
  { id: 'epub', filename: '合成项目.epub', args: { operation: 'epub', filename: '合成项目.epub', book } },
]
const fixtureFailure = Promise.withResolvers()
const checks = []
let app, attempt

function send(res, delta, finish) {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
  for (const [part, reason] of [[delta, null], [{}, finish]]) {
    res.write('data: ' + JSON.stringify({
      id: provider, object: 'chat.completion.chunk', created: 0, model: provider,
      choices: [{ index: 0, delta: part, finish_reason: reason }],
    }) + '\n\n')
  }
  res.end('data: [DONE]\n\n')
}

const server = createServer(async (req, res) => {
  try {
    if (req.method !== 'POST' || req.url !== '/v1/chat/completions') { res.writeHead(404).end(); return }
    assert.equal(req.headers.authorization, 'Bearer ' + fixtureKey)
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const body = JSON.parse(Buffer.concat(chunks).toString())
    const tools = body.tools?.map(entry => entry.function?.name) ?? []
    const activated = attempt && tools.length && body.messages.some(message => message.role === 'user'
      && JSON.stringify(message.content).includes('Run the fixture check ' + attempt.id))
    if (!activated) return send(res, { role: 'assistant', content: 'Test provider ready.' }, 'stop')
    assert.ok(tools.includes(tool), 'utility_kit must be mounted in the live local work-office session')
    const callId = 'call-' + attempt.id
    const result = body.messages.find(message => message.role === 'tool' && message.tool_call_id === callId)
    if (!result) return send(res, {
      role: 'assistant',
      tool_calls: [{ index: 0, id: callId, type: 'function', function: { name: tool, arguments: JSON.stringify(attempt.args) } }],
    }, 'tool_calls')
    const parts = typeof result.content === 'string' ? [result.content] : result.content.map(part => part.text ?? '')
    const summary = parts.flatMap(text => {
      try { return [JSON.parse(text.split('\n', 1)[0])] } catch { return [] }
    }).find(item => item?.operation === attempt.id)
    assert.ok(summary, parts.join('\n').slice(0, 1000))
    assert.equal(summary.files.length, 1)
    assert.equal(summary.files[0].name, attempt.filename)
    assert.ok(summary.files[0].bytes > 0)
    attempt.byteLength = summary.files[0].bytes
    if (attempt.id === 'skill-draft') assert.deepEqual(summary.paths, ['fixture-handoff/SKILL.md'])
    send(res, { role: 'assistant', content: 'Verified ' + attempt.id + '.' }, 'stop')
  } catch (error) {
    fixtureFailure.resolve(error)
    if (!res.headersSent) res.writeHead(500)
    res.end()
  }
})

function watch(action) {
  return Promise.race([action, fixtureFailure.promise.then(error => { throw error })])
}

async function downloadFromCard(page, conversation, sessionId, expected) {
  const card = conversation.locator('[data-utility-attachment]').filter({ hasText: expected.filename })
  const download = card.getByRole('button', { name: /下载|Download/u })
  await download.waitFor({ timeout: 15_000 })
  assert.equal(await card.count(), 1)
  if (expected.id === 'zip') {
    const seq = await card.getAttribute('data-utility-seq')
    const denied = await page.evaluate(async ({ sessionId, seq }) => {
      const downloadPath = '/api/dsh-utility-file?'
      const query = new URLSearchParams({ sessionId, seq, file: '0' })
      const missingHeader = (await fetch(downloadPath + query)).status
      query.set('sessionId', 'session-does-not-exist')
      const wrongSession = (await fetch(downloadPath + query, { headers: { 'x-dsh-utility-file': '1' } })).status
      return [missingHeader, wrongSession]
    }, { sessionId, seq })
    assert.deepEqual(denied, [403, 404])
  }
  const path = join(root, expected.filename)
  await app.evaluate(({ dialog }, filePath) => {
    const original = dialog.showSaveDialog
    dialog.showSaveDialog = async (_window, options) => {
      dialog.showSaveDialog = original
      globalThis.__utilityFixtureDownload = options.defaultPath
      return { canceled: false, filePath }
    }
  }, path)
  await download.click()
  const deadline = Date.now() + 30_000
  while (true) {
    try {
      const bytes = await readFile(path)
      if (bytes.length >= expected.byteLength) {
        assert.equal(bytes.length, expected.byteLength)
        const defaultPath = await app.evaluate(() => globalThis.__utilityFixtureDownload)
        assert.equal(basename(defaultPath), expected.filename)
        return bytes
      }
      assert.ok(Date.now() < deadline, 'The download did not complete')
    } catch (error) {
      if (error.code !== 'ENOENT' || Date.now() >= deadline) throw error
    }
    await delay(100)
  }
}

function verifyBytes(id, bytes) {
  if (id === 'zip') {
    const files = unzipSync(bytes)
    assert.deepEqual(Object.keys(files), [chineseFile])
    assert.equal(strFromU8(files[chineseFile]), original)
  } else if (id === 'skill-draft') {
    assert.equal(bytes.toString('utf8'), "---\nname: 'fixture-handoff'\ndescription: '合成项目交接草稿'\n---\n\n" + skillBody + '\n')
  } else if (id === 'ics') {
    const text = bytes.toString('utf8')
    assert.match(text, /^BEGIN:VCALENDAR\r\n/u)
    assert.match(text, /SUMMARY:合成项目交接\r\n/u)
    assert.match(text, /DTSTART:20270106T020000Z\r\n/u)
    assert.match(text, /DTEND:20270106T030000Z\r\n/u)
  } else {
    const files = unzipSync(bytes)
    assert.equal(strFromU8(files.mimetype), 'application/epub+zip')
    assert.match(strFromU8(files['OEBPS/content.opf']), /合成项目电子书/u)
    const chapter = strFromU8(files['OEBPS/chapter-1.xhtml'])
      .replace(/&#x([0-9a-f]+);/giu, (_entity, hex) => String.fromCodePoint(Number.parseInt(hex, 16)))
    assert.match(chapter, /<p>可编辑章节内容。<\/p>/u)
    assert.match(chapter, /A &amp; B/u)
  }
}

try {
  await Promise.all([home, userData, userHome, appData, localAppData, workspace].map(path => mkdir(path, { recursive: true })))
  await writeFile(join(workspace, chineseFile), original)
  await writeFile(join(userData, 'star-prompt-state.json'), JSON.stringify({ schemaVersion: 1, shownVersions: [STAR_PROMPT_VERSION] }))
  await seedPrimaryRuntimePermissionForTest({ userData })
  await new Promise((ready, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', ready) })
  const route = { baseURL: 'http://127.0.0.1:' + server.address().port + '/v1', apiKeyEnv: 'DSH_UTILITY_KIT_FIXTURE_KEY' }
  await writeFile(join(home, 'settings.yaml'), JSON.stringify({
    'agent-default-model': { provider, model: provider },
    'llm-deepseek': { ...route, baseURL: 'http://127.0.0.1:9/unused' },
    'llm-pi-ai': { providers: { [provider]: { ...route, api: 'openai-completions', displayName: 'Utility Kit Test',
      models: [{ id: provider, name: 'Utility Kit Test' }] } } },
  }))
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    !/^(?:DSH_|ELECTRON_|DEEPSEEK|OPENAI|ANTHROPIC|CLAUDE|CODEX|OPENCODE|XDG_|HOME|USERPROFILE|APPDATA|LOCALAPPDATA|NODE_OPTIONS$|NODE_PATH$)/iu.test(key)
      && !/(?:API_KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL)/iu.test(key)))
  app = await electron.launch({
    executablePath: electronPath, args: [join(appDir, 'src/main.mjs')], cwd: appDir, timeout: 180_000,
    env: { ...env, HOME: userHome, USERPROFILE: userHome, APPDATA: appData, LOCALAPPDATA: localAppData,
      DSH_HOME: home, DSH_DESKTOP_USER_DATA: userData, DSH_AGENTS_HOME: join(root, 'agents'),
      DSH_DESKTOP_DISABLE_UPDATES: '1', DSH_DESKTOP_DISABLE_PROTOCOL_REGISTRATION: '1', DSH_TELEMETRY_DISABLED: '1',
      DSH_UTILITY_KIT_FIXTURE_KEY: fixtureKey },
  })
  assert.equal(await realpath(await app.evaluate(() => process.getBuiltinModule('node:os').homedir())), userHome)
  await useChineseFixtureLocale(app)
  const page = await app.firstWindow()
  await page.waitForURL(/^dsh-runtime:\/\/app\//u, { timeout: 120_000 })
  await dismissFirstRunModelChooserWhenShown(page)
  const nudge = page.locator('#dsh-extension-dock-nudge button')
  if (await nudge.isVisible()) await nudge.click()
  const workspaceId = await createFixtureWorkspace(page, workspace)
  const { sessionId, agentPreset } = await rpc(page, 'session/create', { workspaceId, agentPreset: 'work-office' })
  assert.equal(agentPreset, 'work-office')
  await rpc(page, 'session/selectModel', { sessionId, provider, model: provider })
  await navigateNativeBrowserSession(await app.browserWindow(page), sessionId)
  const conversation = page.locator('[data-conversation-content][data-conversation-session="' + sessionId + '"]')
  const composer = conversation.locator('[data-composer-card]')
  for (const check of attempts) {
    attempt = check
    await composer.getByRole('textbox').fill('Run the fixture check ' + check.id)
    await composer.locator('button[aria-busy]').click({ timeout: 60_000 })
    await watch(conversation.getByText('Verified ' + check.id + '.', { exact: true }).waitFor({ timeout: 60_000 }))
    verifyBytes(check.id, await downloadFromCard(page, conversation, sessionId, check))
    checks.push(check.id)
  }
  assert.deepEqual(await readdir(workspace), [chineseFile])
  assert.equal(await readFile(join(workspace, chineseFile), 'utf8'), original)
  console.log(JSON.stringify({ passed: true, mode: 'source-electron', checks }))
} catch (error) {
  console.error('Utility fixture stage ' + (attempt?.id ?? 'startup'))
  const runtimePath = join(userData, 'logs', 'runtime.log')
  const diagnostics = (await readFile(runtimePath, 'utf8').catch(() => '')).split(/\r?\n/u)
    .filter(line => /utility[-_]kit|unsupported JSON schema|utility-download/u.test(line)).slice(-12)
  if (diagnostics.length) console.error(diagnostics.join('\n'))
  throw error
} finally {
  try { await closeIsolatedElectron(app) }
  finally {
    server.closeAllConnections()
    await new Promise(resolve => server.close(resolve))
    await rm(root, { recursive: true, force: true, maxRetries: 3 })
  }
}
