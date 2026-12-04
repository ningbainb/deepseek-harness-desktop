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
