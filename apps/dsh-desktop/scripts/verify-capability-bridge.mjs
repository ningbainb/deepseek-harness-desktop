import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import electronPath from 'electron'
import { _electron as electron } from 'playwright'
import { pdfWithStreams } from '../../../packages/dsh-doc-ingest/tests/pdf-fixture.ts'
import { createFixtureWorkspace } from './agent-workspace-navigation-fixture.mjs'
import { dismissFirstRunModelChooserWhenShown, useChineseFixtureLocale } from './dock-settings-fixture.mjs'
import { closeIsolatedElectron } from './electron-cleanup-fixture.mjs'
import { navigateNativeBrowserSession } from './native-browser-session-fixture.mjs'
import { seedPrimaryRuntimePermissionForTest } from './primary-runtime-permission-fixture.mjs'
import { rpc } from './runtime-rpc-fixture.mjs'
import { STAR_PROMPT_VERSION } from '../src/star-prompt.mjs'

const appDir = fileURLToPath(new URL('..', import.meta.url))
const executable = process.env.DSH_DESKTOP_E2E_EXECUTABLE
const temporary = await realpath(await mkdtemp(join(await realpath(tmpdir()), 'dsh-capability-e2e-')))
const home = join(temporary, 'dsh-home')
const userData = join(temporary, 'user-data')
const workspace = join(temporary, 'workspace')
const original = pdfWithStreams(['BT /F1 12 Tf 40 700 Td (Capability fixture) Tj ET'])
const table = 'region,amount\nnorth,3\nsouth,2\nnorth,10\n'
const fixtureKey = 'synthetic-capability-key'
const timeout = 60_000
const attempts = [
  { id: 'deny', prompt: 'Rotate fixture.pdf, check refusal.', answer: 'Capability refusal verified.' },
  { id: 'grant', prompt: 'Rotate fixture.pdf and continue this request.', answer: 'Original rotation request resumed.' },
  { id: 'other', prompt: 'Check available tools in this separate conversation.', answer: 'Second conversation remained isolated.' },
  { id: 'table', prompt: 'Analyze sales.csv by region and total the amount.', answer: 'Local grouped table totals verified.' },
]
const failure = Promise.withResolvers()
const events = new Set()
let app, page
let stage = 'setup'

function send(res, delta, finish) {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
  for (const [part, reason] of [[delta, null], [{}, finish]]) {
    res.write('data: ' + JSON.stringify({
      id: 'capability-fixture', object: 'chat.completion.chunk', created: 0, model: 'capability-fixture',
      choices: [{ index: 0, delta: part, finish_reason: reason }],
    }) + '\n\n')
  }
  res.end('data: [DONE]\n\n')
}

function call(res, id, name, args) {
  send(res, { role: 'assistant', tool_calls: [{ index: 0, id, type: 'function',
    function: { name, arguments: JSON.stringify(args) } }] }, 'tool_calls')
}

