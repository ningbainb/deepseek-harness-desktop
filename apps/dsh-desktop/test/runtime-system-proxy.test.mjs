import assert from 'node:assert/strict'
import http from 'node:http'
import { createRequire } from 'node:module'
import test from 'node:test'

import {
  installRuntimeSystemProxy,
  matchesWindowsProxyBypass,
  parseWindowsInternetSettingsRegistry,
  resolveWindowsSystemProxyUrl,
} from '../src/runtime-system-proxy.mjs'
import { createPrivacyAudit, installNodePrivacyGuard } from '../src/runtime-privacy-egress-guard.mjs'
import { defaultPrivacyPolicy } from '../src/runtime-privacy-policy.mjs'

const require = createRequire(import.meta.url)

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject)
      resolve(server.address().port)
    })
  })
}

function closeServer(server) {
  return new Promise(resolve => server.close(() => resolve()))
}

test('parseWindowsInternetSettingsRegistry parses enabled bare host:port, per-scheme, and disabled entries', () => {
  const bare = parseWindowsInternetSettingsRegistry(`
HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings
    ProxyEnable    REG_DWORD    0x1
    ProxyServer    REG_SZ    127.0.0.1:7897
    ProxyOverride    REG_SZ    localhost;127.*;192.168.*;*.local;<local>
`)
  assert.deepEqual(bare, {
    http: 'http://127.0.0.1:7897',
    https: 'http://127.0.0.1:7897',
    bypass: ['localhost', '127.*', '192.168.*', '*.local', '<local>'],
  })

  const disabled = parseWindowsInternetSettingsRegistry(`
    ProxyEnable    REG_DWORD    0x0
    ProxyServer    REG_SZ    127.0.0.1:7897
`)
  assert.equal(disabled, undefined)

  const perScheme = parseWindowsInternetSettingsRegistry(`
    ProxyEnable    REG_DWORD    0x1
    ProxyServer    REG_SZ    http=127.0.0.1:8080;https=http://127.0.0.1:8443;socks=127.0.0.1:1080
`)
  assert.deepEqual(perScheme, {
    http: 'http://127.0.0.1:8080',
    https: 'http://127.0.0.1:8443',
    bypass: [],
  })

  assert.equal(parseWindowsInternetSettingsRegistry(`
    ProxyEnable    REG_DWORD    0x1
    ProxyServer    REG_SZ    socks=127.0.0.1:1080
`), undefined)

  assert.equal(parseWindowsInternetSettingsRegistry(`
    ProxyEnable    REG_DWORD    0x1
    ProxyServer    REG_SZ    not a valid proxy:::
`), undefined)

  assert.equal(parseWindowsInternetSettingsRegistry(`
    ProxyEnable    REG_DWORD    0x1
    ProxyServer    REG_SZ    
`), undefined)
})

test('matchesWindowsProxyBypass and resolveWindowsSystemProxyUrl honor loopback, <local>, and wildcards', () => {
  const bypass = ['192.168.*', '*.local', '<local>']
  assert.equal(matchesWindowsProxyBypass('http://localhost:3000/x', []), true)
  assert.equal(matchesWindowsProxyBypass('http://127.0.0.1:8080/x', []), true)
  assert.equal(matchesWindowsProxyBypass('http://[::1]:8080/x', []), true)
  assert.equal(matchesWindowsProxyBypass('http://intranet/api', bypass), true)
  assert.equal(matchesWindowsProxyBypass('http://192.168.1.5:8000', bypass), true)
  assert.equal(matchesWindowsProxyBypass('https://printer.local', bypass), true)
  assert.equal(matchesWindowsProxyBypass('https://api.1521003.xyz/v1/models', bypass), false)

  const config = { http: 'http://127.0.0.1:8080', https: 'http://127.0.0.1:8443', bypass }
  assert.equal(resolveWindowsSystemProxyUrl(config, 'https://api.1521003.xyz/v1/models'), 'http://127.0.0.1:8443')
  assert.equal(resolveWindowsSystemProxyUrl(config, 'http://api.1521003.xyz/v1/models'), 'http://127.0.0.1:8080')
  assert.equal(resolveWindowsSystemProxyUrl(config, 'https://127.0.0.1:8443/local'), undefined)
  assert.equal(resolveWindowsSystemProxyUrl(config, 'ftp://api.1521003.xyz/file'), undefined)
})

