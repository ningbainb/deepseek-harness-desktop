// A test-only Node preload. Keep the real managed profile and its SDK
// middleware, but make all sockets local, including redirects and plugins.
import './evolution-loopback-only.mjs'
import assert from 'node:assert/strict'

const target = new URL(process.env.DSH_RELAY_TEST_ORIGIN)
assert.equal(target.origin, 'http://127.0.0.1:' + target.port)
assert.equal(target.href, target.origin + '/')
const original = globalThis.fetch
globalThis.fetch = (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input)
  if (url.origin !== 'https://api.1521003.xyz') return original(input, init)
  const next = target.origin + url.pathname + url.search
  return original(input instanceof Request ? new Request(next, input) : next, init)
}
