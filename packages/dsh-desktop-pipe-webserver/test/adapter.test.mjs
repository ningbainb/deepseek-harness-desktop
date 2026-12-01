import assert from 'node:assert/strict'
import test from 'node:test'

import { Context } from '@deepseek-ai/cordis'
import { apply, DesktopPipeWebServer } from '../lib/index.mjs'

function server() {
  return new DesktopPipeWebServer(new Context())
}

test('pipe surface advertises the real Desktop URL to official context consumers without a TCP listener', async context => {
  const ctx = new Context()
  context.after(() => ctx.fiber.dispose())
  apply(ctx)
  assert.ok(ctx.get('webApp'))
  assert.equal(ctx.webApp.getAdvertisedUrl(), 'dsh-runtime://app/')
  assert.equal(ctx.webServer.port, 0)
  assert.equal(ctx.webServer.host, '127.0.0.1')
})

test('adapter dispatches exact and longest-prefix routes without listening', async () => {
  const web = server()
  web.register({ kind: 'prefix', path: '/items', handler: (_req, res) => res.end('short') })
  web.register({ kind: 'prefix', path: '/items/deep', handler: (req, res) => {
    assert.equal(req.socket.remoteAddress, '127.0.0.1')
    res.writeHead(200, { 'content-type': 'text/plain' })
    res.end(req.url)
  } })
  web.register({ kind: 'exact', path: '/items/deep/one', handler: (_req, res) => res.end('exact') })

  assert.equal(await (await web.fetch(new Request('http://dsh.internal/items/value'))).text(), 'short')
  assert.equal(await (await web.fetch(new Request('http://dsh.internal/items/deep/value?q=1'))).text(), '/items/deep/value?q=1')
  assert.equal(await (await web.fetch(new Request('http://dsh.internal/items/deep/one'))).text(), 'exact')
  assert.equal((await web.fetch(new Request('http://dsh.internal/missing'))).status, 404)
})

test('Cordis service proxy retains route registry method ownership', async () => {
  const ctx = new Context()
  apply(ctx)
  const web = ctx.get('webServer')
  assert.ok(web)
  web.register({ kind: 'exact', path: '/', handler: (_req, res) => res.end('root') })
  assert.equal(await (await web.fetch(new Request('http://dsh.internal/'))).text(), 'root')
  assert.deepEqual(ctx.get('webRuntime').trustedHosts, [])
})

test('adapter preserves streamed responses and request bodies', async () => {
  const web = server()
  web.register({ kind: 'exact', path: '/stream', handler: async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(Buffer.from(chunk))
    res.writeHead(201, { 'x-body': Buffer.concat(chunks).toString('utf8') })
    res.write('first')
    queueMicrotask(() => res.end('second'))
  } })

  const response = await web.fetch(new Request('http://dsh.internal/stream', { method: 'POST', body: 'payload' }))
  assert.equal(response.status, 201)
  assert.equal(response.headers.get('x-body'), 'payload')
  assert.equal(await response.text(), 'firstsecond')
})

test('adapter preserves callback-style responses after the handler returns', async () => {
  const web = server()
  web.register({ kind: 'exact', path: '/callback', handler: (_req, res) => {
    setImmediate(() => {
      res.writeHead(200, { 'content-type': 'text/plain' })
      res.end('callback body')
    })
  } })

  const response = await web.fetch(new Request('http://dsh.internal/callback'))
  assert.equal(response.status, 200)
  assert.equal(await response.text(), 'callback body')
})

test('adapter normalizes custom-scheme authority and bridges index authorization', async () => {
  const ctx = new Context()
  let observed
  ctx.provide('connection', {
    authorizeIndex(req, res) {
      observed = req.headers
      res.writeHead(303, { location: '/', 'set-cookie': 'dsh-auth-test=signed; Path=/; HttpOnly; SameSite=Strict' })
      res.end()
      return false
    },
  })
  const web = new DesktopPipeWebServer(ctx)
  const response = await web.authorizeIndex(new Request('http://dsh.internal/?token=private', {
    headers: {
      host: 'attacker.invalid',
      origin: 'dsh-runtime://app',
      'sec-fetch-site': 'cross-site',
      cookie: 'existing=value',
    },
  }))

  assert.equal(observed.host, '127.0.0.1')
  assert.equal(observed.origin, 'http://127.0.0.1')
  assert.equal(observed['sec-fetch-site'], 'same-origin')
  assert.equal(observed.cookie, 'existing=value')
  assert.equal(response.status, 303)
  assert.equal(response.headers.get('location'), '/')
  assert.match(response.headers.get('set-cookie'), /^dsh-auth-test=signed;/u)
})

