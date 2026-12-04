import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate as nextTurn } from 'node:timers/promises'

import {
  NPM_REGISTRY_ORIGIN,
  PluginRegistry,
  registryManifestUrl,
} from '../src/extensions/plugin-registry.mjs'

function response(body, ok = true) {
  return new Response(JSON.stringify(body), { status: ok ? 200 : 404 })
}

test('registry URLs stay on the fixed npm origin and encode scoped names', () => {
  assert.equal(NPM_REGISTRY_ORIGIN, 'https://registry.npmjs.org')
  assert.equal(
    registryManifestUrl('@community/example', 'latest'),
    'https://registry.npmjs.org/%40community%2Fexample/latest',
  )
  assert.throws(() => registryManifestUrl('../escape', 'latest'), /package name/u)
  assert.throws(() => registryManifestUrl('example', '../../metadata'), /package version/u)
})

test('registry validates returned package identity and exact semantic version', async () => {
  const registry = new PluginRegistry({
    fetchImpl: async () => response({ name: '@community/other', version: '1.2.3' }),
  })
  await assert.rejects(registry.fetchManifest('@community/example'), /identity/u)

  const invalid = new PluginRegistry({
    fetchImpl: async () => response({ name: '@community/example', version: 'latest' }),
  })
  await assert.rejects(invalid.fetchManifest('@community/example'), /version/u)
})

test('registry caches successful manifests until the bounded TTL expires', async () => {
  let now = 1_000
  let calls = 0
  const registry = new PluginRegistry({
    now: () => now,
    cacheTtlMs: 500,
    fetchImpl: async () => {
      calls += 1
      return response({ name: '@community/example', version: '1.2.3' })
    },
  })
  assert.equal((await registry.fetchManifest('@community/example')).version, '1.2.3')
  await registry.fetchManifest('@community/example')
  assert.equal(calls, 1)
  now += 501
  await registry.fetchManifest('@community/example')
  assert.equal(calls, 2)
})

for (const limit of ['entries', 'bytes']) {
  test(`registry evicts the least recently used manifest when cache ${limit} reach the budget`, async () => {
    const manifest = name => ({ name, version: '1.0.0' })
    const calls = []
    const registry = new PluginRegistry({
      ...(limit === 'entries'
        ? { cacheMaxEntries: 2 }
        : { cacheMaxBytes: 2 * Buffer.byteLength(JSON.stringify(manifest('aaa'))) }),
      async fetchImpl(url) {
        const name = new URL(url).pathname.split('/')[1]
        calls.push(name)
        return response(manifest(name))
      },
    })
    for (const name of ['aaa', 'bbb', 'aaa', 'ccc', 'aaa', 'bbb']) {
      assert.equal((await registry.fetchManifest(name)).name, name)
    }
    assert.deepEqual(calls, ['aaa', 'bbb', 'ccc', 'bbb'])
  })
}

test('registry clears expired manifests with a single unrefed timer even without another read', async () => {
  let now = 1000
  let requests = 0
  const active = new Set()
  const registry = new PluginRegistry({
    now: () => now,
    cacheTtlMs: 100,
    schedule(callback, delay) {
      const timer = { callback, delay, unref() { this.unrefed = true } }
      active.add(timer)
      return timer
    },
    cancelSchedule: timer => active.delete(timer),
    async fetchImpl(url) {
      requests += 1
      return response({ name: new URL(url).pathname.split('/')[1], version: '1.0.0' })
    },
  })

  await registry.fetchManifest('aaa')
  now += 10
  await registry.fetchManifest('bbb')
  const [first] = active
  assert.equal(active.size, 1)
  assert.equal(first.delay, 101)
  assert.equal(first.unrefed, true)
  now = 1100
  await registry.fetchManifest('aaa')
  assert.equal(requests, 2)
  now = 1101
  active.delete(first)
  first.callback()
  const [second] = active
  assert.equal(active.size, 1)
  assert.equal(second.delay, 10)
  first.callback()
  assert.deepEqual([...active], [second])
  now = 1111
  active.delete(second)
  second.callback()
  assert.equal(active.size, 0)

  // Moving the injected clock back cannot resurrect a physically evicted entry.
  now = 1000
  await registry.fetchManifest('aaa')
  assert.equal(requests, 3)
})

