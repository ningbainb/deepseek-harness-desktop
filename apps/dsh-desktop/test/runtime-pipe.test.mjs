import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { createConnection, createServer, Socket } from 'node:net'
import { test } from 'node:test'

import {
  createRuntimePipeIdentity,
  createRuntimePipeServer,
  MAX_POSIX_PIPE_ADDRESS_BYTES,
  RuntimePipeClient,
  RUNTIME_PIPE_PROTOCOL_VERSION,
} from '../src/runtime-pipe.mjs'
import { createFrameReader, writeFrame } from '../src/runtime-pipe-framing.mjs'

test('macOS runtime pipe falls back to a bounded socket path when TMPDIR is long', () => {
  const identity = createRuntimePipeIdentity({
    platform: 'darwin',
    temporaryDirectory: `/var/folders/${'long-segment/'.repeat(12)}T`,
  })

  assert.match(identity.address, /^\/tmp\/dsh-desktop-[0-9a-f]{48}\.sock$/u)
  assert.ok(Buffer.byteLength(identity.address, 'utf8') <= MAX_POSIX_PIPE_ADDRESS_BYTES)

  const short = createRuntimePipeIdentity({ platform: 'darwin', temporaryDirectory: '/private/tmp' })
  assert.match(short.address, /^\/private\/tmp\/dsh-desktop-[0-9a-f]{48}\.sock$/u)
})

test('runtime pipe authenticates, chunks bodies, and preserves response metadata', async (t) => {
  const identity = createRuntimePipeIdentity()
  const server = await createRuntimePipeServer({
    identity,
    runtimeVersion: '0.1.5-rc.2',
    profile: 'desktop',
    fetch: async (request) => new Response(await request.arrayBuffer(), {
      status: 201,
      headers: { 'content-type': 'application/octet-stream', 'x-runtime-test': 'ok' },
    }),
    openStream: async function * () {},
  })
  t.after(() => server.close())

  const client = new RuntimePipeClient(identity)
  const body = new Uint8Array(700_000).map((_, index) => index % 251)
  const response = await client.fetch('http://dsh.internal/api/echo', { method: 'POST', body })

  assert.equal(response.status, 201)
  assert.equal(response.headers.get('x-runtime-test'), 'ok')
  assert.deepEqual(new Uint8Array(await response.arrayBuffer()), body)
  assert.deepEqual(await client.probe(), {
    type: 'hello',
    protocolVersion: RUNTIME_PIPE_PROTOCOL_VERSION,
    runtimeVersion: '0.1.5-rc.2',
    profile: 'desktop',
    generation: identity.generation,
  })
})

test('peers without binary negotiation exchange large JSON-fragmented values in both directions', async context => {
  const identity = createRuntimePipeIdentity()
  const snapshot = { type: 'snapshot', text: '跨版本兼容\n'.repeat(66_000) }
  const version = RUNTIME_PIPE_PROTOCOL_VERSION
  const server = await createRuntimePipeServer({
    identity, runtimeVersion: 'test', profile: 'desktop',
    fetch: async () => new Response('ok'),
    openStream: async function * (_endpoint, payload) { yield payload },
  })
  context.after(() => server.close())
  const socket = createConnection(identity.address)
  context.after(() => socket.destroy())
  const receive = createFrameReader(socket)
  await writeFrame(socket, {
    type: 'hello', protocolVersion: version, token: identity.token, generation: identity.generation,
  })
  const reply = await receive()
  assert.equal(reply.type, 'hello')
  assert.equal(reply.binaryFragments, undefined)
  receive.enableFragments()
  await writeFrame(socket, { type: 'stream-open', endpoint: 'session/follow', payload: snapshot })
  assert.deepEqual(await receive(), { type: 'stream-item', value: snapshot })
  assert.deepEqual(await receive(), { type: 'stream-end' })
})

