import assert from 'node:assert/strict'
import { fork } from 'node:child_process'
import { lstat, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { _electron as electron } from 'playwright'
import electronPath from 'electron'
import { closeIsolatedElectron } from './electron-cleanup-fixture.mjs'
import { seedPrimaryRuntimePermissionForTest } from './primary-runtime-permission-fixture.mjs'
import { createFixtureWorkspace } from './agent-workspace-navigation-fixture.mjs'
import { rpc } from './runtime-rpc-fixture.mjs'
import { storePrivacyPolicy } from '../src/runtime-privacy-policy.mjs'

const appDir = join(import.meta.dirname, '..')
const root = await mkdtemp(join(tmpdir(), 'dsh-privacy-traffic-'))
const home = join(root, 'home'), userData = join(root, 'user-data'), workspace = join(root, 'workspace')
const logPath = join(root, 'probe.log')
const pendingPolicyPath = join(home, 'privacy-shield.json.apply.json')
const collector = 'dsh-otel-collector.deepseeksvc.com'
const privacyProbe = 'privacy-settings-fixture.invalid'
const providerProbeHosts = ['old-model-fixture.invalid', 'new-model-fixture.invalid']
const marker = 'Privacy transport verification complete.'
const dlpFixture = 'sk-' + 'synthetic_fixture_'.repeat(3)
const intentionalFixture = 'sk-' + 'intentional_fixture_'.repeat(3)
const protectedReply = 'Restored local fixture: '
const requests = []
let collectorConnections = 0
const providerProbes = []
const network = createServer((req, res) => {
  const url = URL.parse(req.url)
  if (url?.pathname === '/privacy-host-probe') providerProbes.push(url.hostname)
  res.writeHead(502).end()
})
network.on('connect', (req, socket) => {
  if (req.url.split(':')[0] === collector) collectorConnections++
  socket.end('HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n')
})
const mock = createServer(async (req, res) => {
  if (req.url !== '/v1/messages' || req.method !== 'POST') return res.writeHead(404).end()
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  const body = JSON.parse(Buffer.concat(chunks).toString())
  const modelText = JSON.stringify(body.messages)
  const currentText = JSON.stringify(body.messages.findLast(message => message.role === 'user') ?? {})
  const privateMarker = currentText.match(/\{\{DSH-SECRET-[a-f0-9]{16}\.\d+\}\}/u)?.[0]
  requests.push({ log: Object.hasOwn(body, 'dsh_session_log'), packages: Object.hasOwn(body, 'dsh_plugin_packages'),
    official: typeof req.headers['x-deepseek-harness-user-id'] === 'string', stream: body.stream,
    projected: Boolean(privateMarker), rawFixtureReachedModel: modelText.includes(dlpFixture),
    intentionalFixtureReachedModel: modelText.includes(intentionalFixture) })
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  const send = (type, value) => res.write('event: ' + type + '\ndata: ' + JSON.stringify({ type, ...value }) + '\n\n')
  send('message_start', { message: { id: 'msg_privacy_fixture', model: body.model, type: 'message', role: 'assistant', content: [],
    stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 0 } } })
  send('content_block_start', { index: 0, content_block: { type: 'text', text: '' } })
  if (privateMarker) {
    send('content_block_delta', { index: 0, delta: { type: 'text_delta', text: protectedReply + privateMarker.slice(0, 12) } })
    send('content_block_delta', { index: 0, delta: { type: 'text_delta', text: privateMarker.slice(12) } })
  } else {
    send('content_block_delta', { index: 0, delta: { type: 'text_delta', text: marker } })
  }
  send('content_block_stop', { index: 0 })
  send('message_delta', { delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 5 } })
  send('message_stop', {})
  res.end()
})
let app
async function updateFixtureProvider(page, hostname) {
  const providerId = 'privacy-fixture-routing'
  const provider = { displayName: 'Privacy routing fixture', api: 'openai-completions',
    baseURL: hostname && `http://${hostname}/v1`, apiKeyEnv: 'DSH_PRIVACY_FIXTURE_KEY',
    models: [{ id: 'privacy-model', name: 'Privacy Model', contextWindow: 32_768, maxTokens: 4_096 }] }
  const method = hostname ? 'settings/update' : 'settings/mutate'
  const args = hostname ? { ns: 'llm-pi-ai', patch: { providers: { [providerId]: provider } } }
    : { ns: 'llm-pi-ai', ops: [{ op: 'unset', path: ['providers', providerId] }] }
  const result = await page.evaluate(async ({ method, args }) => {
    const response = await fetch('/api/' + method, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ type: 'client-request', rpcId: crypto.randomUUID(), method, payload: { args } }) })
    return (await response.json()).result
  }, { method, args })
  assert.equal(result?.ok, true, method + ' should save the fixture provider')
}

