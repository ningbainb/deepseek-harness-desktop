import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import electronPath from 'electron'
import { _electron as electron } from 'playwright'

import { dismissKnownStartupNotices } from './dismiss-onboarding-fixture.mjs'
import { seedPrimaryRuntimePermissionForTest } from './primary-runtime-permission-fixture.mjs'

const appDir = resolve(fileURLToPath(new URL('..', import.meta.url)))
const appPath = resolve(process.env.DSH_DESKTOP_E2E_EXECUTABLE
  ?? join(appDir, 'dist', 'win-unpacked', 'DeepSeek Harness Desktop.exe'))
// The default path is the physical same-LAN acceptance run. The loopback
// mode exercises the exact packaged remote authorization surface when the
// official DSH runtime rejects all-interface binding; it never changes the
// production Host configuration or bypasses that guard.
const source = process.argv.includes('--source')
const loopbackMode = source || process.argv.includes('--loopback')
const runtimeHost = loopbackMode ? '127.0.0.1' : '0.0.0.0'
const temporary = await mkdtemp(join(tmpdir(), 'dsh-packaged-remote-lan-'))
const userData = join(temporary, 'user-data')
const dshHome = join(temporary, 'dsh-home')
const workspaceAPath = join(temporary, 'workspace-a')
const workspaceBPath = join(temporary, 'workspace-b')
let app
const model = 'mobile-fixture'
const provider = createServer((req, res) => {
  req.resume()
  if (req.url === '/v1/models') {
    res.writeHead(200, { 'content-type': 'application/json' })
    return res.end(JSON.stringify({ object: 'list', data: [{ id: model, object: 'model' }] }))
  }
  if (req.url !== '/v1/chat/completions') return res.writeHead(404).end()
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  const choices = [{ index: 0, delta: { role: 'assistant', content: 'Local reply' }, finish_reason: 'stop' }]
  res.end('data: ' + JSON.stringify({ id: randomUUID(), object: 'chat.completion.chunk', model, choices }) + '\n\ndata: [DONE]\n\n')
})

async function launch() {
  await seedPrimaryRuntimePermissionForTest({ userData })
  const instance = await electron.launch({
    executablePath: source ? electronPath : appPath,
    args: [...(source ? [join(appDir, 'src/main.mjs')] : []), '--force-renderer-accessibility'],
    cwd: appDir,
    env: {
      ...process.env,
      DSH_DESKTOP_USER_DATA: userData,
      DSH_DESKTOP_DISABLE_UPDATES: '1',
      DSH_DESKTOP_VERIFY_UPDATER: '0',
      DSH_DESKTOP_REMOTE_HOST: runtimeHost,
      DSH_HOME: dshHome,
      DSH_AGENTS_HOME: join(userData, 'agents'),
      DSH_DESKTOP_DISABLE_PROTOCOL_REGISTRATION: '1',
      DSH_MOBILE_FIXTURE_KEY: 'offline-fixture',
    },
  })
  // Retain the handle before any readiness assertion so a failed startup
  // still reaches the cleanup path below.
  app = instance
  const electronProcess = instance.process()
  electronProcess.stdout?.on('data', chunk => process.stderr.write(String(chunk)))
  electronProcess.stderr?.on('data', chunk => process.stderr.write(String(chunk)))
  const page = await instance.firstWindow()
  const errors = []
  page.on('pageerror', error => errors.push(`pageerror:${error.message}`))
  page.on('console', message => {
    if (message.type() !== 'error') return
    if (/style-src 'self'/u.test(message.text())) return
    const sourceUrl = message.location().url
    const path = URL.canParse(sourceUrl) && /^https?:/.test(sourceUrl) ? new URL(sourceUrl).pathname : ''
    errors.push(`console:${message.text()} ${path}`)
  })
  try {
    // Explicit Remote Gateway mode is HTTP even though the default local mode
    // uses the no-port dsh-runtime scheme.
    await page.waitForURL(/^http:\/\/127\.0\.0\.1:\d+\//u, { timeout: 120_000 })
  } catch (error) {
    const diagnostic = await page.evaluate(async () => ({
      url: location.href,
      title: document.querySelector('#status-title')?.textContent ?? '',
      detail: document.querySelector('#status-detail')?.textContent ?? '',
      status: await window.dshDesktop?.getStatus?.().catch?.(() => undefined),
      repair: await window.dshDesktop?.getRepairStatus?.().catch?.(() => undefined),
    })).catch(() => undefined)
    console.error(`packaged startup diagnostic: ${JSON.stringify(diagnostic)}`)
    throw error
  }
  await page.waitForSelector('#dsh-desktop-window-chrome', { timeout: 120_000 })
  await dismissKnownStartupNotices(page)
  return { instance, page, errors }
}

async function requestJson(url, options = {}) {
  const headers = { ...(options.cookie ? { cookie: options.cookie } : {}) }
  let body
  if (options.body !== undefined) {
    headers['content-type'] = 'application/json'
    body = JSON.stringify(options.body)
  }
  const response = await fetch(url, {
    method: options.method ?? 'GET',
    redirect: 'error',
    signal: AbortSignal.timeout(15_000),
    headers,
    ...(body === undefined ? {} : { body }),
  })
  const text = await response.text()
  let data
  try { data = JSON.parse(text) } catch { data = undefined }
  return { response, status: response.status, data, text }
}

async function rpc(origin, method, payload, { mobile = false, cookie } = {}) {
  const prefix = mobile ? '/m/api' : '/api'
  const endpoint = mobile ? method : method.replace('.', '/')
  const requestField = method === 'session.list' ? '_request' : 'request'
  return requestJson(`${origin}${prefix}/${endpoint}`, {
    method: 'POST',
    cookie,
    body: {
      type: 'client-request',
      rpcId: randomUUID(),
      method: endpoint,
      payload: mobile ? payload : { args: { [requestField]: payload } },
    },
  })
}

function rpcValue(result, label) {
  assert.equal(result.status, 200, `${label}: HTTP ${result.status} ${result.text.slice(0, 240)}`)
  assert.equal(result.data?.type, 'server-response', `${label}: missing server response envelope`)
  assert.equal(result.data?.result?.ok, true, `${label}: RPC was denied or failed`)
  return result.data.result.value
}

function cookieFromAccept(result) {
  const setCookie = result.response.headers.get('set-cookie') ?? ''
  const match = /(?:^|,\s*)dsh_pair=([^;]+)/u.exec(setCookie)
  assert.ok(match, 'pair accept did not set a device cookie')
  return `dsh_pair=${match[1]}`
}

async function waitForSearch(origin, cookie, query, sessionId) {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const result = await rpc(origin, 'session.search', { query }, { mobile: true, cookie })
    const { items } = rpcValue(result, 'paired session search')
    if (items.some(item => item.sessionId === sessionId && item.snippet.includes(query))) return 'found'
    await new Promise(resolveDelay => setTimeout(resolveDelay, 250))
  }
  return 'not-found'
}