const server = createServer(async (req, res) => {
  try {
    if (req.method !== 'POST' || req.url !== '/v1/chat/completions') { res.writeHead(404).end(); return }
    assert.equal(req.headers.authorization, 'Bearer ' + fixtureKey)
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const body = JSON.parse(Buffer.concat(chunks).toString())
    const names = body.tools?.map(entry => entry.function?.name) ?? []
    const attempt = names.length && attempts.findLast(item => body.messages.some(message =>
      message.role === 'user' && JSON.stringify(message.content).includes(item.prompt)))
    if (!attempt) return send(res, { role: 'assistant', content: 'Capability test provider ready.' }, 'stop')
    assert.ok(names.includes('capability_request'), 'Desktop owner must see its capability request tool')
    assert.ok(body.messages.some(message => message.role === 'system' && JSON.stringify(message.content).includes('pdf-image=')),
      'registered local media must appear in the capability catalog')
    const result = id => body.messages.find(message => message.role === 'tool' && message.tool_call_id === id)
    const reply = result(attempt.id + '-enable')
    const media = result('pdf-rotate')
    if (attempt.id === 'table') {
      if (!reply) {
        assert.ok(!names.includes('fast_analyze_table'))
        events.add('table-hidden-before-grant')
        return call(res, 'table-enable', 'capability_request', { capability: 'data-analysis', action: 'enable' })
      }
      const grouped = result('table-analyze')
      if (!grouped) {
        assert.match(JSON.stringify(reply.content), /connected/u)
        assert.ok(names.includes('fast_analyze_table'))
        return call(res, 'table-analyze', 'fast_analyze_table', { path: 'sales.csv', columns: ['amount'], groupBy: 'region' })
      }
      const groupedText = typeof grouped.content === 'string' ? grouped.content : JSON.stringify(grouped.content)
      assert.match(groupedText, /"totalRows"\s*:\s*3/u)
      assert.match(groupedText, /"sum"\s*:\s*15/u)
      assert.match(groupedText, /"sum"\s*:\s*13/u)
      events.add('table-grouped-same-turn')
    } else if (attempt.id === 'other') {
      assert.ok(!names.includes('pdf_process') && !names.includes('image_process'))
      events.add('isolated')
    } else if (!reply) {
      assert.ok(!names.includes('pdf_process') && !names.includes('image_process'))
      events.add('hidden-before-' + attempt.id)
      return call(res, attempt.id + '-enable', 'capability_request', { capability: 'pdf-image', action: 'enable' })
    } else if (attempt.id === 'deny') {
      assert.match(JSON.stringify(reply.content), /not approved/u)
      assert.ok(!names.includes('pdf_process'))
      events.add('denied')
    } else if (!media) {
      assert.match(JSON.stringify(reply.content), /connected/u)
      assert.ok(names.includes('pdf_process') && names.includes('image_process'))
      events.add('admitted-same-turn')
      return call(res, 'pdf-rotate', 'pdf_process', { operation: 'rotate', paths: ['fixture.pdf'], pages: '1', degrees: 90 })
    }
    send(res, { role: 'assistant', content: attempt.answer }, 'stop')
  } catch (error) {
    failure.resolve(error)
    if (!res.headersSent) res.writeHead(500)
    res.end()
  }
})

function withFixture(action) {
  return Promise.race([action, failure.promise.then(error => { throw error })])
}

