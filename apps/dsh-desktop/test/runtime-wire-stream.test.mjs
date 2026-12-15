import assert from 'node:assert/strict'
import { AsyncLocalStorage } from 'node:async_hooks'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import test from 'node:test'
import * as desktopConnection from '../src/runtime-wire-stream.mjs'

import { openDesktopWireStream } from '../src/runtime-wire-stream.mjs'

test('private API dispatch passes the same SDK-owned browser Peer and refuses a missing identity', async () => {
  assert.equal(typeof desktopConnection.fetchDesktopConnectionApi, 'function')
  const peer = { official: true }
  const request = new Request('http://dsh.internal/api/settings/describe')
  let observed
  const api = { fetch: async (...args) => { observed = args; return new Response('accepted') } }
  const response = await desktopConnection.fetchDesktopConnectionApi({ connection: { browserPeer: peer } }, api, request)
  assert.equal(await response.text(), 'accepted')
  assert.deepEqual(observed, [request, peer])
  assert.throws(() => desktopConnection.fetchDesktopConnectionApi({ connection: {} }, api, request), /Connection peer/u)
})

function testModelCatalogRoutes(title, verify) {
  for (const path of ['/api/models/catalog', '/api/session/modelCatalog']) {
    test(`${title} (${path})`, () => verify(`http://dsh.internal${path}`))
  }
}

testModelCatalogRoutes('the native shared model catalog tracks the Codex OAuth grant without changing saved selections', async route => {
  const codex = 'openai-codex'
  const compatible = 'project-openai'
  const groups = [
    { id: codex, name: 'Codex', models: [{ id: 'gpt-test', name: 'Codex model' }] },
    { id: compatible, name: 'Custom', models: [{ id: 'gpt-test', name: 'Custom GPT' }] },
  ]
  const catalog = {
    default: { provider: codex, model: 'gpt-test', reasoningEffort: 'high' },
    groups, routableProviders: [codex, compatible],
    failures: [{ id: codex, name: 'Codex', message: 'Unavailable' }, { id: 'other' }],
  }
  const envelope = { type: 'server-response', rpcId: 'model-catalog-probe', result: { ok: true, value: catalog } }
  let record = { configured: false, writable: true }
  const keyReads = []
  const ctx = {
    connection: { browserPeer: {} },
    get(name) {
      assert.equal(name, 'credentials')
      return {
        async describeRecord(key) {
          keyReads.push(key)
          if (record === null) throw new Error('record store could not be read')
          return record
        },
      }
    },
  }
  const request = new Request(route, { method: 'POST' })
  const fetchCatalog = () => desktopConnection.fetchDesktopConnectionApi(ctx, {
    fetch: () => Response.json(envelope, { headers: { 'x-test-metadata': 'kept', 'content-length': '10' } }),
  }, request)
  const hidden = await fetchCatalog()
  assert.equal(hidden.headers.get('x-test-metadata'), 'kept')
  assert.equal(hidden.headers.get('content-length'), null, 'do not forward the previous body length')
  const hiddenEnvelope = {
    ...envelope, result: { ok: true, value: { ...catalog,
      routableProviders: [compatible], groups: [groups[1]], failures: [catalog.failures[1]],
    } },
  }
  assert.deepEqual(await hidden.json(), hiddenEnvelope)
  record = { configured: true, kind: 'grant', writable: false }
  assert.deepEqual(await (await fetchCatalog()).json(), envelope)
  record = { configured: true, kind: 'api-key', writable: true }
  assert.deepEqual(await (await fetchCatalog()).json(), hiddenEnvelope)
  record = null
  assert.deepEqual(await (await fetchCatalog()).json(), hiddenEnvelope)
  record = { configured: false, writable: true }
  assert.deepEqual(await (await fetchCatalog()).json(), hiddenEnvelope)
  assert.deepEqual(keyReads, Array(5).fill('llm-pi-ai/openai-codex'))
  assert.deepEqual(catalog.groups.map(group => group.id), [codex, compatible])
})

testModelCatalogRoutes('model catalog projection preserves official RPC failures and ignores unrelated routes', async route => {
  const ctx = {
    connection: { browserPeer: {} },
    get() { assert.fail('non-catalog requests must not touch the credential service') },
  }
  const failure = Response.json({ type: 'server-response', rpcId: 'refused', result: { ok: false, error: {} } })
  const read = (url, method, response) => desktopConnection.fetchDesktopConnectionApi(
    ctx, { fetch: async () => response }, new Request(url, { method }),
  )
  assert.equal(await read(route, 'POST', failure), failure)
  const unrelated = Response.json({ ok: true })
  assert.equal(await read(route + '/other', 'POST', unrelated), unrelated)
  assert.equal(await read(route, 'GET', unrelated), unrelated)
})

