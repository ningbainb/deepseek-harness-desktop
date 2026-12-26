import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import electronPath from 'electron'
import { _electron as electron } from 'playwright'

import { createFixtureWorkspace, createSessionInWorkspace } from './agent-workspace-navigation-fixture.mjs'
import { dismissRuntimeOnboarding } from './dismiss-onboarding-fixture.mjs'
import { useChineseFixtureLocale } from './dock-settings-fixture.mjs'
import { closeIsolatedElectron } from './electron-cleanup-fixture.mjs'
import { seedPrimaryRuntimePermissionForTest } from './primary-runtime-permission-fixture.mjs'
import { waitForAsyncPageFunction } from './async-page-predicate.mjs'
import { rpc } from './runtime-rpc-fixture.mjs'

const appDir = join(import.meta.dirname, '..')
const temporary = await mkdtemp(join(tmpdir(), 'dsh-council-e2e-'))
const home = join(temporary, 'home')
const userData = join(temporary, 'user-data')
const documentsDirectory = join(temporary, 'documents')
const workspace = join(temporary, 'workspace')
const privateText = 'sk-' + 'synthetic_council_'.repeat(3)
const providerKey = 'synthetic-council-key'
const providers = ['council-fixture-a', 'council-fixture-b']
const models = ['council-model-a', 'council-model-b']
const conclusion = '本地议会合成结果'
const requests = []
const failures = []
const browserErrors = []
const timeout = 60_000
let app
let page
let sessionId
let phase = 'launch'

function messageText(content) {
  return typeof content === 'string' ? content : content?.map(block => block.text).join('')
}

const mock = createServer(async (request, response) => {
  try {
    if (request.method !== 'POST' || !/^\/(?:a|b)\/v1\/chat\/completions$/u.test(request.url)) {
      response.writeHead(404).end()
      return
    }
    if (request.headers.authorization !== 'Bearer ' + providerKey) throw new Error('fixture authentication failed')
    const parts = []
    for await (const chunk of request) parts.push(chunk)
    const body = JSON.parse(Buffer.concat(parts).toString('utf8'))
    const system = messageText(body.messages.find(entry => entry.role === 'system')?.content)
    const raw = messageText(body.messages.find(entry => entry.role === 'user')?.content)
    const data = JSON.parse(raw)
    assert.match(system, /You are part of a model council/u)
    assert.equal(body.tools?.length ?? 0, 0)
    const verdict = system.includes('independent final answer')
    const review = system.includes('Evaluate the anonymous proposals')
    const rebuttal = system.includes('Rebut the strongest')
    requests.push({ mode: phase, member: models.indexOf(body.model), verdict, review, rebuttal,
      redacted: /\{\{DSH-SECRET-[a-f0-9]{16}\.\d+\}\}/u.test(raw) && !raw.includes(privateText) })
    if (review) {
      for (const name of [...providers, ...models]) assert.equal(raw.includes(name), false)
    }
    const text = verdict ? JSON.stringify({ conclusion, consensus: ['共同依据'], differences: ['仍待核对的差异'] })
      : review ? JSON.stringify({ ranking: [data.proposals[0].id], critique: '对照条件' })
        : rebuttal ? '针对对方的反驳' : '独立方案来自 ' + body.model
    const packet = (choices, usage) => JSON.stringify({
      id: 'council-fixture-response', object: 'chat.completion.chunk', created: 0, model: body.model,
      choices, ...(usage ? { usage } : {}),
    })
    const choice = (delta, finish_reason = null) => ({ index: 0, delta, finish_reason })
    response.writeHead(200, { 'content-type': 'text/event-stream' })
    for (const frame of [
      packet([choice({ role: 'assistant', content: text })]),
      packet([choice({}, 'stop')]),
      packet([], { prompt_tokens: 11, completion_tokens: 7, total_tokens: 18 }),
    ]) response.write('data: ' + frame + '\n\n')
    response.end('data: [DONE]\n\n')
  } catch (error) {
    failures.push(error instanceof Error ? error.name : 'FixtureError')
    response.writeHead(502).end()
  }
})

