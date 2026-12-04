import assert from 'node:assert/strict'
import test from 'node:test'
import { activeModelProviderHosts, createDesktopProviderHostReader, desktopProviderSnapshotResponse } from '../src/runtime-privacy-provider-hosts.mjs'

test('provider exceptions reflect the live registered route and its current explicit base URL', () => {
  let registered = [{ id: 'active' }]
  const directory = ['active', 'disabled', 'wildcard'].map(provider => ({
    provider, settingsNs: 'llm-pi-ai', settingsPath: ['providers', provider],
  }))
  const profiles = {
    active: { baseURL: 'https://live-model.invalid/path' },
    disabled: { baseURL: 'https://unused-model.invalid/path' },
    wildcard: { baseURL: 'https://*.unused.invalid/path' },
  }
  const llm = { listProviders: () => registered, listConfigurableProviders: () => directory }
  const settings = { get: () => ({ providers: profiles }) }
  assert.deepEqual(activeModelProviderHosts(llm, settings), ['live-model.invalid'])
  profiles.active.baseURL = 'http://new_model.invalid:8000/path'
  registered.push({ id: 'wildcard' })
  assert.deepEqual(activeModelProviderHosts(llm, settings), ['new_model.invalid'])
  registered = []
  assert.deepEqual(activeModelProviderHosts(llm, settings), [])
})

test('the shell coalesces queued lookups and discards a response from a stopped Runtime', async () => {
  const waiting = Promise.withResolvers()
  let requests = 0
  let next = waiting.promise
  const ready = { state: 'ready' }
  const provider = { status: ready, fetch: () => { requests++; return next } }
  const read = createDesktopProviderHostReader(() => provider)
  const first = read()
  assert.equal(read(), first)
  await Promise.resolve()
  assert.equal(requests, 1)

  provider.status = { state: 'stopped' }
  waiting.resolve(Response.json(['old-model.invalid']))
  assert.deepEqual(await first, [])
  assert.deepEqual(await read(), [])

  provider.status = { state: 'ready' }
  next = Promise.resolve(Response.json(['new-model.invalid']))
  assert.deepEqual(await read(), ['new-model.invalid'])
  next = Promise.resolve(Response.json([]))
  assert.deepEqual(await read(), [])
  assert.equal(requests, 3)
})

test('a later lookup does not inherit an already dispatched provider snapshot', async () => {
  const firstReply = Promise.withResolvers()
  let requests = 0
  const provider = { status: { state: 'ready' }, fetch: () => requests++ === 0
    ? firstReply.promise : Promise.resolve(Response.json(['new-model.invalid'])) }
  const read = createDesktopProviderHostReader(() => provider)
  const first = read()
  await Promise.resolve()
  assert.equal(requests, 1)
  const later = read()
  firstReply.resolve(Response.json(['old-model.invalid']))
  assert.deepEqual(await first, ['old-model.invalid'])
  assert.deepEqual(await later, ['new-model.invalid'])
  assert.equal(requests, 2)
})

test('the provider snapshot only answers on the shell authority', async () => {
  const hosts = () => ['active.invalid']
  assert.equal(desktopProviderSnapshotResponse(new Request('http://dsh.internal/privacy/provider-hosts'), hosts), undefined)
  const request = new Request('http://dsh-shell.internal/privacy/provider-hosts')
  assert.deepEqual(await desktopProviderSnapshotResponse(request, hosts).json(), ['active.invalid'])
  assert.equal(desktopProviderSnapshotResponse(new Request(request, { method: 'POST' }), hosts).status, 404)
})