const skillCatalogUrl = 'http://dsh.internal/api/skills/list'

function skillCatalogRequest(sessionId, options = {}) {
  return new Request(skillCatalogUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ type: 'client-request', method: 'skills/list', rpcId: 'skills', payload: { args: { request: { sessionId } } } }),
    ...options,
  })
}

test('the first native catalog request waits for the cold session and its trial provider', async () => {
  const scope = { source: 'desktop', principalId: 'local-profile' }
  const peer = { principal: { kind: 'owner' } }
  const requestScope = new AsyncLocalStorage()
  const request = skillCatalogRequest('owned-cold-session')
  const agent = { session: { id: 'owned-cold-session' } }
  const ordinary = { name: 'existing-skill', description: 'Ordinary skill', modelInvocable: true }
  const trial = { name: 'trial-skill', description: 'Private trial', modelInvocable: false }
  let providerReady = false
  const services = {
    userScope: { currentScope: () => requestScope.getStore(), desktopScope: () => scope, run: requestScope.run.bind(requestScope) },
    sessionController: { async resolveAgent(sessionId) {
      assert.equal(sessionId, agent.session.id)
      assert.equal(requestScope.getStore(), scope)
      await Promise.resolve()
      return { agent }
    } },
    desktopSkillTrialCatalog: {
      async hasActiveTrial(sessionId) { return sessionId === agent.session.id && requestScope.getStore() === scope },
      async ensureProvider(candidate) {
        assert.equal(candidate, agent)
        await Promise.resolve()
        providerReady = true
      },
    },
  }
  const ctx = { connection: { browserPeer: peer }, get: name => services[name] }
  const api = { fetch: async (received, caller) => {
    assert.equal(received, request)
    assert.equal(caller, peer)
    const loadedProvider = providerReady && requestScope.getStore() === scope
    const { rpcId } = await received.json()
    return Response.json({ type: 'server-response', rpcId, result: { ok: true, value: { skills: loadedProvider ? [ordinary, trial] : [ordinary] } } })
  } }
  const response = await desktopConnection.fetchDesktopConnectionApi(ctx, api, request)
  assert.deepEqual(await response.json(), { type: 'server-response', rpcId: 'skills', result: { ok: true, value: { skills: [ordinary, trial] } } })
})

test('native catalog preparation rejects non-owner, remote, inactive, malformed, and cancelled requests', async () => {
  const requestScope = new AsyncLocalStorage()
  const owner = { source: 'desktop', principalId: 'local-profile' }
  const peer = { principal: { kind: 'owner' } }
  const checked = []
  const resumed = []
  const registered = []
  const services = {
    userScope: { currentScope: () => requestScope.getStore(), desktopScope: () => owner, run: requestScope.run.bind(requestScope) },
    sessionController: { async resolveAgent(sessionId) {
      resumed.push(sessionId)
      return { agent: { sessionId } }
    } },
    desktopSkillTrialCatalog: {
      async hasActiveTrial(sessionId) {
        checked.push(sessionId)
        return sessionId !== 'no-active-trial'
      },
      ensureProvider: agent => registered.push(agent),
    },
  }
  const api = { fetch: async () => new Response('official') }
  const dispatch = (request, browserPeer = peer) => desktopConnection.fetchDesktopConnectionApi(
    { connection: { browserPeer }, get: name => services[name] }, api, request,
  )
  const responses = await Promise.all([
    dispatch(skillCatalogRequest('unowned'), { principal: { kind: 'paired' } }),
    requestScope.run({ source: 'remote', principalId: 'paired-device' }, () => dispatch(skillCatalogRequest('shared'))),
    dispatch(skillCatalogRequest('no-active-trial')),
    dispatch(skillCatalogRequest('owned-cold-session', { body: '{bad json' })),
    dispatch(skillCatalogRequest('owned-cold-session', { headers: { 'content-type': 'text/plain' } })),
    dispatch(skillCatalogRequest('owned-cold-session', { signal: AbortSignal.abort() })),
  ])
  assert.deepEqual(await Promise.all(responses.map(response => response.text())), Array(responses.length).fill('official'))
  assert.deepEqual(checked, ['no-active-trial'])
  assert.deepEqual(resumed, [])
  assert.deepEqual(registered, [])
})