test('registry callers cannot mutate another caller’s integrity metadata across coalesced and cached reads', async () => {
  const pending = Promise.withResolvers()
  let requests = 0
  const registry = new PluginRegistry({ fetchImpl() { requests += 1; return pending.promise } })
  const initial = registry.fetchManifest('example')
  const concurrent = registry.fetchManifest('example')
  pending.resolve(response({ name: 'example', version: '1.0.0', dist: { integrity: 'trusted' }, description: 'complete manifest' }))
  const first = await initial
  first.dist.integrity = 'changed'
  assert.equal((await concurrent).dist.integrity, 'trusted')
  const cached = await registry.fetchManifest('example')
  assert.equal(cached.dist.integrity, 'trusted')
  assert.equal(cached.description, 'complete manifest')
  assert.equal(requests, 1)
})

test('a manifest larger than the whole cache is returned without evicting another valid entry', async () => {
  const requests = []
  const registry = new PluginRegistry({
    cacheMaxBytes: 64,
    async fetchImpl(url) {
      const name = new URL(url).pathname.split('/')[1]
      requests.push(name)
      return response({ name, version: '1.0.0', readme: name === 'large' ? 'x'.repeat(128) : '' })
    },
  })
  await registry.fetchManifest('small')
  assert.equal((await registry.fetchManifest('large')).readme.length, 128)
  await registry.fetchManifest('small')
  await registry.fetchManifest('large')
  assert.deepEqual(requests, ['small', 'large', 'large'])
})

test('a reentrant registry request joins the download before calling the transport again', async () => {
  let transportCalls = 0
  let joined
  const registry = new PluginRegistry({
    async fetchImpl() {
      if (++transportCalls === 1) joined = registry.fetchManifest('example')
      return response({ name: 'example', version: '1.0.0' })
    },
  })
  const original = await registry.fetchManifest('example')
  assert.deepEqual(await joined, original)
  assert.equal(transportCalls, 1)
})

test('multi-package checks preserve order and cap registry concurrency at eight', async () => {
  let active = 0
  let maxActive = 0
  const registry = new PluginRegistry({
    concurrency: 8,
    fetchImpl: async (url) => {
      active += 1
      maxActive = Math.max(maxActive, active)
      await new Promise((resolve) => setTimeout(resolve, 8))
      active -= 1
      const encoded = new URL(url).pathname.split('/')[1]
      const name = decodeURIComponent(encoded)
      return response({ name, version: '2.0.0' })
    },
  })
  const names = Array.from({ length: 11 }, (_, index) => `plugin-${index}`)
  const results = await registry.check(names)
  assert.deepEqual(results.map((item) => item.name), names)
  assert.equal(results.every((item) => item.manifest?.version === '2.0.0'), true)
  assert.equal(maxActive, 8)
})

test('batch checks and exact manifest reads share the same response-body slots', async () => {
  const requests = []
  const deadlineTimers = new Set()
  const registry = new PluginRegistry({
    concurrency: 2,
    timeoutMs: 100,
    schedule(callback, delay) {
      const timer = { callback }
      if (delay === 100) deadlineTimers.add(timer)
      return timer
    },
    cancelSchedule: timer => deadlineTimers.delete(timer),
    async fetchImpl(url) {
      const [, name, tag] = new URL(url).pathname.split('/')
      const request = { name, tag }
      requests.push(request)
      return new Response(new ReadableStream({
        start(controller) {
          request.finish = (version = '1.0.0') => {
            controller.enqueue(new TextEncoder().encode(JSON.stringify({ name, version })))
            controller.close()
          }
        },
      }))
    },
  })
  const check = registry.check(['aaa', 'bbb', 'ccc'])
  const exact = registry.fetchManifest('ddd', '2.0.0')
  const joined = registry.fetchManifest('ddd', '2.0.0')
  await nextTurn()
  assert.deepEqual(requests.map(({ name }) => name), ['aaa', 'bbb'])
  assert.equal(deadlineTimers.size, 2)

  requests[1].finish()
  await nextTurn()
  assert.deepEqual(requests.map(({ name }) => name), ['aaa', 'bbb', 'ccc'])
  assert.equal(deadlineTimers.size, 2)

  requests[2].finish()
  await nextTurn()
  assert.deepEqual(requests.map(({ name }) => name), ['aaa', 'bbb', 'ccc', 'ddd'])
  assert.equal(requests[3].tag, '2.0.0')
  assert.equal(deadlineTimers.size, 2)
  requests[3].finish('2.0.0')
  requests[0].finish()

  assert.deepEqual((await check).map(({ name }) => name), ['aaa', 'bbb', 'ccc'])
  assert.equal((await exact).version, '2.0.0')
  assert.deepEqual(await joined, await exact)
  assert.equal(deadlineTimers.size, 0)
  assert.equal(requests.length, 4)
})