function requestRendererProbe(hostname, path = '/privacy-host-probe') {
  return app.evaluate(async ({ session }, { host, path }) => {
    const response = await session.defaultSession.fetch(`http://${host}${path}`)
    await response.text()
    return response.status
  }, { host: hostname, path })
}

function setStrictOfflineMode(page, strictOfflineMode) {
  return page.evaluate(async strictOfflineMode => {
    const headers = { 'x-dsh-privacy-shield': '1', 'content-type': 'application/json' }
    const response = await fetch('/api/dsh-privacy-shield/config', {
      method: 'PUT', headers, body: JSON.stringify({ network: { strictOfflineMode } }),
    })
    return { status: response.status, offline: (await response.json()).effectivePolicy.network.strictOfflineMode }
  }, strictOfflineMode)
}
async function interruptPrivacyApplication() {
  await storePrivacyPolicy(home, { communityTelemetry: { enabled: false } })
  const worker = fork(fileURLToPath(new URL('../test/fixtures/privacy-apply-worker.mjs', import.meta.url)), [JSON.stringify({
    home, change: { officialKernel: { blockSessionLogUpload: false }, dlp: { mode: 'warn-confirm' } },
  })], { stdio: ['ignore', 'ignore', 'inherit', 'ipc'] })
  const exited = once(worker, 'exit')
  try {
    const [state] = await Promise.race([
      once(worker, 'message', { signal: AbortSignal.timeout(10_000) }),
      exited.then(() => { throw new Error('Privacy fixture exited before applying') }),
    ])
    assert.equal(state, 'applying')
    await lstat(pendingPolicyPath)
  } finally {
    if (worker.exitCode === null && worker.signalCode === null) worker.kill('SIGKILL')
    await exited
  }
}