try {
  await Promise.all([home, userData, workspace, documentsDirectory, join(home, 'profiles', 'desktop')].map(path =>
    mkdir(path, { recursive: true })))
  mock.listen(0, '127.0.0.1')
  await once(mock, 'listening')
  await seedPrimaryRuntimePermissionForTest({ userData })
  await writeFile(join(home, 'cordis.patch.yml'), '- id: ui-settings-account\n  config:\n    step: done\n    completion: skipped\n')
  await writeFile(join(home, 'profiles', 'desktop', 'cordis.patch.yml'), [
    '- id: workspace-controller', '  config:', '    documentsDirectory: ' + JSON.stringify(documentsDirectory), '',
  ].join('\n'))
  await writeFile(join(home, 'settings.yaml'), JSON.stringify({ 'llm-pi-ai': { providers: Object.fromEntries(providers.map((name, index) =>
    [name, {
      api: 'openai-completions', apiKeyEnv: 'DSH_COUNCIL_FIXTURE_KEY',
      baseURL: 'http://127.0.0.1:' + mock.address().port + '/' + ['a', 'b'][index] + '/v1',
      models: [{ id: models[index], name: models[index] }],
    }])) } }))
  const env = { ...process.env }
  for (const key of Object.keys(env)) {
    if (/^(?:DSH_|DEEPSEEK|OPENAI|ANTHROPIC|BAI_|ELECTRON_|NODE_OPTIONS$|NODE_PATH$)|(?:KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL|AUTH)(?:_|$)/iu.test(key)) delete env[key]
  }
  app = await electron.launch({
    executablePath: electronPath, args: [join(appDir, 'src/main.mjs')], cwd: appDir, timeout: 180_000,
    env: {
      ...env, DSH_HOME: home, DSH_DESKTOP_USER_DATA: userData, DSH_AGENTS_HOME: join(temporary, 'agents'),
      DSH_DESKTOP_DISABLE_UPDATES: '1', DSH_DESKTOP_DISABLE_PROTOCOL_REGISTRATION: '1', DSH_TELEMETRY_DISABLED: '1',
      DSH_COUNCIL_FIXTURE_KEY: providerKey,
    },
  })
  await useChineseFixtureLocale(app)
  page = await app.firstWindow({ timeout: 180_000 })
  page.on('pageerror', error => browserErrors.push(error.name))
  await page.waitForURL(/^dsh-runtime:\/\/app\//u, { timeout: 180_000 })
  await page.waitForSelector('[data-dsh-frame]', { timeout })
  await dismissRuntimeOnboarding(page)
  const workspaceId = await createFixtureWorkspace(page, workspace)
  sessionId = await createSessionInWorkspace(page, workspaceId)
  await rpc(page, 'session.selectModel', { sessionId, provider: providers[0], model: models[0] })
  await page.evaluate(async () => {
    const response = await fetch('/api/dsh-privacy-shield/config', {
      method: 'PUT', headers: { 'x-dsh-privacy-shield': '1', 'content-type': 'application/json' },
      body: JSON.stringify({ dlp: { mode: 'reversible-redact', bypassForLoopbackModels: false } }),
    })
    if (!response.ok) throw new Error('Council privacy fixture configuration failed')
  })
  const conversation = page.locator('[data-conversation-content][data-conversation-session="' + sessionId + '"]')
  const composer = conversation.locator('[data-composer-card]')
  for (const mode of ['quick', 'deep', 'debate']) {
    phase = mode
    const before = requests.length
    const roster = providers.slice(0, mode === 'debate' ? 1 : 2).map((id, index) => id + '/' + models[index]).join(',')
    const input = composer.getByRole('textbox')
    await input.fill('')
    await input.pressSequentially('/council')
    await input.press('Space')
    await page.keyboard.insertText(mode + ' --models ' + roster + ' -- Compare fixture choices ' + privateText)
    await composer.locator('button[aria-busy]').click({ timeout })
    const card = conversation.locator('[data-dsh-council-mode="' + mode + '"]')
    await card.getByText(conclusion, { exact: true }).waitFor({ timeout: 20_000 })
    const details = card.locator('[data-dsh-council-proposals]')
    assert.equal(await details.getAttribute('open'), null)
    await details.locator('summary').click()
    await details.getByText(/独立方案来自/u).first().waitFor({ timeout })
    if (mode === 'debate') {
      await details.getByText('红方', { exact: true }).waitFor({ timeout })
      await details.getByText('蓝方', { exact: true }).waitFor({ timeout })
    }
    const round = requests.slice(before)
    assert.equal(round.length, mode === 'quick' ? 3 : 5, mode + ' must complete every council call')
    assert.equal(round.filter(request => request.verdict).length, 1, mode + ' must synthesize exactly once')
    assert.deepEqual(round.filter(request => !request.verdict && !request.review && !request.rebuttal)
      .map(request => request.member).sort(), mode === 'debate' ? [0, 0] : [0, 1])
  }
  assert.deepEqual(failures, [])
  assert.equal(requests.length, 13)
  assert.ok(requests.every(request => request.redacted))
  assert.equal(requests.filter(request => request.review).length, 2)
  assert.equal(requests.filter(request => request.rebuttal).length, 2)

  phase = 'usage'
  const stats = await waitForAsyncPageFunction(page, async expected => {
    const response = await fetch('/api/live-stats/stats')
    if (!response.ok) throw new Error('Council usage fixture could not read live stats')
    const { stats } = await response.json()
    return stats.totalTokens === expected ? stats : undefined
  }, 13 * 18, { timeout, polling: 250 })
  assert.equal(stats.totalTurns, 0)
  assert.deepEqual(stats.usageCoverage, { providerTokens: 234, estimatedTokens: 0, unclassifiedTokens: 0 })

  phase = 'replay'
  await page.reload()
  await page.locator('[data-row-key="session:' + sessionId + '"]').click({ timeout })
  await conversation.locator('[data-dsh-council-mode="debate"]').getByText(conclusion, { exact: true }).waitFor({ timeout })
  console.log('PASS council command, three modes, anonymous review, outbound DLP, persisted usage and command card replay')
} catch (error) {
  const feed = page && sessionId ? await rpc(page, 'session.events', {
    address: { kind: 'session', sessionId }, maxMessages: 30,
  }).then(value => JSON.stringify(value)).catch(() => '') : ''
  const view = page ? await page.evaluate(() => ({
    cards: document.querySelectorAll('[data-dsh-council-mode]').length,
    commandStates: [...document.querySelectorAll('[data-dsh-council-state]')].map(node => node.dataset.dshCouncilState),
    rawResult: document.body.innerText.includes('dsh-council:v1'),
  })).catch(() => undefined) : undefined
  console.error('Council fixture failed', JSON.stringify({
    phase, requests: requests.length, rounds: requests, modelFixtureErrors: failures, browserErrors, view,
    savedCommand: feed.includes('command/run'),
    savedResult: feed.includes('dsh-council:v1'),
    savedVerdict: feed.includes(conclusion),
  }))
  throw error
} finally {
  await closeIsolatedElectron(app)
  mock.closeAllConnections()
  await new Promise(resolve => mock.close(resolve))
  await rm(temporary, { recursive: true, force: true })
}