test('Alpha.2 index exchanges the official entry token and enforces cookie admission', async () => {
  const ctx = new Context()
  const web = new DesktopPipeWebServer(ctx)
  ctx.provide('connection', {
    admit: req => req.headers.cookie === 'official=signed' ? { peer: {} } : { rejection: 401 },
  })
  ctx.on('webserver/entry-url', (base, entries) => {
    entries.push({ label: 'dsh web', url: new URL('?token=test', base).href, open: true })
  })
  ctx.on('webserver/request', async (req, res, next) => {
    if (req.url !== '/?token=test') return next()
    res.writeHead(303, { 'set-cookie': 'official=signed; HttpOnly' })
    res.end()
  })
  const launch = web.authenticatedEntryUrl()
  const exchange = await web.authorizeIndex(new Request(launch))
  assert.equal(exchange.status, 303)
  assert.equal(exchange.headers.get('set-cookie'), 'official=signed; HttpOnly')
  assert.equal(await web.authorizeIndex(new Request('http://dsh.internal/', {
    headers: { cookie: 'official=signed' },
  })), undefined)
  assert.equal((await web.authorizeIndex(new Request('http://dsh.internal/'))).status, 401)
})

test('adapter request cancellation cannot emit an unhandled Readable error', async () => {
  const web = server()
  let observedAbort = false
  web.register({ kind: 'exact', path: '/cancel', handler: req => new Promise(resolve => {
    req.once('aborted', () => { observedAbort = true; resolve() })
  }) })
  const controller = new AbortController()
  const response = web.fetch(new Request('http://dsh.internal/cancel', { signal: controller.signal }))
  await new Promise(resolve => setImmediate(resolve))
  controller.abort(new Error('expected cancellation'))
  assert.equal((await response).status, 500)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(observedAbort, true)
})

test('adapter ignores asynchronous response writes after request cancellation', async () => {
  const web = server()
  let release
  let settleLateWrite
  const lateWrite = new Promise((resolve, reject) => { settleLateWrite = { resolve, reject } })
  web.register({ kind: 'exact', path: '/cancel-late-write', handler: async (_req, res) => {
    await new Promise(resolve => { release = resolve })
    try {
      res.writeHead(200, { 'content-type': 'application/octet-stream' })
      res.end('late body')
      settleLateWrite.resolve()
    } catch (error) {
      settleLateWrite.reject(error)
      throw error
    }
  } })
  const controller = new AbortController()
  const response = web.fetch(new Request('http://dsh.internal/cancel-late-write', { signal: controller.signal }))
  await new Promise(resolve => setImmediate(resolve))
  controller.abort(new Error('expected cancellation'))
  assert.equal((await response).status, 500)
  release()
  await lateWrite
})

test('adapter resolves late Connection through its actual plugin context without a dependency cycle', async context => {
  const ctx = new Context()
  context.after(() => ctx.fiber.dispose())
  await ctx.plugin({ apply })
  ctx.provide('connection', { authorizeIndex(_request, response) {
    response.writeHead(303, { 'set-cookie': 'official=fixture; HttpOnly; SameSite=Strict' })
    response.end()
    return false
  } })
  const response = await ctx.webServer.authorizeIndex(new Request('http://dsh.internal/'))
  assert.equal(response.status, 303)
  assert.equal(response.headers.get('set-cookie'), 'official=fixture; HttpOnly; SameSite=Strict')
})