/** Read one packaged SSE stream until the server closes it, with a bound. */
async function readSseUntilClose(response, timeoutMs = 5_000) {
  const reader = response.body?.getReader()
  assert.ok(reader, 'packaged SSE response did not expose a readable body')
  const decoder = new TextDecoder()
  let data = ''
  try {
    for (;;) {
      const chunk = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('packaged SSE did not close within the timeout')), timeoutMs)
        reader.read().then(value => {
          clearTimeout(timer)
          resolve(value)
        }, error => {
          clearTimeout(timer)
          reject(error)
        })
      })
      if (chunk.done) return data + decoder.decode()
      data += decoder.decode(chunk.value, { stream: true })
    }
  } finally {
    await reader.cancel().catch(() => {})
  }
}

try {
  await mkdir(workspaceAPath, { recursive: true })
  await mkdir(workspaceBPath, { recursive: true })

  await new Promise(resolve => provider.listen(0, '127.0.0.1', resolve))
  await mkdir(dshHome, { recursive: true })
  await writeFile(join(dshHome, 'settings.yaml'), JSON.stringify({
    'llm-pi-ai': { providers: { [model]: {
      api: 'openai-completions', baseURL: 'http://127.0.0.1:' + provider.address().port + '/v1',
      apiKeyEnv: 'DSH_MOBILE_FIXTURE_KEY', displayName: 'Mobile fixture', models: [{ id: model, name: 'Mobile fixture' }],
    } } },
  }))
  const launched = await launch()
  app = launched.instance
  const loopbackOrigin = new URL(await launched.page.url()).origin
  const port = new URL(loopbackOrigin).port
  const desktopCookie = (await launched.page.context().cookies(loopbackOrigin))
    .map(({ name, value }) => `${name}=${value}`)
    .join('; ')
  assert.notEqual(desktopCookie, '', 'authenticated desktop browser cookie was not issued')
  const ownerRequest = (path, body) => requestJson(loopbackOrigin + path, { method: 'POST', cookie: desktopCookie, body })

  // Pairing deliberately refuses to mint a dead loopback-only QR by default.
  // For the packaged authorization run, configure the documented manual
  // publicBaseUrl seam to a secure, non-routable origin in the isolated test
  // profile. The current security contract rejects cleartext public origins;
  // the URL is used only to satisfy QR construction while all test traffic
  // stays on the real packaged loopback /m/api and SSE handlers.
  if (loopbackMode) {
    const described = await ownerRequest('/api/dsh-web-ui-settings/describe', {})
    assert.equal(described.status, 200, `settings bridge unavailable: ${described.text.slice(0, 240)}`)
    const remoteNamespace = described.data?.value?.namespaces?.find(entry => entry.ns === 'remote-web-ui')
    assert.ok(remoteNamespace, 'remote-web-ui settings namespace was not exposed')
    const configured = await ownerRequest('/api/dsh-web-ui-settings/mutate', {
      ns: 'remote-web-ui',
      ops: [{ op: 'set', path: ['publicBaseUrl'], value: 'https://packaged-loopback.invalid' }],
      expectedRevision: remoteNamespace.revision,
    })
    assert.equal(configured.status, 200, `loopback publicBaseUrl mutation failed: ${configured.text.slice(0, 240)}`)
    assert.equal(configured.data?.ok, true, 'loopback publicBaseUrl was rejected')
    await new Promise(resolveDelay => setTimeout(resolveDelay, 100))
  }

  // The first issue call is intentionally only a LAN capability probe. The
  // token is replaced immediately before each real A/B pairing below.
  const probeIssue = await ownerRequest('/api/pair/issue', {})
  assert.equal(probeIssue.status, 200, `LAN bind was not active: ${probeIssue.text.slice(0, 240)}`)
  const lanAddresses = Array.isArray(probeIssue.data?.lanAddresses)
    ? probeIssue.data.lanAddresses
    : []

  let lanAddress = '127.0.0.1'
  if (!loopbackMode) {
    assert.ok(lanAddresses.length > 0, 'no LAN address was advertised')
    lanAddress = undefined
    for (const candidate of lanAddresses) {
      const candidateOrigin = `http://${candidate}:${port}`
      const status = await requestJson(`${candidateOrigin}/api/pair/status`).catch(() => undefined)
      if (status?.status === 200) {
        lanAddress = candidate
        break
      }
    }
    assert.ok(lanAddress, `advertised LAN addresses were not reachable: ${JSON.stringify(lanAddresses)}`)
  }
  const lanOrigin = loopbackMode ? loopbackOrigin : `http://${lanAddress}:${port}`

  const workspaceA = rpcValue(await rpc(loopbackOrigin, 'workspace.create', { path: workspaceAPath }, { cookie: desktopCookie }), 'workspace A create')
  const workspaceB = rpcValue(await rpc(loopbackOrigin, 'workspace.create', { path: workspaceBPath }, { cookie: desktopCookie }), 'workspace B create')
  const workspaceAId = workspaceA.workspace.workspaceId
  const workspaceBId = workspaceB.workspace.workspaceId
  assert.notEqual(workspaceAId, workspaceBId)

  async function pair(workspaceId) {
    const issued = await ownerRequest('/api/pair/issue', {
      workspaceId,
      ...(loopbackMode ? {} : { address: lanAddress }),
    })
    assert.equal(issued.status, 200, 'pair issue failed')
    assert.equal(typeof issued.data?.token, 'string')
    const accepted = await requestJson(`${lanOrigin}/api/pair/accept`, {
      method: 'POST',
      body: { token: issued.data.token },
    })
    assert.equal(accepted.status, 200, `pair accept failed: ${accepted.text.slice(0, 240)}`)
    const reused = await requestJson(`${lanOrigin}/api/pair/accept`, {
      method: 'POST', body: { token: issued.data.token },
    })
    assert.equal(reused.status, 409, 'a pairing token must be single-use')
    const cookie = cookieFromAccept(accepted)
    const heartbeat = await requestJson(`${lanOrigin}/api/pair/heartbeat`, { method: 'POST', cookie, body: {} })
    assert.equal(heartbeat.status, 200)
    return { cookie, deviceId: accepted.data.deviceId }
  }

  const unpaired = await rpc(lanOrigin, 'mobile.preferences', {}, { mobile: true })
  assert.equal(unpaired.status, 403)
  assert.equal((await requestJson(lanOrigin + '/m')).status, 200)
  assert.equal((await requestJson(lanOrigin + '/m/mobile.js')).status, 200)
  const deviceA = await pair(workspaceAId)
  const deviceB = await pair(workspaceBId)
  assert.notEqual(deviceA.cookie, deviceB.cookie)
  const admin = await requestJson(lanOrigin + '/api/pair/devices', { cookie: deviceA.cookie })
  assert.ok([401, 403].includes(admin.status), 'the pairing cookie is not a desktop credential')

  const workspacesA = rpcValue(await rpc(lanOrigin, 'workspace.list', {}, { mobile: true, cookie: deviceA.cookie }), 'A workspace list')
  const workspacesB = rpcValue(await rpc(lanOrigin, 'workspace.list', {}, { mobile: true, cookie: deviceB.cookie }), 'B workspace list')
  assert.deepEqual(workspacesA.items.map(item => item.workspaceId), [workspaceAId])
  assert.deepEqual(workspacesB.items.map(item => item.workspaceId), [workspaceBId])

  const crossCreate = await rpc(lanOrigin, 'session.create', { workspaceId: workspaceBId }, { mobile: true, cookie: deviceA.cookie })
  assert.equal(crossCreate.status, 200)
  assert.equal(crossCreate.data?.result?.ok, false, 'A could create a session in B workspace')

  const sessionA = rpcValue(await rpc(lanOrigin, 'session.create', { workspaceId: workspaceAId }, { mobile: true, cookie: deviceA.cookie }), 'A session create').sessionId
  const sessionB = rpcValue(await rpc(lanOrigin, 'session.create', { workspaceId: workspaceBId }, { mobile: true, cookie: deviceB.cookie }), 'B session create').sessionId
  assert.notEqual(sessionA, sessionB)

  rpcValue(await rpc(lanOrigin, 'session.rename', { sessionId: sessionA, title: 'LAN-A-unique' }, { mobile: true, cookie: deviceA.cookie }), 'A rename')
  rpcValue(await rpc(lanOrigin, 'session.rename', { sessionId: sessionB, title: 'LAN-B-unique' }, { mobile: true, cookie: deviceB.cookie }), 'B rename')
  rpcValue(await rpc(lanOrigin, 'session.history', { sessionId: sessionA }, { mobile: true, cookie: deviceA.cookie }), 'A history')
  const crossHistory = await rpc(lanOrigin, 'session.history', { sessionId: sessionA }, { mobile: true, cookie: deviceB.cookie })
  assert.equal(crossHistory.status, 200)
  assert.equal(crossHistory.data?.result?.ok, false, 'B could read A history')

  const sessionListA = rpcValue(await rpc(lanOrigin, 'session.list', {}, { mobile: true, cookie: deviceA.cookie }), 'A session list')
  const sessionListB = rpcValue(await rpc(lanOrigin, 'session.list', {}, { mobile: true, cookie: deviceB.cookie }), 'B session list')
  assert.deepEqual(sessionListA.items.map(item => item.sessionId), [sessionA])
  assert.deepEqual(sessionListB.items.map(item => item.sessionId), [sessionB])

  // Search an actual message on the local fixture provider. A disabled
  // index must not pass as a successful migration of a fresh profile.
  const local = rpcValue(await rpc(lanOrigin, 'session.selectModel', {
    sessionId: sessionA, provider: model, model,
  }, { mobile: true, cookie: deviceA.cookie }), 'A fixture model')
  assert.equal(local.selected.provider, model)
  assert.equal(local.selected.model, model)
  const searchMarker = `packaged-remote-search-${randomUUID()}`
  const markerSend = rpcValue(await rpc(lanOrigin, 'session.prompt', {
    sessionId: sessionA,
    mode: 'queue',
    content: [{ type: 'text', text: searchMarker }],
  }, { mobile: true, cookie: deviceA.cookie }), 'A search marker send')
  assert.equal(markerSend.accepted, true)
  const searchResult = await waitForSearch(lanOrigin, deviceA.cookie, searchMarker, sessionA)
  assert.equal(searchResult, 'found', 'A search did not return its own message session')
  const phonePage = rpcValue(await rpc(lanOrigin, 'session.history', { sessionId: sessionA },
    { mobile: true, cookie: deviceA.cookie }), 'A history after prompt')
  const phoneInputs = phonePage.events.filter(entry => entry.event.type === 'user/message')
  assert.equal(phoneInputs.length, 1, 'one mobile prompt must not create bubbles for kernel context')
  assert.equal(phoneInputs[0].event.data.content[0].text, searchMarker)
  const searchBForA = rpcValue(await rpc(lanOrigin, 'session.search', { query: searchMarker },
    { mobile: true, cookie: deviceB.cookie }), 'B scoped search')
  assert.deepEqual(searchBForA, { items: [], hasMore: false }, 'B search exposed a message from A')

  const sendA = rpcValue(await rpc(lanOrigin, 'session.prompt', {
    sessionId: sessionA,
    mode: 'queue',
    content: [{ type: 'text', text: '/model' }],
  }, { mobile: true, cookie: deviceA.cookie }), 'A slash-command send')
  assert.equal(sendA.accepted, true)

  const modelsA = rpcValue(await rpc(lanOrigin, 'session.models', { sessionId: sessionA }, { mobile: true, cookie: deviceA.cookie }), 'A model read')
  assert.equal(typeof modelsA.current?.provider, 'string')
  assert.equal(typeof modelsA.current?.model, 'string')
  const selectedA = rpcValue(await rpc(lanOrigin, 'session.selectModel', {
    sessionId: sessionA,
    provider: modelsA.current.provider,
    model: modelsA.current.model,
    ...(modelsA.current.reasoningEffort === undefined ? {} : { reasoningEffort: modelsA.current.reasoningEffort }),
  }, { mobile: true, cookie: deviceA.cookie }), 'A model select')
  assert.equal(selectedA.selected.provider, modelsA.current.provider)
  assert.equal(selectedA.selected.model, modelsA.current.model)

  const eventsResponse = await fetch(`${lanOrigin}/m/api/events.mux`, {
    headers: { cookie: deviceA.cookie },
  })
  assert.equal(eventsResponse.status, 200, `A SSE open failed: HTTP ${eventsResponse.status}`)
  assert.match(eventsResponse.headers.get('content-type') ?? '', /text\/event-stream/u)
  const sseClosed = readSseUntilClose(eventsResponse)
  await new Promise(resolveDelay => setTimeout(resolveDelay, 100))

  const revokeStartedAt = performance.now()
  const revoked = await ownerRequest('/api/pair/device/revoke', { deviceId: deviceA.deviceId })
  assert.equal(revoked.status, 200, 'device A revoke failed')
  const sseData = await sseClosed
  const sseCloseMs = Math.round(performance.now() - revokeStartedAt)
  assert.ok(sseCloseMs <= 2_000, `device A SSE closed too slowly after revoke: ${String(sseCloseMs)}ms`)
  assert.equal(sseData.includes(sessionB), false, 'A SSE received a B session identity')
  const afterRevokeA = await rpc(lanOrigin, 'mobile.preferences', {}, { mobile: true, cookie: deviceA.cookie })
  const afterRevokeB = await rpc(lanOrigin, 'mobile.preferences', {}, { mobile: true, cookie: deviceB.cookie })
  assert.equal(afterRevokeA.status, 403, 'revoked device A remained authorized')
  assert.equal(afterRevokeB.status, 200, 'device B was affected by A revoke')

  assert.deepEqual(launched.errors, [], JSON.stringify(launched.errors))
  console.log(JSON.stringify({
    bind: { host: runtimeHost, loopbackOrigin, lanAddress, lanReachable: true, physicalLan: !loopbackMode },
    pairing: { distinctDevices: true, workspaceScoped: true },
    isolation: { workspaceList: true, sessionList: true, historyDenied: true, search: 'scoped', searchScoped: true, crossWorkspaceCreateDenied: true },
    remoteOperations: { send: true, modelRead: true, modelSelect: true, rename: true },
    revoke: { deviceADeniedImmediately: true, deviceBStillAuthorized: true, sseClosedImmediately: true, sseCloseMs },
    pageErrorCount: launched.errors.length,
  }, null, 2))
} finally {
  if (app !== undefined) {
    let electronProcess
    try {
      electronProcess = app.process()
    } catch {
      electronProcess = undefined
    }
    await app.close().catch(() => {})
    if (electronProcess !== undefined && electronProcess.exitCode === null) electronProcess.kill()
  }
  provider.closeAllConnections()
  await new Promise(resolve => provider.close(resolve))
  if (process.env.DSH_KEEP_TEMP === '1') {
    console.error(`temporary retained: ${temporary}`)
  } else {
    for (let attempt = 0; attempt < 10; attempt += 1) {
      try {
        await rm(temporary, { recursive: true, force: true })
        break
      } catch (error) {
        if (attempt === 9) {
          console.error(`temporary cleanup deferred: ${error instanceof Error ? error.code ?? error.message : String(error)}`)
          break
        }
        await new Promise(resolveDelay => setTimeout(resolveDelay, 500))
      }
    }
  }
}