test('installRuntimeSystemProxy routes external traffic, bypasses loopback, refreshes live, and composes with privacy guard', async () => {
  const undici = require('undici')
  const original = undici.getGlobalDispatcher()
  const proxiedRequests = []

  const proxyServer = http.createServer((req, res) => {
    proxiedRequests.push(req.url)
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ via: 'system-proxy', url: req.url }))
  })
  const localServer = http.createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ via: 'direct-loopback' }))
  })
  const proxyPort = await listen(proxyServer)
  const localPort = await listen(localServer)

  let fakeNow = 1_000
  let proxyConfig = { http: `http://127.0.0.1:${proxyPort}`, https: `http://127.0.0.1:${proxyPort}`, bypass: ['<local>'] }
  const systemProxy = await installRuntimeSystemProxy({
    platform: 'win32',
    readProxy: async () => proxyConfig,
    ttlMs: 1_000,
    now: () => fakeNow,
    undiciModule: undici,
  })
  const policy = defaultPrivacyPolicy()
  const audit = createPrivacyAudit()
  const releaseGuard = installNodePrivacyGuard({ getConfig: () => policy, audit })

  try {
    assert.equal(systemProxy.proxyForUrl('https://api.1521003.xyz/v1/models'), `http://127.0.0.1:${proxyPort}`)

    const proxiedRes = await fetch('http://relay.fixture.invalid/v1/models')
    assert.equal(proxiedRes.status, 200)
    assert.deepEqual(await proxiedRes.json(), { via: 'system-proxy', url: 'http://relay.fixture.invalid/v1/models' })
    assert.equal(proxiedRequests.length, 1)

    const localRes = await fetch(`http://127.0.0.1:${localPort}/health`)
    assert.equal(localRes.status, 200)
    assert.deepEqual(await localRes.json(), { via: 'direct-loopback' })
    assert.equal(proxiedRequests.length, 1)

    // Privacy Shield egress guard still inspects the real hostname BEFORE proxy routing.
    policy.network.strictOfflineMode = true
    const blockedRes = await fetch('http://blocked.fixture.invalid/v1/models')
    assert.equal(blockedRes.status, 204)
    assert.equal(proxiedRequests.length, 1)

    // Flipping registry off refreshes after TTL without restarting the Runtime.
    proxyConfig = undefined
    fakeNow += 2_000
    policy.network.strictOfflineMode = false
    await assert.rejects(() => fetch('http://nonexistent.fixture.invalid/v1/models'))
    assert.equal(systemProxy.proxyForUrl('https://api.1521003.xyz/v1/models'), undefined)
    assert.equal(proxiedRequests.length, 1)
  } finally {
    await releaseGuard()
    await systemProxy.close()
    assert.equal(undici.getGlobalDispatcher(), original)
    await closeServer(proxyServer)
    await closeServer(localServer)
  }
})

test('installRuntimeSystemProxy is a no-op when disabled, non-win32, or explicit proxy is active', async () => {
  const undici = require('undici')
  const original = undici.getGlobalDispatcher()
  let reads = 0
  const readProxy = async () => { reads++; return { http: 'http://127.0.0.1:7897', https: 'http://127.0.0.1:7897', bypass: [] } }
  for (const options of [
    { platform: 'darwin', readProxy, undiciModule: undici },
    { platform: 'win32', disabled: true, readProxy, undiciModule: undici },
    { platform: 'win32', hasExplicitProxy: true, readProxy, undiciModule: undici },
  ]) {
    const handle = await installRuntimeSystemProxy(options)
    assert.equal(handle.proxyForUrl('https://api.1521003.xyz'), undefined)
    assert.equal(undici.getGlobalDispatcher(), original)
    await handle.close()
  }
  assert.equal(reads, 0)
})