test('adapter renders structured injections and raw index taps', () => {
  const ctx = new Context()
  const web = new DesktopPipeWebServer(ctx)
  ctx.on('webserver/index-inject', table => table.push({ kind: 'global', name: '__TEST__', value: { ok: true } }))
  web.tapIndex(html => html.replace('</body>', '<p>tap</p></body>'))
  const html = web.renderIndex('<html><head></head><body></body></html>')
  assert.match(html, /__TEST__/u)
  assert.match(html, /<p>tap<\/p>/u)
})

test('adapter forwards the exact admitted Peer to every fresh index injection', () => {
  const ctx = new Context()
  const web = new DesktopPipeWebServer(ctx)
  const observed = []
  ctx.on('webserver/index-inject', (table, peer) => {
    observed.push(peer)
    table.push({ kind: 'global', name: '__PRINCIPAL__', value: peer.principal })
  })
  const owner = { principal: { kind: 'owner' } }
  const visitor = { principal: { kind: 'visitor' } }
  assert.match(web.renderIndex('<head></head>', owner), /owner/u)
  assert.match(web.renderIndex('<head></head>', visitor), /visitor/u)
  assert.deepEqual(observed, [owner, visitor])
  assert.equal(observed[0], owner)
  assert.equal(observed[1], visitor)
})

test('adapter carries registered upgrade sockets as bounded duplex bytes', async () => {
  const web = server()
  web.registerUpgrade({ path: '/socket', handler: (req, socket) => {
    assert.equal(req.headers.upgrade, 'websocket')
    socket.write('HTTP/1.1 101 Switching Protocols\r\n\r\n')
    socket.on('data', chunk => socket.write(chunk))
    socket.on('end', () => socket.end())
  } })
  const input = (async function * () { yield Buffer.from('client-frame').toString('base64') })()
  const controller = new AbortController()
  const chunks = []
  for await (const chunk of web.openDuplex('websocket', { url: '/socket' }, input, controller.signal)) {
    chunks.push(Buffer.from(chunk, 'base64'))
  }
  assert.match(Buffer.concat(chunks).toString('utf8'), /101 Switching Protocols[\s\S]*client-frame/u)
})

test('pipe upgrade writes drain only after the consumer reads the entire write', async context => {
  const web = server()
  const controller = new AbortController()
  context.after(() => controller.abort())
  let upgraded
  const ready = new Promise(resolve => { upgraded = resolve })
  const payload = Buffer.alloc(300 * 1024, 'p')
  web.registerUpgrade({ path: '/slow-socket', handler: (_req, socket) => {
    const drained = new Promise(resolve => socket.once('drain', resolve))
    let wrote = false
    const accepted = socket.write(payload, () => { wrote = true })
    upgraded({ accepted, drained, wasWritten: () => wrote, socket })
  } })

  const source = web.openDuplex('websocket', { url: '/slow-socket' }, [], controller.signal)[Symbol.asyncIterator]()
  const { accepted, drained, wasWritten, socket } = await ready
  assert.equal(accepted, false)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(wasWritten(), false)
  const first = Buffer.from((await source.next()).value, 'base64')
  assert.equal(wasWritten(), false)
  const second = Buffer.from((await source.next()).value, 'base64')
  assert.deepEqual(Buffer.concat([first, second]), payload)
  await drained
  socket.end('tail')
  assert.equal(Buffer.from((await source.next()).value, 'base64').toString(), 'tail')
  assert.equal((await source.next()).done, true)
})

test('pipe upgrade enforces its byte budget when a producer ignores backpressure', async context => {
  const web = server()
  const controller = new AbortController()
  context.after(() => controller.abort())
  let closed
  const failure = new Promise(resolve => { closed = resolve })
  web.registerUpgrade({ path: '/bounded-socket', handler: (_req, socket) => {
    socket.once('error', closed)
    const bytes = Buffer.alloc(17 * 1024 * 1024)
    assert.equal(socket.write(bytes), false)
    assert.equal(socket.write(bytes), false)
  } })

  web.openDuplex('websocket', { url: '/bounded-socket' }, [], controller.signal)
  assert.match((await failure).message, /write budget exceeded/u)
})