test('runtime pipe transports cancellation-aware logical streams', async (t) => {
  const identity = createRuntimePipeIdentity()
  let hostCancelled = false
  const failures = []
  const largeHistory = {
    type: 'snapshot',
    records: [{ sequence: 1, message: `历史上下文-${'测试中文'.repeat(180_000)}` }],
    projections: { values: {} },
  }
  assert.ok(Buffer.byteLength(JSON.stringify({ type: 'stream-item', value: largeHistory })) > 512 * 1024)
  const server = await createRuntimePipeServer({
    identity,
    runtimeVersion: '0.1.5-rc.2',
    profile: 'desktop',
    fetch: async () => new Response('not found', { status: 404 }),
    onFailure: diagnostic => failures.push(diagnostic),
    openStream: async (endpoint, payload, signal) => (async function * () {
      assert.equal(endpoint, 'session/observe')
      assert.deepEqual(payload, { sessionId: 'session-1' })
      try {
        yield largeHistory
        await new Promise((resolve, reject) => {
          signal.addEventListener('abort', () => reject(signal.reason), { once: true })
        })
      } finally {
        hostCancelled = signal.aborted
      }
    })(),
  })
  t.after(() => server.close())

  const controller = new AbortController()
  const client = new RuntimePipeClient(identity)
  const stream = client.openStream('session/observe', { sessionId: 'session-1' }, controller.signal)
  assert.deepEqual((await stream.next()).value, largeHistory)
  controller.abort(new Error('test cancellation'))
  await assert.rejects(stream.next(), /test cancellation|cancelled|disconnected/u)
  const deadline = Date.now() + 1_000
  while (!hostCancelled && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  assert.equal(hostCancelled, true)
  assert.deepEqual(failures, [])
})

test('a timed-out pipe connection can be reopened once before any hello or request bytes', async (t) => {
  const identity = createRuntimePipeIdentity()
  const posts = []
  let reads = 0
  const server = await createRuntimePipeServer({
    identity, runtimeVersion: '0.4.0-alpha.1', profile: 'desktop',
    async fetch(request) {
      if (request.method === 'GET') {
        reads++
        return new Response('loaded')
      }
      posts.push(await request.text())
      if (posts.at(-1) === 'upstream failure') throw Object.assign(new Error('connect failed'), { code: 'ETIMEDOUT' })
      return new Response('ok')
    },
    openStream: async function * () {},
  })
  t.after(() => server.close())
  const client = new RuntimePipeClient(identity)
  const open = Socket.prototype.connect
  let attempts = 0
  let failures = 1
  let cancel
  let address = identity.address
  t.mock.method(Socket.prototype, 'connect', function (...args) {
    const options = Array.isArray(args[0]) ? args[0][0] : args[0]
    if ((options?.path ?? options) !== identity.address) return open.apply(this, args)
    attempts++
    if (failures-- <= 0) return open.apply(this, args)
    queueMicrotask(() => {
      this.destroy(Object.assign(new Error('pipe busy'), { code: 'ETIMEDOUT', syscall: 'connect', address }))
      cancel?.abort()
    })
    return this
  })
  const post = body => client.fetch('http://dsh.internal/api/session/prompt', { method: 'POST', body, signal: cancel?.signal })
  assert.equal(await (await post('one user message')).text(), 'ok')
  assert.equal(attempts, 2)
  assert.deepEqual(posts, ['one user message'])
  await assert.rejects(post('upstream failure'))
  assert.equal(attempts, 3)
  assert.deepEqual(posts, ['one user message', 'upstream failure'])
  failures = 2
  await assert.rejects(post('still busy'), { code: 'ETIMEDOUT' })
  assert.equal(attempts, 5)
  failures = 1
  cancel = new AbortController()
  await assert.rejects(post('cancelled'))
  assert.equal(attempts, 6)
  assert.deepEqual(posts, ['one user message', 'upstream failure'])
  failures = 1
  address = 'unrelated'
  await assert.rejects(client.fetch('http://dsh.internal/'), { code: 'ETIMEDOUT' })
  assert.equal(attempts, 7)
  assert.equal(reads, 0)
  failures = 1
  address = identity.address
  assert.equal(await (await client.fetch('http://dsh.internal/')).text(), 'loaded')
  assert.equal(attempts, 9)
  assert.equal(reads, 1)
})

test('runtime pipe rejects the wrong generation before dispatch', async (t) => {
  const identity = createRuntimePipeIdentity()
  let dispatched = false
  const server = await createRuntimePipeServer({
    identity,
    runtimeVersion: '0.1.5-rc.2',
    profile: 'desktop',
    fetch: async () => {
      dispatched = true
      return new Response('unexpected')
    },
    openStream: async function * () {},
  })
  t.after(() => server.close())
  const stale = new RuntimePipeClient({ ...identity, generation: createRuntimePipeIdentity().generation })

  await assert.rejects(stale.fetch('http://dsh.internal/api/test'), /handshake|authentication|closed/u)
  assert.equal(dispatched, false)
})

test('runtime pipe resolves response metadata before a streamed body ends', async (t) => {
  const identity = createRuntimePipeIdentity()
  let finish
  const gate = new Promise(resolve => { finish = resolve })
  const server = await createRuntimePipeServer({
    identity,
    runtimeVersion: '0.1.5-rc.2',
    profile: 'desktop',
    fetch: async () => new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(Buffer.from('first'))
        void gate.then(() => {
          controller.enqueue(Buffer.from('second'))
          controller.close()
        })
      },
    })),
    openStream: async function * () {},
  })
  t.after(() => server.close())
  const client = new RuntimePipeClient(identity)
  const response = await client.fetch('http://dsh.internal/stream')
  const reader = response.body.getReader()
  const first = await reader.read()
  assert.equal(Buffer.from(first.value).toString('utf8'), 'first')
  finish()
  const second = await reader.read()
  assert.equal(Buffer.from(second.value).toString('utf8'), 'second')
  assert.equal((await reader.read()).done, true)
})

