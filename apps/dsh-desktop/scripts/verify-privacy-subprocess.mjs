import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { _electron as electron } from 'playwright'
import electronPath from 'electron'
import { closeIsolatedElectron } from './electron-cleanup-fixture.mjs'
import { seedPrimaryRuntimePermissionForTest } from './primary-runtime-permission-fixture.mjs'

const dir = join(import.meta.dirname, '..')
const root = await mkdtemp(join(tmpdir(), 'dsh-mcp-proxy-e2e-'))
const home = join(root, 'home'), userData = join(root, 'user-data'), records = join(root, 'attempts.jsonl')
const hosts = ['127.0.0.2', '127.0.0.3']
const requests = [0, 0]
const servers = []
let app
try {
  await Promise.all([mkdir(home), mkdir(userData)])
  const urls = []
  for (const [index, host] of hosts.entries()) {
    const server = createServer((_req, res) => { requests[index]++; res.end('ok') }).listen(0, host)
    servers.push(server)
    await once(server, 'listening')
    urls.push('http://' + host + ':' + server.address().port)
  }
  await writeFile(records, '')
  await writeFile(join(home, 'cordis.patch.yml'), JSON.stringify([{ id: 'mcp-manager', config: {
    servers: { privacyProbe: { enabled: true, transport: 'stdio', command: process.execPath,
      args: [join(import.meta.dirname, 'privacy-mcp-server-fixture.mjs'), records, ...urls] } },
  } }]))
  await seedPrimaryRuntimePermissionForTest({ userData })
  const env = { ...process.env }
  for (const name of Object.keys(env)) if (/^(?:(?:all|https?|no)_proxy|node_use_env_proxy)$/iu.test(name)) delete env[name]
  app = await electron.launch({ executablePath: electronPath, args: [join(dir, 'src/main.mjs')], cwd: dir, timeout: 120000,
    env: { ...env, NODE_ENV: 'test', DSH_HOME: home, DSH_DESKTOP_USER_DATA: userData, DSH_AGENTS_HOME: join(root, 'agents'),
      DSH_DESKTOP_PROXY_MODE: 'direct', DSH_DESKTOP_DISABLE_UPDATES: '1', DSH_DESKTOP_DISABLE_PROTOCOL_REGISTRATION: '1',
      PRIVACY_PROXY_FIXTURE_SECRET: 'synthetic-only',
    } })
  const page = await app.firstWindow({ timeout: 120000 })
  await page.waitForURL(/^dsh-runtime:\/\/app\//u, { timeout: 180000 })
  await page.waitForSelector('[data-dsh-frame]', { timeout: 60000 })
  async function privacy(action, change) {
    return page.evaluate(async ({ action, change }) => {
      const response = await fetch('/api/dsh-privacy-shield/' + action, { method: change ? 'PUT' : 'GET',
        headers: { 'x-dsh-privacy-shield': '1', 'content-type': 'application/json' },
        body: change ? JSON.stringify(change) : undefined })
      if (!response.ok) throw new Error('Privacy route failed ' + response.status)
      return response.json()
    }, { action, change })
  }
  async function restart() {
    const result = await page.evaluate(async () => {
      const endpoint = 'mcpManager/restart'
      const res = await fetch('/api/' + endpoint, { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ type: 'client-request', rpcId: crypto.randomUUID(), method: endpoint, payload: { args: { name: 'privacyProbe' } } }) })
      return (await res.json()).result
    })
    assert.equal(result.ok, true, JSON.stringify(result))
  }
  async function readAttempt(n) {
    for (let retry = 0; retry < 80; retry++) {
      const rows = (await readFile(records, 'utf8')).trim().split('\n').filter(Boolean).map(line => JSON.parse(line))
      if (rows.length >= n) return rows[n - 1]
      await delay(250)
    }
    throw new Error('MCP transport did not start child #' + n)
  }
  const initial = await readAttempt(1)
  assert.deepEqual(initial.statuses, [200, 200])
  assert.equal(initial.httpLoopback, false)
  assert.equal(initial.httpsLoopback, false)
  await privacy('config', { network: { subprocessAllowedHosts: [hosts[0]], subprocessProxyEnabled: true } })
  await restart()
  const restricted = await readAttempt(2)
  assert.deepEqual(restricted.statuses, [200, 403], JSON.stringify(restricted))
  assert.equal(restricted.httpLoopback, true)
  assert.equal(restricted.httpsLoopback, true)
  const { recentAudit } = await privacy('state')
  for (const [index, host] of hosts.entries()) {
    assert.ok(recentAudit.some(entry => entry.layer === 'subprocess-proxy' && entry.target === host
      && entry.action === (index === 0 ? 'allowed' : 'blocked-by-egress')))
  }
  await privacy('config', { network: { subprocessProxyEnabled: false } })
  await restart()
  const restored = await readAttempt(3)
  assert.equal(restored.httpLoopback, false)
  assert.equal(restored.httpsLoopback, false)
  assert.deepEqual(restored.statuses, [200, 200])
  assert.deepEqual(requests, [3, 2], 'the denied request must never reach its upstream')
  assert.equal(new Set([initial.pid, restricted.pid, restored.pid]).size, 3)
  for (const run of [initial, restricted, restored]) assert.equal(run.ambientSecretVisible, false)
  await closeIsolatedElectron(app)
  app = undefined
  await rm(root, { recursive: true, force: true })
  console.log(JSON.stringify({ direct: initial.statuses, proxied: restricted.statuses, restored: restored.statuses, requests, auditVerified: true }))
} catch (error) {
  console.error('Isolated MCP fixture:', root)
  throw error
} finally {
  try { await closeIsolatedElectron(app) }
  finally { for (const server of servers) { server.closeAllConnections(); server.close() } }
}