test('pipe upgrade counts the final payload toward the outstanding write budget', async context => {
  const web = server()
  const controller = new AbortController()
  context.after(() => controller.abort())
  let upgraded
  const ready = new Promise(resolve => { upgraded = resolve })
  web.registerUpgrade({ path: '/over-budget-end', handler: (_req, socket) => {
    const rejected = new Promise(resolve => socket.once('error', resolve))
    const bytes = Buffer.alloc(17 * 1024 * 1024)
    socket.write(bytes)
    socket.end(bytes)
    upgraded({ socket, rejected })
  } })

  const output = web.openDuplex('websocket', { url: '/over-budget-end' }, [], controller.signal)
  const { socket, rejected } = await ready
  assert.equal(socket.destroyed, true)
  assert.match((await rejected).message, /write budget exceeded/u)
  await assert.rejects(Array.fromAsync(output), /write budget exceeded/u)
})

test('returning an upgrade iterator closes its socket and releases a blocked write', async context => {
  const web = server()
  const controller = new AbortController()
  context.after(() => controller.abort())
  let upgraded
  const ready = new Promise(resolve => { upgraded = resolve })
  web.registerUpgrade({ path: '/cancel-socket', handler: (_req, socket) => {
    const closed = new Promise(resolve => socket.once('close', resolve))
    const written = new Promise(resolve => socket.write(Buffer.alloc(64 * 1024), resolve))
    upgraded({ socket, closed, written })
  } })

  const source = web.openDuplex('websocket', { url: '/cancel-socket' }, [], controller.signal)[Symbol.asyncIterator]()
  const { socket, closed, written } = await ready
  await source.return()
  await closed
  assert.ok(await written instanceof Error)
  assert.equal(socket.destroyed, true)
})

test('pipe upgrade pauses incoming data until the route reads and releases input on close', async context => {
  const web = server()
  const controller = new AbortController()
  context.after(() => controller.abort())
  let pulled = 0
  let returned = 0
  const frame = Buffer.alloc(128 * 1024, 'i').toString('base64')
  const input = {
    [Symbol.asyncIterator]() {
      return {
        async next() {
          pulled++
          return pulled <= 4 ? { value: frame, done: false } : { done: true }
        },
        async return() { returned++; return { done: true } },
      }
    },
  }
  let upgraded
  const ready = new Promise(resolve => { upgraded = resolve })
  web.registerUpgrade({ path: '/inbound', handler: (_req, socket) => { upgraded(socket) } })
  const output = web.openDuplex('websocket', { url: '/inbound' }, input, controller.signal)[Symbol.asyncIterator]()
  const socket = await ready
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(pulled, 0)
  socket.read(128 * 1024)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(pulled, 1)
  assert.equal(socket.readableLength, 128 * 1024)
  const closed = new Promise(resolve => socket.once('close', resolve))
  await output.return()
  await closed
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(returned, 1)
})

test('real pipe response writes apply backpressure and drain only when the consumer reads', async context => {
  const web = server()
  const controller = new AbortController()
  let responseBridge
  let accepted
  let drained = false
  let releaseDrain
  const drain = new Promise(resolve => { releaseDrain = resolve })
  web.register({ kind: 'exact', path: '/slow-events', handler: (_req, res) => {
    responseBridge = res
    res.on('error', () => {})
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.once('drain', () => { drained = true; releaseDrain() })
    accepted = res.write(Buffer.alloc(64 * 1024, 'a'))
  } })
  const response = await web.fetch(new Request('http://dsh.internal/slow-events', { signal: controller.signal }))
  context.after(() => controller.abort())
  assert.equal(accepted, false, 'a full response queue must tell the HMR producer to stop adding frames')
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(drained, false)
  const reader = response.body.getReader()
  const first = await reader.read()
  assert.equal(first.value.byteLength, 64 * 1024)
  let timeout
  try {
    await Promise.race([drain, new Promise((_, reject) => {
      timeout = setTimeout(() => reject(new Error('consuming the queued response did not emit drain')), 1000)
    })])
  } finally { clearTimeout(timeout) }
  responseBridge.end('tail')
  assert.equal(Buffer.from((await reader.read()).value).toString(), 'tail')
  assert.equal((await reader.read()).done, true)
})

