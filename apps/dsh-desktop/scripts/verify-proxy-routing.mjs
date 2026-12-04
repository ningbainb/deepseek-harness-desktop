#!/usr/bin/env node

import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { gzipSync } from 'node:zlib'

import electronPath from 'electron'
import { _electron as electron } from 'playwright'

import { MANAGED_GIT_MANIFEST } from '../src/managed-git-manifest.mjs'

const APP_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const packagedExecutable = process.env.DSH_DESKTOP_E2E_EXECUTABLE
const temporary = await mkdtemp(resolve(tmpdir(), 'dsh-proxy-routing-e2e-'))

async function listen(server) {
  await new Promise((resolveListen, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject)
      resolveListen()
    })
  })
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('test server address is unavailable')
  return address.port
}

async function close(server) {
  await new Promise((resolveClose) => {
    server.close(() => resolveClose())
    server.closeAllConnections()
  })
}

const targetRequests = []
const proxyRequests = []
const authProxyRequests = []
const pacRequests = []
let completeProbeResponse
let probeCancelled = false
const discardedErrorBody = Promise.withResolvers()
const managedGitBytes = Buffer.from('pinned Git fixture bytes')
const managedGitHash = createHash('sha256').update(managedGitBytes).digest('hex')
const managedGitRelease = {
  ...MANAGED_GIT_MANIFEST.releases[0],
  archive: { ...MANAGED_GIT_MANIFEST.releases[0].archive, bytes: managedGitBytes.byteLength, sha256: managedGitHash },
}
let managedGitAcceptedEncoding

const target = createServer((request, response) => {
  targetRequests.push(request.url)
  response.writeHead(200, { 'content-type': 'text/plain' })
  response.end('direct-target')
})
const proxy = createServer((request, response) => {
  proxyRequests.push(request.url)
  const path = new URL(request.url, 'http://local.fixture').pathname
  if (path === '/probe-redirect') {
    response.writeHead(302, { location: 'http://dsh-probe-cdn.invalid/probe-survives' })
    response.end()
    return
  }
  if (path === '/probe-survives') {
    response.writeHead(206, { 'content-type': 'application/octet-stream', 'x-content-type-options': 'nosniff' })
    response.write('s')
    completeProbeResponse = () => response.end('ample')
    return
  }
  if (path === '/probe-stalls') {
    response.writeHead(206, { 'content-type': 'application/octet-stream', 'x-content-type-options': 'nosniff' })
    response.write('x')
    response.once('close', () => {
      probeCancelled = true
      completeProbeResponse?.()
    })
    return
  }
  if (path === '/market-catalog') {
    const etag = '"market-fixture"'
    if (request.headers['if-none-match'] === etag) {
      response.writeHead(304, { etag })
      response.end()
    } else {
      response.writeHead(200, { etag, 'content-type': 'application/json', 'content-encoding': 'gzip' })
      response.end(gzipSync('{"name":"market-fixture"}'))
    }
    return
  }
  if (path === '/registry-fixture') {
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end('{"name":"registry-fixture","version":"1.0.0","dist":{"integrity":"fixture-integrity"}}')
    return
  }
  if (path === '/market-http-error') {
    response.writeHead(503, { 'content-type': 'text/plain', 'x-content-type-options': 'nosniff' })
    response.write('unavailable')
    response.once('close', () => discardedErrorBody.resolve(true))
    return
  }
  if (path === '/git-manual-redirect') {
    response.writeHead(302, { location: 'http://dsh-probe-cdn.invalid/git-redirect-target' })
    response.end()
    return
  }
  if (path === '/git-archive-redirect') {
    response.writeHead(302, { location: 'https://release-assets.githubusercontent.com/managed-git-fixture.zip' })
    response.end()
    return
  }
  if (path === '/git-fixture-archive') {
    managedGitAcceptedEncoding = request.headers['accept-encoding']
    response.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': managedGitBytes.byteLength })
    response.write(managedGitBytes.subarray(0, 8))
    response.end(managedGitBytes.subarray(8))
    return
  }
  response.writeHead(200, { 'content-type': 'text/plain' })
  response.end('proxy-target')
})
const authProxy = createServer((request, response) => {
  authProxyRequests.push({
    url: request.url,
    authorized: request.headers['proxy-authorization'] === `Basic ${Buffer.from('proxy-user:proxy-password').toString('base64')}`,
  })
  if (!authProxyRequests.at(-1).authorized) {
    response.writeHead(407, { 'proxy-authenticate': 'Basic realm="dsh-test"' })
    response.end('proxy authentication required')
    return
  }
  response.writeHead(200, { 'content-type': 'text/plain' })
  response.end('authenticated-proxy-target')
})
const pac = createServer((_request, response) => {
  pacRequests.push('requested')
  response.writeHead(200, { 'content-type': 'application/x-ns-proxy-autoconfig' })
  response.end('function FindProxyForURL(url, host) { return invalid syntax; }')
})