test('runtime pipe carries bounded bidirectional values and half-close', async (t) => {
  const identity = createRuntimePipeIdentity()
  const server = await createRuntimePipeServer({
    identity,
    runtimeVersion: '0.1.5-rc.2',
    profile: 'desktop',
    fetch: async () => new Response('ok'),
    openStream: async function * () {},
    openDuplex: async function * (endpoint, payload, input) {
      assert.equal(endpoint, 'websocket')
      assert.deepEqual(payload, { path: '/terminal' })
      for await (const value of input) yield `echo:${value}`
    },
  })
  t.after(() => server.close())
  const client = new RuntimePipeClient(identity)
  const duplex = client.openDuplex('websocket', { path: '/terminal' })
  await duplex.write('one')
  await duplex.write('two')
  await duplex.close()
  const values = []
  for await (const value of duplex) values.push(value)
  assert.deepEqual(values, ['echo:one', 'echo:two'])
})

for (const contentBytes of [600 * 1024, 1024 * 1024, 5 * 1024 * 1024]) {
  test(`runtime pipe reopens lossless ${contentBytes}-byte history snapshots`, async (context) => {
    const identity = createRuntimePipeIdentity()
    const snapshot = {
      type: 'snapshot',
      records: [{ type: 'tool/result', content: '中文\\n"'.repeat(Math.ceil(contentBytes / 9)) }],
      hasMore: false,
    }
    assert.ok(Buffer.byteLength(JSON.stringify(snapshot)) > contentBytes)
    const server = await createRuntimePipeServer({
      identity,
      runtimeVersion: '0.2.0-rc.2',
      profile: 'desktop',
      fetch: async () => new Response('ok'),
      openStream: async function * () { yield snapshot; yield { type: 'append', sequence: 2 } },
      openDuplex: async function * (endpoint, payload, input) {
        if (endpoint === 'echo') {
          for await (const item of input) yield item
        } else {
          assert.equal(endpoint, 'session/follow')
          yield snapshot
          yield { type: 'append', sequence: 2 }
        }
      },
    })
    context.after(() => server.close())
    const client = new RuntimePipeClient(identity)
    for (let cycle = 0; cycle < 3; cycle += 1) {
      for (const source of [
        client.openStream('session/follow', { sessionId: 'synthetic' }),
        client.openDuplex('session/follow', { sessionId: 'synthetic' }),
      ]) {
        const items = []
        for await (const item of source) items.push(item)
        assert.deepEqual(items, [snapshot, { type: 'append', sequence: 2 }])
      }
    }
    const echo = client.openDuplex('echo', { largePayload: snapshot })
    const reading = (async () => {
      const items = []
      for await (const item of echo) items.push(item)
      return items
    })()
    await Promise.all([echo.write(snapshot), echo.write({ sequence: 3 }), echo.write(snapshot)])
    await echo.close()
    assert.deepEqual(await reading, [snapshot, { sequence: 3 }, snapshot])
  })
}