test('HEAD suppresses finite response bytes and cancellation releases a pending ended response', async () => {
  const web = server()
  let bridge
  web.register({ kind: 'exact', path: '/finite', handler: (_req, res) => {
    bridge = res
    res.end('body')
  } })
  const head = await web.fetch(new Request('http://dsh.internal/finite', { method: 'HEAD' }))
  assert.equal(await head.text(), '')
  const response = await web.fetch(new Request('http://dsh.internal/finite'))
  const closed = new Promise(resolve => bridge.once('close', resolve))
  await response.body.cancel()
  let timeout
  try {
    await Promise.race([closed, new Promise((_, reject) => {
      timeout = setTimeout(() => reject(new Error('cancelled response retained pending writes')), 1000)
    })])
  } finally { clearTimeout(timeout) }
  assert.equal(bridge.destroyed, true)
})

test('request cancellation closes an unread blocked response without waiting for its consumer', async () => {
  const web = server()
  const controller = new AbortController()
  let bridge
  web.register({ kind: 'exact', path: '/abort-unread', handler: (_req, res) => {
    bridge = res
    res.write(Buffer.alloc(64 * 1024, 'a'))
  } })
  const response = await web.fetch(new Request('http://dsh.internal/abort-unread', { signal: controller.signal }))
  await new Promise(resolve => setImmediate(resolve))
  const closed = new Promise(resolve => bridge.once('close', resolve))
  controller.abort(new Error('fixture request cancelled'))
  let timeout
  try {
    await Promise.race([closed, new Promise((_, reject) => {
      timeout = setTimeout(() => reject(new Error('unread response cancellation retained a blocked write')), 200)
    })])
  } finally {
    clearTimeout(timeout)
    await response.body.cancel().catch(() => {})
  }
  assert.equal(bridge.destroyed, true)
})

test('upgrade routes receive only the server-owned browser cookie, not renderer payload credentials', async () => {
  const web = server()
  let headers
  web.registerUpgrade({ path: '/authenticated', handler: (req, socket) => {
    headers = req.headers
    socket.end('HTTP/1.1 101 Switching Protocols\r\n\r\n')
  } })
  const input = (async function *() {})()
  const payload = { url: '/authenticated', cookie: 'renderer=forged', headers: { cookie: 'renderer=forged' } }
  await Array.fromAsync(web.openDuplex('websocket', payload, input, new AbortController().signal, 'official=synthetic-session'))
  assert.equal(headers.cookie, 'official=synthetic-session')
  assert.equal(headers.host, '127.0.0.1')
  assert.equal(headers.origin, 'http://127.0.0.1')
  for (const cookie of ['', 'official=value\r\nInjected: bad', {}]) {
    assert.throws(() => web.openDuplex('websocket', payload, input, new AbortController().signal, cookie), /browser cookie/u)
  }
})

test('Alpha.2 resource routes keep the WebServer authorization and method contracts', async () => {
  const ctx = new Context()
  const web = new DesktopPipeWebServer(ctx)
  const peer = { id: 'authenticated-fixture' }
  ctx.on('webserver/authorize', (request, policy) => {
    assert.equal(request.headers.host, '127.0.0.1')
    assert.equal(policy, 'required')
    return request.headers.cookie === 'official=signed'
      ? { kind: 'allow', peer }
      : { kind: 'deny', status: 401 }
  })
  web.register({ kind: 'exact', path: '/resource', async resource(_request, admitted) {
    assert.equal(admitted, peer)
    return Response.json({ ok: true })
  } })
  const url = 'http://dsh.internal/resource'
  assert.equal((await web.fetch(new Request(url))).status, 401)
  const headers = { cookie: 'official=signed' }
  assert.deepEqual(await (await web.fetch(new Request(url, { headers }))).json(), { ok: true })
  assert.equal((await web.fetch(new Request(url, { headers, method: 'HEAD' }))).body, null)
  assert.equal((await web.fetch(new Request(url, { headers, method: 'POST' }))).status, 405)
})