test('a header timeout releases the next registry request and discards a late response', async () => {
  const late = Promise.withResolvers()
  const calls = []
  let cancelLateBody = false
  let expire
  const registry = new PluginRegistry({
    concurrency: 1,
    schedule(callback, delay) {
      if (delay === 6_000) expire = callback
    },
    cancelSchedule() {},
    async fetchImpl(url) {
      const [, name] = new URL(url).pathname.split('/')
      calls.push(name)
      return calls.length === 1 ? late.promise : response({ name, version: '1.0.0' })
    },
  })
  const stalled = registry.fetchManifest('slow').catch(error => error)
  const next = registry.fetchManifest('next')
  try {
    await nextTurn()
    assert.deepEqual(calls, ['slow'])
    expire()
    assert.equal((await stalled).name, 'AbortError')
    assert.equal((await next).name, 'next')
    assert.deepEqual(calls, ['slow', 'next'])
    assert.equal((await registry.fetchManifest('slow')).name, 'slow')
  } finally {
    late.resolve(new Response(new ReadableStream({ cancel() { cancelLateBody = true } })))
    await nextTurn()
  }
  assert.equal(cancelLateBody, true)
})

test('registry failures become bounded per-package unavailable results', async () => {
  const registry = new PluginRegistry({
    fetchImpl: async () => { throw new Error('network failed with secret diagnostic') },
  })
  assert.deepEqual(await registry.check(['example']), [{ name: 'example', error: 'unavailable' }])

  const missing = new PluginRegistry({ fetchImpl: async () => response({}, false) })
  await assert.rejects(missing.fetchManifest('example'), /HTTP 404/u)
})

test('registry releases an unread error body without waiting for it to finish', async () => {
  let cancelled = false
  const registry = new PluginRegistry({
    fetchImpl: async () => new Response(new ReadableStream({ cancel() { cancelled = true } }), { status: 503 }),
  })
  await assert.rejects(registry.fetchManifest('example'), /HTTP 503/u)
  assert.equal(cancelled, true)
})

test('registry bounds decoded manifest bytes even when the response declares a small body', async () => {
  const manifest = { name: 'example', version: '1.0.0', readme: 'x'.repeat(64) }
  const registry = new PluginRegistry({
    maxBytes: 32,
    fetchImpl: async () => new Response(JSON.stringify(manifest), {
      headers: { 'content-length': '8', 'content-encoding': 'gzip' },
    }),
  })
  await assert.rejects(registry.fetchManifest('example'), /response.*size limit/u)
})

test('registry keeps JSON BOM handling and accepts compressed data within the decoded byte limit', async () => {
  const manifest = { name: 'example', version: '1.0.0' }
  const body = '\uFEFF' + JSON.stringify(manifest)
  const maxBytes = Buffer.byteLength(body)
  const registry = new PluginRegistry({
    maxBytes,
    fetchImpl: async () => new Response(body, {
      headers: { 'content-length': String(maxBytes + 1), 'content-encoding': 'gzip' },
    }),
  })
  assert.deepEqual(await registry.fetchManifest('example'), manifest)
})

test('registry releases a stalled manifest and admits retry when the body deadline expires', async () => {
  const reading = Promise.withResolvers()
  let closeBody
  let expire
  let cancelled = false
  let pendingResponse
  let failure
  let requests = 0
  const registry = new PluginRegistry({
    schedule: callback => { expire = callback },
    cancelSchedule() {},
    async fetchImpl() {
      if (++requests > 1) return new Response('{"name":"example","version":"1.0.0"}')
      pendingResponse = new Response(new ReadableStream({
        pull(controller) {
          closeBody = () => controller.close()
          reading.resolve()
        },
        cancel() { cancelled = true },
      }))
      return pendingResponse
    },
  })
  const attempt = registry.fetchManifest('example').catch(error => { failure = error })
  await reading.promise
  expire()
  try {
    await nextTurn()
    assert.equal(failure?.name, 'AbortError')
    assert.equal(cancelled, true)
    assert.equal(pendingResponse.body.locked, false)
    assert.equal((await registry.fetchManifest('example')).version, '1.0.0')
  } finally {
    if (!cancelled) closeBody()
    await attempt
  }
})