test('runtime carrier failures retain correlation without exposing host secrets', async context => {
  const identity = createRuntimePipeIdentity()
  const diagnostics = []
  const secret = 'synthetic-key-must-never-appear'
  const server = await createRuntimePipeServer({
    identity, runtimeVersion: '0.2.0-rc.2', profile: 'desktop',
    fetch: async () => new Response('ok'),
    openStream: async function * () {
      const error = new Error(secret)
      error.name = secret
      throw error
    },
    onFailure: diagnostic => diagnostics.push(diagnostic),
  })
  context.after(() => server.close())
  const client = new RuntimePipeClient(identity)
  await assert.rejects(client.openStream('session/follow', { secret }).next(), error => {
    assert.match(error.message, /runtime carrier transport\/host-failure \[[a-f0-9]{24}\]/u)
    assert.equal(error.message.includes(secret), false)
    assert.equal(error.message.includes(diagnostics[0].correlationId), true)
    return true
  })
  assert.equal(diagnostics.length, 1)
  assert.equal(diagnostics[0].endpoint, 'session/follow')
  assert.equal(JSON.stringify(diagnostics).includes(secret), false)
})

test('duplex cancel interrupts an uncompleted large open without waiting for acknowledgement', async context => {
  const identity = createRuntimePipeIdentity()
  const server = await createRuntimePipeServer({
    identity, runtimeVersion: '0.2.0-rc.2', profile: 'desktop',
    fetch: async () => new Response('ok'), openStream: async function * () {},
    openDuplex: async function * () { yield 'unexpected' },
  })
  context.after(() => server.close())
  const source = new RuntimePipeClient(identity).openDuplex('session/follow', { value: 'x'.repeat(5 * 1024 * 1024) })
  source.cancel(new Error('large open cancelled'))
  await assert.rejects(source[Symbol.asyncIterator]().next(), /large open cancelled/u)
})

test('runtime pipe fragments oversized duplex input and output without losing UTF-8 context', async (t) => {
  const identity = createRuntimePipeIdentity()
  const context = `context-start-${'上下文识别'.repeat(160_000)}-context-end`
  assert.ok(Buffer.byteLength(JSON.stringify({ type: 'duplex-input', value: context })) > 512 * 1024)
  const server = await createRuntimePipeServer({
    identity,
    runtimeVersion: '0.1.5-rc.2',
    profile: 'desktop',
    fetch: async () => new Response('ok'),
    openStream: async function * () {},
    openDuplex: async function * (_endpoint, _payload, input) {
      for await (const value of input) yield { restored: value }
    },
  })
  t.after(() => server.close())
  const client = new RuntimePipeClient(identity)
  const duplex = client.openDuplex('session/follow', { sessionId: 'large-context' })
  await duplex.write(context)
  await duplex.close()
  const values = []
  for await (const value of duplex) values.push(value)
  assert.deepEqual(values, [{ restored: context }])
})

test('runtime pipe rejects an interrupted fragmented stream without yielding partial history', async (t) => {
  const identity = createRuntimePipeIdentity()
  const logical = Buffer.from(JSON.stringify({
    type: 'stream-item',
    value: { type: 'snapshot', records: [{ message: '不应该出现的部分历史'.repeat(80_000) }] },
  }))
  const rawServer = createServer((socket) => {
    let buffered = Buffer.alloc(0)
    let accepted = false
    socket.on('data', (chunk) => {
      buffered = Buffer.concat([buffered, chunk])
      for (;;) {
        const newline = buffered.indexOf(10)
        if (newline === -1) return
        const frame = JSON.parse(buffered.subarray(0, newline).toString('utf8'))
        buffered = buffered.subarray(newline + 1)
        if (frame.type === 'hello') {
          socket.write(`${JSON.stringify({
            type: 'hello',
            protocolVersion: RUNTIME_PIPE_PROTOCOL_VERSION,
            runtimeVersion: '0.1.5-rc.2',
            profile: 'desktop',
            generation: identity.generation,
          })}\n`)
          continue
        }
        if (frame.type === 'stream-open' && !accepted) {
          accepted = true
          const id = '0123456789abcdef0123456789abcdef'
          const chunkBytes = 192 * 1024
          socket.write(`${JSON.stringify({
            type: 'message-start',
            id,
            bytes: logical.length,
            count: Math.ceil(logical.length / chunkBytes),
            sha256: createHash('sha256').update(logical).digest('hex'),
          })}\n`)
          socket.end(`${JSON.stringify({
            type: 'message-chunk',
            id,
            index: 0,
            body: logical.subarray(0, chunkBytes).toString('base64'),
          })}\n`)
        }
      }
    })
  })
  await new Promise((resolve, reject) => {
    rawServer.once('error', reject)
    rawServer.listen(identity.address, resolve)
  })
  t.after(() => new Promise((resolve, reject) => rawServer.close(error => error ? reject(error) : resolve())))

  const stream = new RuntimePipeClient(identity).openStream('session/observe', { sessionId: 'interrupted' })
  await assert.rejects(stream.next(), error => {
    assert.equal(error.code, 'transport/message-truncated')
    return true
  })
})