let electronApp
try {
  const [targetPort, proxyPort, authProxyPort, pacPort] = await Promise.all([
    listen(target),
    listen(proxy),
    listen(authProxy),
    listen(pac),
  ])
  console.log('Proxy routing fixture servers ready')
  electronApp = await electron.launch({
    executablePath: packagedExecutable || electronPath,
    args: packagedExecutable ? [] : [resolve(APP_DIR, 'src', 'main.mjs')],
    cwd: APP_DIR,
    env: {
      ...process.env,
      DSH_DESKTOP_DISABLE_UPDATES: '1',
      DSH_DESKTOP_DISABLE_PROTOCOL_REGISTRATION: '1',
      DSH_DESKTOP_HOLD_STARTUP: '1',
      DSH_DESKTOP_PROXY_MODE: 'direct',
      DSH_DESKTOP_USER_DATA: resolve(temporary, 'user-data'),
      DSH_HOME: resolve(temporary, 'dsh-home'),
      ELECTRON_ENABLE_LOGGING: '0',
    },
  })
  assert.equal(await electronApp.evaluate(({ app }) => app.isPackaged), Boolean(packagedExecutable))
  const page = await electronApp.firstWindow()
  // firstWindow only means BrowserWindow exists. On a clean runner, profile
  // preparation is still running and quitting now can interrupt bootstrap.
  await page.waitForURL(/\/ui\/startup\.html(?:[?#]|$)/u, { timeout: 30_000 })
  const shutdownReady = await electronApp.evaluate(async ({ app }) => {
    const deadline = Date.now() + 10_000
    while (app.listenerCount('before-quit') === 0 && Date.now() < deadline) {
      await new Promise(resolveDelay => setTimeout(resolveDelay, 50))
    }
    return app.listenerCount('before-quit') > 0
  })
  assert.equal(shutdownReady, true, 'Desktop bootstrap must install its normal shutdown lifecycle')
  console.log('Proxy routing Desktop shell and shutdown lifecycle ready')

  const routed = await electronApp.evaluate(async ({ session }, input) => {
    const networkSession = session.fromPartition('dsh-proxy-routing-e2e', { cache: false })
    await networkSession.setProxy({
      mode: 'fixed_servers',
      proxyRules: `http://127.0.0.1:${input.proxyPort}`,
    })
    const response = await networkSession.fetch('http://dsh-proxy-route.invalid/catalog', {
      signal: AbortSignal.timeout(3_000),
    })
    return { status: response.status, body: await response.text() }
  }, { proxyPort })
  assert.deepEqual(routed, { status: 200, body: 'proxy-target' })
  assert.equal(proxyRequests.length, 1)
  assert.match(proxyRequests[0], /^http:\/\/dsh-proxy-route\.invalid\/catalog$/u)
  console.log('Fixed proxy route verified')

  const bypassed = await electronApp.evaluate(async ({ session }, input) => {
    const networkSession = session.fromPartition('dsh-proxy-bypass-e2e', { cache: false })
    await networkSession.setProxy({
      mode: 'fixed_servers',
      proxyRules: `http://127.0.0.1:${input.proxyPort}`,
      proxyBypassRules: 'localhost,127.0.0.1',
    })
    const response = await networkSession.fetch(`http://127.0.0.1:${input.targetPort}/no-proxy`, {
      signal: AbortSignal.timeout(3_000),
    })
    return { status: response.status, body: await response.text() }
  }, { proxyPort, targetPort })
  assert.deepEqual(bypassed, { status: 200, body: 'direct-target' })
  assert.deepEqual(targetRequests, ['/no-proxy'])
  assert.equal(proxyRequests.length, 1)
  console.log('Proxy bypass route verified')

  if (!packagedExecutable) {
    const isolatedProbe = await electronApp.evaluate(async ({ net, session }, input) => {
      const vm = process.getBuiltinModule('node:vm')
      const { createElectronSessionGet } = await vm.runInThisContext(`import(${JSON.stringify(input.moduleUrl)})`, {
        importModuleDynamically: vm.constants.USE_MAIN_CONTEXT_DEFAULT_LOADER,
      })
      const { readBoundedResponseBytes } = await vm.runInThisContext(`import(${JSON.stringify(input.bodyModuleUrl)})`, {
        importModuleDynamically: vm.constants.USE_MAIN_CONTEXT_DEFAULT_LOADER,
      })
      const { PluginRegistry } = await vm.runInThisContext(`import(${JSON.stringify(input.registryModuleUrl)})`, {
        importModuleDynamically: vm.constants.USE_MAIN_CONTEXT_DEFAULT_LOADER,
      })
      const { downloadManagedGitArchive } = await vm.runInThisContext(`import(${JSON.stringify(input.managedGitModuleUrl)})`, {
        importModuleDynamically: vm.constants.USE_MAIN_CONTEXT_DEFAULT_LOADER,
      })
      const networkSession = session.fromPartition('dsh-proxy-probe-e2e', { cache: false })
      await networkSession.setProxy({ mode: 'fixed_servers', proxyRules: `http://127.0.0.1:${input.proxyPort}` })
      const fetch = createElectronSessionGet(net, networkSession)
      const controller = new AbortController()
      const deadline = AbortSignal.timeout(5_000)
      const slow = await fetch('http://dsh-probe-route.invalid/probe-stalls', {
        signal: AbortSignal.any([controller.signal, deadline]),
      }).catch(error => { throw new Error(`stalled probe headers: ${error.message}`) })
      const healthy = await fetch('http://dsh-probe-route.invalid/probe-redirect', { signal: deadline })
        .catch(error => { throw new Error(`redirected probe headers: ${error.message}`) })
      const slowReader = slow.body.getReader()
      const healthyReader = healthy.body.getReader()
      await slowReader.read()
      const first = await healthyReader.read()
      const stopped = slowReader.read().then(() => false, error => error.message === 'cancel stalled sample')
      controller.abort(new Error('cancel stalled sample'))
      const chunks = [first.value]
      for (let sample = await healthyReader.read(); !sample.done; sample = await healthyReader.read()) chunks.push(sample.value)
      const fixtureOrigin = 'http://dsh-probe-route.invalid'
      const catalog = await fetch(fixtureOrigin + '/market-catalog', { redirect: 'error', signal: deadline })
      const entry = JSON.parse((await readBoundedResponseBytes(catalog, {
        maxBytes: Buffer.byteLength('{"name":"market-fixture"}'), signal: deadline,
      })).toString('utf8'))
      const unchanged = await fetch(fixtureOrigin + '/market-catalog', {
        redirect: 'error', headers: { 'if-none-match': catalog.headers.get('etag') }, signal: deadline,
      })
      const registry = new PluginRegistry({
        fetchImpl: (_url, options) => fetch(fixtureOrigin + '/registry-fixture', options),
      })
      const [manifest, joined] = await Promise.all([
        registry.fetchManifest('registry-fixture'), registry.fetchManifest('registry-fixture'),
      ])
      manifest.dist.integrity = 'changed in one caller'
      const cached = await registry.fetchManifest('registry-fixture')
      const redirectUrl = fixtureOrigin + '/git-manual-redirect'
      const manual = await fetch(redirectUrl, { redirect: 'manual', credentials: 'omit', signal: deadline })
      const refused = await fetch(redirectUrl, { redirect: 'error', signal: deadline })
        .then(response => { void response.body?.cancel(); return false }, () => !deadline.aborted)
      const downloaded = await downloadManagedGitArchive({
        release: input.managedGitRelease, destinationDirectory: input.managedGitDirectory, signal: deadline,
        fetchImpl(url, options) {
          if (url === input.managedGitRelease.archive.url) return fetch(fixtureOrigin + '/git-archive-redirect', options)
          if (url === 'https://release-assets.githubusercontent.com/managed-git-fixture.zip') {
            return fetch(fixtureOrigin + '/git-fixture-archive', options)
          }
          throw new Error('unexpected Git fixture URL')
        },
      })
      const failed = await fetch(fixtureOrigin + '/market-http-error', { signal: deadline })
      await failed.body.cancel()
      await networkSession.setProxy({ mode: 'fixed_servers', proxyRules: `http://127.0.0.1:${input.authProxyPort}` })
      let auth
      try {
        const response = await fetch('http://dsh-probe-auth.invalid/probe', { signal: AbortSignal.timeout(3_000) })
        auth = response.status
        await response.body.cancel()
      } catch (error) {
        auth = error.code
      }
      return {
        stopped: await stopped, status: healthy.status, body: Buffer.concat(chunks).toString(), auth, entry,
        unchanged: unchanged.status, unchangedBody: unchanged.body,
        manual: manual.status, location: manual.headers.get('location'), refused, failed: failed.status,
        registryIntegrity: [joined.dist.integrity, cached.dist.integrity],
        gitBytes: downloaded.bytes, gitSha256: downloaded.sha256,
      }
    }, {
      proxyPort, authProxyPort,
      moduleUrl: pathToFileURL(resolve(APP_DIR, 'src/network-proxy.mjs')).href,
      bodyModuleUrl: pathToFileURL(resolve(APP_DIR, 'src/bounded-response-body.mjs')).href,
      registryModuleUrl: pathToFileURL(resolve(APP_DIR, 'src/extensions/plugin-registry.mjs')).href,
      managedGitModuleUrl: pathToFileURL(resolve(APP_DIR, 'src/managed-git-runtime-service.mjs')).href,
      managedGitRelease, managedGitDirectory: resolve(temporary, 'managed-git-fixture'),
    })
    assert.deepEqual(isolatedProbe, {
      stopped: true, status: 206, body: 'sample', auth: 'PROBE_PROXY_AUTH_REQUIRED', entry: { name: 'market-fixture' },
      unchanged: 304, unchangedBody: null, manual: 302, location: 'http://dsh-probe-cdn.invalid/git-redirect-target',
      refused: true, failed: 503, registryIntegrity: ['fixture-integrity', 'fixture-integrity'],
      gitBytes: managedGitBytes.byteLength, gitSha256: managedGitHash,
    })
    assert.equal(probeCancelled, true)
    assert.equal(proxyRequests.some(url => url.endsWith('/git-redirect-target')), false)
    assert.equal(proxyRequests.filter(url => url.endsWith('/registry-fixture')).length, 1)
    assert.equal(managedGitAcceptedEncoding, 'identity')
    assert.deepEqual(await readFile(resolve(temporary, 'managed-git-fixture', 'archive.zip')), managedGitBytes)
    assert.equal(await Promise.race([
      discardedErrorBody.promise,
      new Promise(resolveDiscarded => setTimeout(() => resolveDiscarded(false), 1_000).unref()),
    ]), true)
    console.log('Request-local GET verified: cancellation, conditional catalog, JSON, and redirect policies')
  }

  const authRecovery = await electronApp.evaluate(async ({ net, session }, input) => {
    const networkSession = session.fromPartition('dsh-proxy-auth-e2e', { cache: false })
    await networkSession.setProxy({
      mode: 'fixed_servers',
      proxyRules: `http://127.0.0.1:${input.authProxyPort}`,
    })
    const startedAt = Date.now()
    const challenge = await new Promise((resolveChallenge) => {
      const request = net.request({
        url: 'http://dsh-auth-route.invalid/manifest',
        session: networkSession,
      })
      let challenged = false
      const timer = setTimeout(() => {
        request.abort()
        resolveChallenge({ outcome: 'timeout', challenged })
      }, 2_000)
      request.on('login', (authInfo, callback) => {
        challenged = authInfo.isProxy === true
        callback()
      })
      request.on('response', (response) => {
        clearTimeout(timer)
        response.on('data', () => {})
        response.on('end', () => resolveChallenge({ outcome: `response-${response.statusCode}`, challenged }))
      })
      request.on('error', () => {
        clearTimeout(timer)
        resolveChallenge({ outcome: 'failed', challenged })
      })
      request.end()
    })
    await networkSession.setProxy({ mode: 'direct' })
    const response = await networkSession.fetch(`http://127.0.0.1:${input.targetPort}/after-auth`, {
      signal: AbortSignal.timeout(3_000),
    })
    return {
      ...challenge,
      elapsedMs: Date.now() - startedAt,
      recovered: response.status === 200 && await response.text() === 'direct-target',
    }
  }, { authProxyPort, targetPort })
  assert.ok(['failed', 'timeout', 'response-407'].includes(authRecovery.outcome))
  assert.equal(authRecovery.challenged, true)
  assert.ok(authRecovery.elapsedMs < 4_000)
  assert.equal(authRecovery.recovered, true)
  assert.ok(authProxyRequests.length >= 1)
  assert.equal(authProxyRequests.some((request) => request.authorized), false)
  console.log('Authenticated proxy challenge recovery verified')

  const pacRecovery = await electronApp.evaluate(async ({ session }, input) => {
    const networkSession = session.fromPartition('dsh-proxy-pac-e2e', { cache: false })
    await networkSession.setProxy({
      mode: 'pac_script',
      pacScript: `http://127.0.0.1:${input.pacPort}/invalid.pac`,
    })
    const startedAt = Date.now()
    const request = networkSession.fetch('http://dsh-pac-route.invalid/fail', { signal: AbortSignal.timeout(2_000) })
      .then(() => 'response', () => 'failed')
    const outcome = await Promise.race([
      request,
      new Promise((resolveTimeout) => setTimeout(() => resolveTimeout('timeout'), 2_000)),
    ])
    const elapsedMs = Date.now() - startedAt
    await networkSession.setProxy({ mode: 'direct' })
    await networkSession.closeAllConnections()
    const response = await networkSession.fetch(`http://127.0.0.1:${input.targetPort}/after-pac`, {
      signal: AbortSignal.timeout(3_000),
    })
    return { outcome, elapsedMs, recovered: response.status === 200 && await response.text() === 'direct-target' }
  }, { pacPort, targetPort })
  assert.ok(['failed', 'timeout'].includes(pacRecovery.outcome))
  assert.ok(pacRecovery.elapsedMs < 4_000)
  assert.equal(pacRecovery.recovered, true)
  assert.ok(pacRequests.length >= 1)
  console.log('PAC failure recovery verified')

  const dnsRecovery = await electronApp.evaluate(async ({ session }, input) => {
    const networkSession = session.fromPartition('dsh-proxy-dns-e2e', { cache: false })
    await networkSession.setProxy({ mode: 'direct' })
    const startedAt = Date.now()
    const request = networkSession.fetch('http://dsh-dns-route.invalid/fail', { signal: AbortSignal.timeout(2_000) })
      .then(() => 'response', () => 'failed')
    const outcome = await Promise.race([
      request,
      new Promise((resolveTimeout) => setTimeout(() => resolveTimeout('timeout'), 2_000)),
    ])
    const elapsedMs = Date.now() - startedAt
    await networkSession.closeAllConnections()
    const response = await networkSession.fetch(`http://127.0.0.1:${input.targetPort}/after-dns`, {
      signal: AbortSignal.timeout(3_000),
    })
    return { outcome, elapsedMs, recovered: response.status === 200 && await response.text() === 'direct-target' }
  }, { targetPort })
  assert.ok(['failed', 'timeout'].includes(dnsRecovery.outcome))
  assert.ok(dnsRecovery.elapsedMs < 4_000)
  assert.equal(dnsRecovery.recovered, true)
  console.log('DNS failure recovery verified')

  console.log('Desktop Electron proxy routing verified: fixed, bypass, authenticated, PAC recovery, DNS recovery')
} catch (error) {
  console.error('Proxy fixture desktop log:', await readFile(resolve(temporary, 'user-data', 'logs', 'runtime.log'), 'utf8').catch(() => 'unavailable'))
  throw error
} finally {
  let phase = 'network sessions'
  let deadline
  try {
    await Promise.race([
      (async () => {
        console.log(`Closing proxy fixture ${phase}`)
        if (electronApp) {
          await electronApp.evaluate(async ({ session }, packaged) => {
            await Promise.all(['routing', 'bypass', 'auth', 'pac', 'dns', ...(packaged ? [] : ['probe'])].map(kind =>
              session.fromPartition(`dsh-proxy-${kind}-e2e`, { cache: false }).closeAllConnections()))
          }, Boolean(packagedExecutable))
          phase = 'Electron application'
          console.log(`Closing proxy fixture ${phase}`)
          await electronApp.close()
        }
        phase = 'HTTP servers'
        console.log(`Closing proxy fixture ${phase}`)
        await Promise.all([close(target), close(proxy), close(authProxy), close(pac)])
        phase = 'temporary data'
        await rm(temporary, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
        console.log('Proxy fixture exited and cleaned up')
      })(),
      new Promise((_, reject) => { deadline = setTimeout(() => reject(new Error(
        `proxy fixture teardown exceeded 30s at ${phase}; fixture retained at ${temporary}`,
      )), 30_000) }),
    ])
  } catch (error) {
    console.error('Proxy fixture shutdown log:', await readFile(resolve(temporary, 'user-data', 'logs', 'runtime.log'), 'utf8').catch(() => 'unavailable'))
    throw error
  } finally { clearTimeout(deadline) }
}