test('the catalog skips provider preparation after its Desktop Peer disconnects during resume', async () => {
  const lifetime = new AbortController()
  const peer = { principal: { kind: 'owner' }, signal: lifetime.signal }
  let registered = false
  const services = {
    userScope: { currentScope: () => undefined, desktopScope: () => ({ source: 'desktop' }), run: (_scope, next) => next() },
    sessionController: { async resolveAgent() {
      lifetime.abort()
      return { agent: {} }
    } },
    desktopSkillTrialCatalog: {
      hasActiveTrial: async () => true,
      ensureProvider: () => { registered = true },
    },
  }
  const ctx = { connection: { browserPeer: peer }, get: name => services[name] }
  const expected = new Response('official')
  const response = await desktopConnection.fetchDesktopConnectionApi(ctx, { fetch: async () => expected }, skillCatalogRequest('owned-session'))
  assert.equal(lifetime.signal.aborted, true)
  assert.equal(registered, false)
  assert.equal(response, expected)
})

test('Desktop maps the official five-argument wire stream contract and preserves uplink', async () => {
  const controller = new AbortController()
  const operator = {}
  let observed
  const ctx = {
    connection: { operator },
    typertGateway: { wireStream: { open: (...args) => { observed = args; return 'stream' } } },
  }
  async function *uplink() { yield { input: 'value' } }
  const input = uplink()
  assert.equal(openDesktopWireStream(ctx, 'test/stream', { args: {} }, controller.signal, input), 'stream')
  assert.deepEqual(observed, ['test/stream', { args: {} }, input, operator, controller.signal])
  openDesktopWireStream(ctx, '$events', { args: {} }, controller.signal)
  assert.deepEqual(await Array.fromAsync(observed[2]), [])
  assert.throws(() => openDesktopWireStream(ctx, '$events', { args: {} }), /cancellation signal/u)
})

test('Desktop uses the official browser Peer rather than a stale legacy operator', () => {
  const peer = { official: true }
  const signal = new AbortController().signal
  let observed
  const ctx = {
    connection: { browserPeer: peer, operator: { legacy: true } },
    typertGateway: { wireStream: { open: (...args) => { observed = args; return 'stream' } } },
  }
  assert.equal(openDesktopWireStream(ctx, '$events', { args: {} }, signal), 'stream')
  assert.equal(observed[3], peer)
  assert.equal(observed[4], signal)
})

test('official SDK event source yields ready over the Desktop adapter and observes cancellation', async () => {
  const require = createRequire(import.meta.url)
  const { TypertGatewayService } = await import(pathToFileURL(require.resolve('@deepseek-ai/dsh-api-gateway')).href)
  const { Context } = await import(pathToFileURL(require.resolve('@deepseek-ai/cordis')).href)
  const { Peer } = await import(pathToFileURL(require.resolve('@deepseek-ai/dsh-client-connection')).href)
  const owner = new Context()
  const peer = new Peer(owner, { principal: { kind: 'owner' } })
  const lifetime = new AbortController()
  const controller = new AbortController()
  const gateway = Object.create(TypertGatewayService.prototype)
  gateway.remoteEvents = { host: { home: '/isolated-home' }, lifetime }
  gateway.remoteEventClients = new Map()
  gateway.pendingRemoteEvents = new Map()
  const ctx = {
    connection: { browserPeer: peer },
    typertGateway: {
      wireStream: {
        open: (endpoint, payload, uplink, peer, signal) => gateway.openWireStream(endpoint, payload, uplink, peer, signal, new AbortController()),
      },
    },
  }
  const stream = await openDesktopWireStream(ctx, '$events', { args: {} }, controller.signal)
  const ready = await stream.next()
  assert.equal(ready.done, false)
  assert.equal(ready.value.type, 'ready')
  assert.equal(typeof ready.value.clientId, 'string')
  assert.deepEqual(ready.value.host, { home: '/isolated-home' })
  assert.equal(gateway.remoteEventClients.size, 1)
  const pending = stream.next()
  controller.abort(new Error('test cancellation'))
  assert.deepEqual(await pending, { value: undefined, done: true })
  assert.equal(gateway.remoteEventClients.size, 0)
  await peer.dispose()
  await owner.fiber.dispose()
})