test('cancelled downloads release a pending producer even when it ignores the request signal', { timeout: 5000 }, async t => {
  const identity = createRuntimePipeIdentity()
  const cancelled = Promise.withResolvers()
  const body = new ReadableStream({
    start(controller) { controller.enqueue(new Uint8Array([42])) },
    pull() { return new Promise(() => {}) },
    cancel() { cancelled.resolve() },
  })
  const server = await createRuntimePipeServer({
    identity, profile: 'desktop', runtimeVersion: 'test', openStream: async function * () {},
    fetch: () => new Response(body),
  })
  t.after(() => server.close())
  const response = await new RuntimePipeClient(identity).fetch('http://dsh.internal/file')
  const reader = response.body.getReader()
  assert.deepEqual((await reader.read()).value, Buffer.from([42]))
  await reader.cancel()
  await cancelled.promise
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(body.locked, false)
})

test('HEAD discards the producer without pulling the entire asset and 205 returns a null body', { timeout: 5000 }, async t => {
  const identity = createRuntimePipeIdentity()
  let cancelled = false
  const server = await createRuntimePipeServer({
    identity, profile: 'desktop', runtimeVersion: 'test', openStream: async function * () {},
    fetch: request => request.method === 'HEAD'
      ? new Response(new ReadableStream({ cancel() { cancelled = true } }), { headers: { 'content-length': '42' } })
      : new Response(null, { status: 205 }),
  })
  t.after(() => server.close())
  const client = new RuntimePipeClient(identity)
  const head = await client.fetch('http://dsh.internal/file', { method: 'HEAD' })
  assert.equal(head.headers.get('content-length'), '42')
  assert.equal(head.body, null)
  assert.equal(cancelled, true)
  const reset = await client.fetch('http://dsh.internal/reset')
  assert.equal(reset.status, 205)
  assert.equal(reset.body, null)
})

test('aborting an upload unblocks the request reader and rejects with the caller reason', { timeout: 5000 }, async t => {
  const identity = createRuntimePipeIdentity()
  const ready = Promise.withResolvers()
  const controller = new AbortController()
  const reason = new Error('upload cancelled')
  let cancelled
  const body = new ReadableStream({
    pull() { ready.resolve(); return new Promise(() => {}) },
    cancel(value) { cancelled = value },
  }, { highWaterMark: 0 })
  const server = await createRuntimePipeServer({
    identity, profile: 'desktop', runtimeVersion: 'test', openStream: async function * () {},
    fetch: async request => new Response(await request.arrayBuffer()),
  })
  t.after(() => server.close())
  const pending = new RuntimePipeClient(identity).fetch('http://dsh.internal/upload', {
    method: 'POST', body, duplex: 'half', signal: controller.signal,
  })
  await ready.promise
  controller.abort(reason)
  await assert.rejects(pending, error => error === reason)
  assert.equal(cancelled, reason)
  assert.equal(body.locked, false)
})

test('an early peer close during handshake, response or duplex flush does not masquerade as a host error', { timeout: 12_000 }, async t => {
  const identity = createRuntimePipeIdentity()
  const failures = []
  const closed = Promise.withResolvers()
  const server = await createRuntimePipeServer({
    identity, profile: 'desktop', runtimeVersion: 'test', onFailure: value => failures.push(value),
    fetch: async request => {
      if (request.url.endsWith('/host-error')) throw Object.assign(new Error('upstream ended'), { code: 'EPIPE' })
      return new Response('ready')
    },
    openStream: async function * () {},
    openDuplex: async function * (_endpoint, _payload, input, signal) {
      signal.addEventListener('abort', () => closed.resolve(), { once: true })
      try {
        for await (const value of input) yield value
        yield 'final reply'
      } finally { closed.resolve() }
    },
  })
  t.after(() => server.close())
  const leave = async stage => {
    const socket = createConnection(identity.address)
    t.after(() => socket.destroy())
    const read = createFrameReader(socket)
    await once(socket, 'connect')
    await writeFrame(socket, {
      type: 'hello', protocolVersion: RUNTIME_PIPE_PROTOCOL_VERSION, token: identity.token, generation: identity.generation,
    })
    if (stage === 'handshake') return socket.destroy()
    assert.equal((await read()).type, 'hello')
    if (stage === 'duplex') {
      await writeFrame(socket, { type: 'duplex-open', endpoint: 'echo', payload: {} })
      socket.end()
      return
    }
    await writeFrame(socket, { type: 'request-start', url: 'http://dsh.internal/status', method: 'GET', headers: {} })
    await writeFrame(socket, { type: 'request-end' })
    socket.destroy()
  }
  await Promise.all(['handshake', 'response', 'duplex'].map(leave))
  await closed.promise
  const client = new RuntimePipeClient(identity)
  assert.equal(await (await client.fetch('http://dsh.internal/status')).text(), 'ready')
  assert.deepEqual(failures, [])
  // An upstream or plugin failure on a healthy local connection is still real.
  await assert.rejects(client.fetch('http://dsh.internal/host-error'), /transport\/host-failure/u)
  assert.equal(failures.length, 1)
  assert.equal(failures[0].operation, 'request-start')
})