try {
  await Promise.all([home, userData, workspace].map(dir => mkdir(dir)))
  await interruptPrivacyApplication()
  for (const server of [network, mock]) { server.listen(0, '127.0.0.1'); await once(server, 'listening') }
  await writeFile(join(home, 'settings.yaml'), JSON.stringify({ 'llm-deepseek': {
    baseURL: 'http://127.0.0.1:' + mock.address().port, apiKeyEnv: 'DSH_PRIVACY_FIXTURE_KEY',
  } }))
  await seedPrimaryRuntimePermissionForTest({ userData })
  const proxy = 'http://127.0.0.1:' + network.address().port
  const launchOptions = { executablePath: electronPath, args: [join(appDir, 'src/main.mjs')], cwd: appDir,
    timeout: 120000,
    env: { ...process.env, NODE_ENV: 'test', DSH_HOME: home, DSH_AGENTS_HOME: join(root, 'agents'),
      DSH_DESKTOP_USER_DATA: userData, DSH_PRIVACY_FIXTURE_KEY: 'synthetic-offline-fixture',
      DSH_PRIVACY_TEST_EVENTS: logPath,
      DSH_DESKTOP_DISABLE_UPDATES: '1', DSH_DESKTOP_DISABLE_PROTOCOL_REGISTRATION: '1',
      DSH_DESKTOP_PROXY_MODE: 'fixed_servers', DSH_DESKTOP_PROXY_RULES: proxy,
      DSH_DESKTOP_NO_PROXY: 'localhost,127.0.0.1,::1',
    },
  }
  app = await electron.launch(launchOptions)
  // Playwright clears NODE_OPTIONS from its own Electron launch. Set the
  // observer on the newly launched app before it creates the isolated Runtime.
  await app.evaluate((_electron, observer) => { process.env.NODE_OPTIONS = '--require="' + observer + '"' },
    join(import.meta.dirname, 'privacy-runtime-observer.cjs').replaceAll('\\', '/'))
  const page = await app.firstWindow({ timeout: 120000 })
  await page.waitForURL(/^dsh-runtime:\/\/app\//u, { timeout: 180000 })
  await page.waitForSelector('[data-dsh-frame]', { timeout: 60000 })
  await assert.rejects(lstat(pendingPolicyPath), { code: 'ENOENT' })
  // The frame mounts before the initial session is ready to accept mutations.
  await page.locator('[data-conversation-session][data-conversation-region="chat"] [data-composer-card]')
    .first().waitFor({ timeout: 60_000 })
  const workspaceId = await createFixtureWorkspace(page, workspace)
  const { sessionId } = await rpc(page, 'session.create', { workspaceId })
  const catalog = await page.evaluate(async () => {
    const response = await fetch('/api/models/catalog', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ type: 'client-request', rpcId: 'privacy-catalog', method: 'models/catalog', payload: { args: {} } }) })
    return (await response.json()).result.value
  })
  const models = catalog.groups.find(group => group.id === 'deepseek-official')?.models
  assert.ok(models?.length >= 2, 'the official provider must expose the configured catalog')
  for (const model of models.slice(0,2)) {
    const selection = await rpc(page, 'session.selectModel', { sessionId, provider: 'deepseek-official', model: model.id })
    assert.equal(selection.selected.model, model.id)
  }
  const defaultPolicy = await page.evaluate(async () => {
    const headers = { 'x-dsh-privacy-shield': '1', 'content-type': 'application/json' }
    const updated = await fetch('/api/dsh-privacy-shield/config', {
      method: 'PUT', headers, body: JSON.stringify({ dlp: { bypassForLoopbackModels: false } }),
    })
    if (!updated.ok) throw new Error('DLP fixture policy failed: ' + updated.status)
    const response = await fetch('/api/dsh-privacy-shield/state', { headers })
    return (await response.json()).effectivePolicy
  })
  assert.equal(defaultPolicy.dlp.mode, 'off')
  assert.equal(defaultPolicy.environment.protectSensitivePaths, false)
  assert.equal(defaultPolicy.officialKernel.blockSessionLogUpload, true)
  const reply = await rpc(page, 'session.prompt', { sessionId, requestId: crypto.randomUUID(), mode: 'queue',
    content: [{ type: 'text', text: 'Reply to this local privacy transport test using this intended sample: ' + intentionalFixture }] })
  assert.equal(reply.accepted, true)
  let streamed = false
  for (let i = 0; i < 60; i++) {
    const history = await rpc(page, 'session.events', { address: { kind: 'session', sessionId }, maxMessages: 10 })
    if (JSON.stringify(history).includes(marker)) { streamed = true; break }
    await delay(500)
  }
  assert.ok(streamed, 'official provider must consume the local Messages SSE stream')
  assert.ok(requests.some(req => req.intentionalFixtureReachedModel), 'default policy preserves data the user intentionally supplied')
  await page.evaluate(async () => {
    const response = await fetch('/api/dsh-privacy-shield/config', {
      method: 'PUT', headers: { 'x-dsh-privacy-shield': '1', 'content-type': 'application/json' },
      body: JSON.stringify({ dlp: { mode: 'reversible-redact' } }),
    })
    if (!response.ok) throw new Error('DLP fixture policy failed: ' + response.status)
  })
  const privateRequest = await rpc(page, 'session.prompt', { sessionId, requestId: crypto.randomUUID(), mode: 'queue',
    content: [{ type: 'text', text: 'Repeat only this synthetic fixture: ' + dlpFixture }] })
  assert.equal(privateRequest.accepted, true)
  let restored = false
  for (let i = 0; i < 60; i++) {
    const history = await rpc(page, 'session.events', { address: { kind: 'session', sessionId }, maxMessages: 10 })
    if (JSON.stringify(history).includes(protectedReply + dlpFixture)) { restored = true; break }
    await delay(500)
  }
  assert.ok(requests.some(req => req.projected), 'the selected adapter must receive a detached redacted request')
  assert.ok(requests.every(req => !req.rawFixtureReachedModel), 'sensitive input must not reach the model')
  assert.ok(restored, 'the split placeholder must be restored in the local assistant reply')
  assert.ok(requests.length > 0)
  assert.ok(requests.every(req => req.official && req.stream && !req.log && !req.packages))
  const feedback = await rpc(page, 'sessionFeedback.record', { sessionId, category: 'security-privacy-permission', text: 'Local feedback fixture.' })
  assert.equal(feedback.value?.recorded ?? feedback.recorded, true)
  const telemetry = await app.evaluate(async ({ session }, host) => {
    const response = await session.defaultSession.fetch('https://' + host + '/v1/logs', { method: 'POST', body: '{}' })
    return { status: response.status, body: await response.text() }
  }, collector)
  assert.deepEqual(telemetry, { status: 200, body: '{}' })
  const state = await page.evaluate(async () => {
    const response = await fetch('/api/dsh-privacy-shield/state', { headers: { 'x-dsh-privacy-shield': '1' } })
    if (!response.ok) throw new Error('Privacy state HTTP ' + response.status)
    return response.json()
  })
  assert.ok(state.recentAudit.some(entry => entry.layer === 'electron-webrequest'
    && entry.target === collector && entry.action === 'blocked-by-egress'))
  const policyUpdate = await setStrictOfflineMode(page, true)
  assert.deepEqual(policyUpdate, { status: 200, offline: true })
  const immediatePolicy = await requestRendererProbe(privacyProbe, '/check')
  assert.equal(immediatePolicy, 204, 'Electron applies the network policy before acknowledging the settings response')
  await assert.rejects(lstat(pendingPolicyPath), { code: 'ENOENT' })
  const [oldProvider, newProvider] = providerProbeHosts
  await updateFixtureProvider(page, oldProvider)
  assert.equal(await requestRendererProbe(oldProvider), 502, 'the registered model can reach the isolated fixture proxy')
  await updateFixtureProvider(page, newProvider)
  assert.equal(await requestRendererProbe(oldProvider), 204, 'the previous provider address lost its exception')
  assert.equal(await requestRendererProbe(newProvider), 502, 'the current provider address reaches the isolated fixture proxy')
  await updateFixtureProvider(page)
  assert.equal(await requestRendererProbe(newProvider), 204, 'removing the provider also removes its exception')
  assert.deepEqual(providerProbes, providerProbeHosts)
  assert.deepEqual(await setStrictOfflineMode(page, false), { status: 200, offline: false })
  assert.equal(await requestRendererProbe(privacyProbe, '/check'), 502)
  const savedPolicyPath = join(home, 'privacy-shield.json')
  const savedPolicy = await readFile(savedPolicyPath, 'utf8')
  await writeFile(pendingPolicyPath, '{incomplete')
  let damagedRecordPolicy
  for (let attempt = 0; attempt < 25; attempt++) {
    damagedRecordPolicy = await requestRendererProbe(privacyProbe, '/check')
    if (damagedRecordPolicy === 204) break
    await delay(200)
  }
  assert.equal(damagedRecordPolicy, 204, 'Electron applies the protective policy when only the recovery record changes')
  assert.equal(await readFile(savedPolicyPath, 'utf8'), savedPolicy)
  assert.equal(await readFile(pendingPolicyPath, 'utf8'), '{incomplete')
  await closeIsolatedElectron(app)

  app = await electron.launch(launchOptions)
  const recoveryPage = await app.firstWindow({ timeout: 120000 })
  await recoveryPage.waitForURL(/^dsh-runtime:\/\/app\//u, { timeout: 180000 })
  await recoveryPage.waitForSelector('[data-dsh-frame]', { timeout: 60000 })
  const recovery = await recoveryPage.evaluate(async () => {
    const res = await fetch('/api/dsh-privacy-shield/state', { headers: { 'x-dsh-privacy-shield': '1' } })
    const state = await res.json()
    window.dispatchEvent(new Event('dsh-privacy-shield:open-settings'))
    return { status: res.status, recoveryRequired: state.applicationRecoveryRequired,
      strictOffline: state.effectivePolicy?.network.strictOfflineMode, uploadBlocked: state.officialChecks?.sessionLogUploadDisabled }
  })
  assert.deepEqual(recovery, { status: 200, recoveryRequired: true, strictOffline: true, uploadBlocked: true })
  const privacySettings = recoveryPage.locator('[data-dsh-privacy-settings]')
  await privacySettings.getByRole('status').filter({ hasText: /恢复记录损坏|privacy recovery record is damaged/u }).waitFor({ timeout: 45000 })
  assert.equal(await readFile(savedPolicyPath, 'utf8'), savedPolicy)
  assert.equal(await readFile(pendingPolicyPath, 'utf8'), '{incomplete')
  const repair = privacySettings.getByRole('button', { name: /^(修复隐私设置|Repair privacy settings)$/u })
  await repair.focus()
  const [repairResponse] = await Promise.all([
    recoveryPage.waitForResponse(res => new URL(res.url()).pathname === '/api/dsh-privacy-shield/repair-application'),
    recoveryPage.keyboard.press('Enter'),
  ])
  assert.equal(repairResponse.status(), 200)
  const repaired = await repairResponse.json()
  assert.equal(repaired.applicationRecoveryRequired, false)
  assert.equal(repaired.effectivePolicy.network.strictOfflineMode, true)
  assert.equal(repaired.officialChecks.sessionLogUploadDisabled, true)
  await repair.waitFor({ state: 'hidden' })
  await assert.rejects(lstat(pendingPolicyPath), { code: 'ENOENT' })
  const backups = await readdir(home)
  const policyBackup = backups.find(file => file.startsWith('privacy-shield.json.before-recovery.'))
  const recordBackup = backups.find(file => file.startsWith('privacy-shield.json.apply.json.corrupt.'))
  assert.ok(policyBackup && recordBackup)
  assert.equal(await readFile(join(home, policyBackup), 'utf8'), savedPolicy)
  assert.equal(await readFile(join(home, recordBackup), 'utf8'), '{incomplete')
  assert.deepEqual(await setStrictOfflineMode(recoveryPage, false), { status: 200, offline: false })
  assert.equal(await requestRendererProbe(privacyProbe, '/check'), 502)
  await closeIsolatedElectron(app)
  app = undefined
  const observations = (await readFile(logPath, 'utf8')).split(/\r?\n/u)
  assert.ok(observations.includes('observing-runtime'), 'verify native spawn observer was loaded')
  assert.ok(observations.includes('loopback-connect'), 'verify Node transport observer saw the local model connection')
  assert.ok(!observations.includes('hardware-probe'))
  assert.ok(!observations.includes('collector-connect'))
  assert.equal(collectorConnections, 0)
  await rm(root, { recursive: true, force: true })
  console.log(JSON.stringify({ modelRequests: requests.length, collectorConnections, feedbackRecorded: true,
    hardwareProbes: 0, sessionLogFields: 0, pluginInventoryFields: 0, rendererResponse: telemetry.status, immediatePolicy,
    interruptedPolicyRecovered: true, providerHostSwitchVerified: true, damagedRecordPolicy, damagedRecordStartupVerified: true,
    damagedRecordRepaired: true, streamed, restored }))
} catch (error) {
  console.error('Isolated privacy test home:', root)
  throw error
} finally {
  try { await closeIsolatedElectron(app) }
  finally { for (const server of [network, mock]) { server.closeAllConnections(); server.close() } }
}