try {
  await Promise.all([mkdir(home), mkdir(userData), mkdir(workspace)])
  await Promise.all([writeFile(join(workspace, 'fixture.pdf'), original), writeFile(join(workspace, 'sales.csv'), table)])
  await writeFile(join(userData, 'star-prompt-state.json'), JSON.stringify({ schemaVersion: 1, shownVersions: [STAR_PROMPT_VERSION] }))
  await seedPrimaryRuntimePermissionForTest({ userData })
  await new Promise((ready, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', ready) })
  const provider = 'capability-fixture'
  const route = { baseURL: 'http://127.0.0.1:' + server.address().port + '/v1', apiKeyEnv: 'DSH_CAPABILITY_FIXTURE_KEY' }
  await writeFile(join(home, 'settings.yaml'), JSON.stringify({
    'agent-default-model': { provider, model: provider },
    'llm-deepseek': { ...route, baseURL: 'http://127.0.0.1:9/unused' },
    'llm-pi-ai': { providers: { [provider]: { ...route, api: 'openai-completions', displayName: 'Capability Test',
      models: [{ id: provider, name: 'Capability Test' }] } } },
  }))
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    !/^(?:DSH_|ELECTRON_)/u.test(key) && !/(?:API_KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL)/iu.test(key)))
  stage = 'launch'
  app = await electron.launch({
    executablePath: executable || electronPath, args: executable ? [] : [join(appDir, 'src/main.mjs')],
    cwd: executable ? dirname(executable) : appDir, timeout: 180_000,
    env: { ...env, DSH_HOME: home, DSH_DESKTOP_USER_DATA: userData, DSH_AGENTS_HOME: join(temporary, 'agents'),
      DSH_DESKTOP_DISABLE_UPDATES: '1', DSH_DESKTOP_DISABLE_PROTOCOL_REGISTRATION: '1', DSH_TELEMETRY_DISABLED: '1',
      DSH_CAPABILITY_FIXTURE_KEY: fixtureKey },
  })
  await useChineseFixtureLocale(app)
  page = await app.firstWindow()
  await page.waitForURL(/^dsh-runtime:\/\/app\//u, { timeout: 120_000 })
  await dismissFirstRunModelChooserWhenShown(page)
  const nudge = page.locator('#dsh-extension-dock-nudge button')
  if (await nudge.isVisible()) await nudge.click()
  const workspaceId = await createFixtureWorkspace(page, workspace)
  async function createConversation() {
    const { sessionId, agentPreset } = await rpc(page, 'session/create', { workspaceId, agentPreset: 'work-office' })
    assert.equal(agentPreset, 'work-office')
    await rpc(page, 'session/selectModel', { sessionId, provider, model: provider })
    await navigateNativeBrowserSession(await app.browserWindow(page), sessionId)
    return page.locator('[data-conversation-content][data-conversation-session="' + sessionId + '"]')
  }
  let conversation = await createConversation()
  for (const attempt of attempts) {
    stage = attempt.id
    if (attempt.id === 'other' || attempt.id === 'table') conversation = await createConversation()
    const composer = conversation.locator('[data-composer-card]')
    await composer.getByRole('textbox').fill(attempt.prompt)
    await composer.locator('button[aria-busy]').click({ timeout })
    if (attempt.id !== 'other') {
      const pending = page.locator('[data-approval-key]').filter({
        hasText: attempt.id === 'table' ? /大表分析|large-table analysis/u : /PDF 与图片处理|PDF and images/u,
      })
      await withFixture(pending.waitFor({ timeout }))
      assert.ok(!(await readdir(workspace, { recursive: true })).some(path => basename(path) === 'rotate.pdf'))
      const choice = attempt.id === 'deny' ? /^(Reject|拒绝)$/u : /^(Allow once|允许一次)$/u
      await pending.getByRole('button', { name: choice }).click()
      await pending.waitFor({ state: 'hidden', timeout })
    }
    await withFixture(conversation.getByText(attempt.answer, { exact: true }).waitFor({ timeout }))
    if (attempt.id === 'table') assert.equal(await readFile(join(workspace, 'sales.csv'), 'utf8'), table)
    if (attempt.id === 'grant') {
      stage = 'media-card-undo'
      const card = conversation.locator('[data-dsh-media-card]').filter({ hasText: 'rotate.pdf' })
      await card.waitFor({ timeout })
      const outputs = (await readdir(workspace, { recursive: true })).filter(path => basename(path) === 'rotate.pdf')
      assert.equal(outputs.length, 1)
      const generated = join(workspace, outputs[0])
      const requireFromIngest = createRequire(new URL('../../../packages/dsh-doc-ingest/package.json', import.meta.url))
      const { PDFDocument } = requireFromIngest('@cantoo/pdf-lib')
      const rotated = await PDFDocument.load(await readFile(generated))
      assert.equal(rotated.getPages()[0].getRotation().angle, 90)
      assert.equal(Buffer.compare(Buffer.from(original), await readFile(join(workspace, 'fixture.pdf'))), 0)
      await card.locator('[data-dsh-media-undo]').click()
      const deadline = Date.now() + timeout
      while ((await readdir(workspace, { recursive: true })).includes(outputs[0])) {
        assert.ok(Date.now() < deadline, 'one-click withdrawal did not remove its generated output')
        await new Promise(resolve => setTimeout(resolve, 50))
      }
      assert.equal(Buffer.compare(Buffer.from(original), await readFile(join(workspace, 'fixture.pdf'))), 0)
      events.add('output-undo')
    }
  }
  assert.deepEqual([...events], [
    'hidden-before-deny', 'denied', 'hidden-before-grant', 'admitted-same-turn', 'output-undo', 'isolated',
    'table-hidden-before-grant', 'table-grouped-same-turn',
  ])
  console.log(JSON.stringify({ passed: true, mode: executable ? 'packaged-electron' : 'source-electron', checks: [...events] }))
} catch (error) {
  console.error('Capability fixture stage ' + stage)
  throw error
} finally {
  try { await closeIsolatedElectron(app) }
  finally {
    server.closeAllConnections()
    await new Promise(resolve => server.close(resolve))
    await rm(temporary, { recursive: true, force: true, maxRetries: 3 })
  }
}