test('duplex disconnect and server close suppress disconnect noise while keeping host and frame errors visible', async t => {
  const identity = createRuntimePipeIdentity()
  const failures = []
  const opened = Promise.withResolvers()
  const server = await createRuntimePipeServer({
    identity, profile: 'desktop', runtimeVersion: 'test',
    fetch: async () => new Response('ok'),
    openStream: async function * () {},
    onFailure: diagnostic => failures.push(diagnostic),
    openDuplex: async function * (endpoint, _payload, input, signal) {
      if (endpoint === 'host-error') throw new Error('boom')
      if (endpoint === 'wait-close') {
        opened.resolve()
        await new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true })
        })
      }
      for await (const value of input) yield value
    },
  })
  t.after(() => server.close().catch(() => {}))

  // (a) Aborting client during active duplex-open emits no failure diagnostic
  const client = new RuntimePipeClient(identity)
  const waitController = new AbortController()
  const waiting = client.openDuplex('wait-close', {}, waitController.signal)
  const iter = waiting[Symbol.asyncIterator]()
  const nextItem = iter.next()
  await opened.promise
  waitController.abort(new Error('client closed'))
  await assert.rejects(nextItem)
  await new Promise(resolve => setTimeout(resolve, 40))
  assert.deepEqual(failures, [])

  // (b) Invalid duplex input frame still triggers onFailure
  const badSocket = createConnection(identity.address)
  t.after(() => badSocket.destroy())
  const read = createFrameReader(badSocket)
  await writeFrame(badSocket, {
    type: 'hello', protocolVersion: RUNTIME_PIPE_PROTOCOL_VERSION, token: identity.token, generation: identity.generation,
  })
  await read()
  await writeFrame(badSocket, { type: 'duplex-open', endpoint: 'echo', payload: {} })
  await writeFrame(badSocket, { type: 'not-a-valid-frame' })
  await new Promise(resolve => setTimeout(resolve, 50))
  assert.ok(failures.some(item => item.operation === 'duplex-open'))

  // (c) Real host error still triggers onFailure
  failures.length = 0
  const failing = client.openDuplex('host-error', {})
  await assert.rejects(failing[Symbol.asyncIterator]().next(), /transport\/host-failure/u)
  assert.equal(failures.length, 1)
  assert.equal(failures[0].code, 'transport/host-failure')
  assert.equal(failures[0].operation, 'duplex-open')

  // (d) server.close() during active duplex-open emits no failure diagnostic
  failures.length = 0
  const openedForClose = Promise.withResolvers()
  const server2Identity = createRuntimePipeIdentity()
  const server2 = await createRuntimePipeServer({
    identity: server2Identity, profile: 'desktop', runtimeVersion: 'test',
    fetch: async () => new Response('ok'),
    openStream: async function * () {},
    onFailure: diagnostic => failures.push(diagnostic),
    openDuplex: async function * (_endpoint, _payload, input) {
      openedForClose.resolve()
      for await (const value of input) yield value
    },
  })
  const client2 = new RuntimePipeClient(server2Identity)
  const d2 = client2.openDuplex('hold', {})
  const d2Next = d2[Symbol.asyncIterator]().next()
  await openedForClose.promise
  await server2.close()
  await assert.rejects(d2Next)
  await new Promise(resolve => setTimeout(resolve, 40))
  assert.deepEqual(failures, [])
})
