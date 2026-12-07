import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createConnection, createServer } from 'node:net'

export function sampleTerminal(cacheModule, log) {
  const cache = new cacheModule.ResultCache()
  const scope = { sessionId: 'history-owner-session', principalId: 'history-owner' }
  const writeStarted = performance.now()
  const ref = cache.putText({ ...scope, producerTool: 'shell', text: log, ttlMs: 0 })
  const cacheWriteMs = performance.now() - writeStarted
  assert.ok(typeof ref?.refId === 'string' && ref.refId.length, 'terminal cache did not retain the reference')
  const { refId, totalItems, totalBytes } = ref
  // Each row holds at least one code unit except for the single row of an empty log.
  assert.ok(Number.isSafeInteger(totalItems) && totalItems >= 1 && totalItems <= Math.max(1, log.length),
    'terminal cache returned an invalid item count')
  assert.ok(Number.isSafeInteger(totalBytes) && totalBytes > 0, 'terminal cache returned an invalid byte count')

  const ownerPage = { ...scope, refId, limit: 64, maxBytes: 16_384 }
  const rows = []
  let cacheReadMs = 0
  // Every accepted page adds rows, with the validated item count bounding the read loop.
  while (rows.length < totalItems) {
    const offset = rows.length
    const readStarted = performance.now()
    const page = cache.page({ ...ownerPage, offset })
    cacheReadMs += performance.now() - readStarted
    assert.equal(page?.ok, true, `terminal cache page failed at offset ${offset}`)
    assert.equal(page.refId, refId, 'terminal cache page returned a different reference')
    assert.equal(page.totalFiltered, totalItems, 'terminal cache page changed the item count')
    assert.equal(page.offset, offset, 'terminal cache page changed the requested offset')
    assert.ok(Array.isArray(page.items) && page.items.length > 0 && page.items.length <= ownerPage.limit,
      'terminal cache page returned an invalid row count')
    const nextOffset = offset + page.items.length
    assert.ok(nextOffset <= totalItems, 'terminal cache page exceeded the item count')
    const complete = nextOffset === totalItems
    assert.equal(page.complete, complete, 'terminal cache page returned an invalid completion marker')
    assert.equal(page.nextOffset, complete ? null : nextOffset, 'terminal cache page returned an invalid next offset')
    assert.ok(Buffer.byteLength(JSON.stringify(page.items)) <= ownerPage.maxBytes,
      'terminal cache page exceeded the byte budget')
    for (const row of page.items) {
      assert.ok(row && typeof row.text === 'string' && Object.hasOwn(row, 'text') && Object.keys(row).length === 1,
        'terminal cache page returned an invalid text row')
      rows.push(row.text)
    }
  }

  return {
    rows,
    ownerRef: { totalItems, totalBytes },
    foreignPrincipal: cache.page({ ...ownerPage, principalId: 'history-peer' }),
    foreignSession: cache.page({ ...ownerPage, sessionId: 'history-peer-session' }),
    cacheWriteMs,
    cacheReadMs,
  }
}

export async function transferHistory(pipeModule, snapshot) {
  const identity = pipeModule.createRuntimePipeIdentity()
  const relayAddress = pipeModule.createRuntimePipeIdentity().address
  const followRequest = { sessionId: 'history-benchmark' }
  const ready = { type: 'ready' }
  const suffix = { type: 'append', cursor: snapshot.events.length + 1 }
  let followRequests = 0
  const upstream = await pipeModule.createRuntimePipeServer({
    identity,
    runtimeVersion: 'benchmark',
    profile: 'evolution-history',
    fetch: async () => assert.fail('unexpected history fetch'),
    openStream: async () => assert.fail('expected a duplex history stream'),
    async *openDuplex(endpoint, payload, input) {
      assert.equal(endpoint, 'session/follow')
      assert.deepEqual(payload, followRequest)
      followRequests++
      const messages = input[Symbol.asyncIterator]()
      const first = await messages.next()
      assert.equal(first.done, false, 'session/follow did not receive the ready message')
      assert.deepEqual(first.value, ready)
      assert.equal((await messages.next()).done, true, 'session/follow received extra input')
      yield snapshot
      yield suffix
    },
  })

  let requestBytes = 0
  let responseBytes = 0
  let connections = 0
  const sockets = new Set()
  const relayFailure = new AbortController()
  const relay = createServer({ allowHalfOpen: true }, downstream => {
    connections++
    const upstreamSocket = createConnection({ path: identity.address, allowHalfOpen: true })
    for (const socket of [downstream, upstreamSocket]) {
      sockets.add(socket)
      socket.on('error', error => {
        relayFailure.abort(error)
        downstream.destroy()
        upstreamSocket.destroy()
      })
      socket.once('close', () => sockets.delete(socket))
    }
    downstream.on('data', buffer => { requestBytes += buffer.length })
    upstreamSocket.on('data', buffer => { responseBytes += buffer.length })
    downstream.pipe(upstreamSocket).pipe(downstream)
  })
  relay.on('error', error => relayFailure.abort(error))

  let duplex
  let iterator
  try {
    await once(relay.listen(relayAddress), 'listening')
    const client = new pipeModule.RuntimePipeClient({ ...identity, address: relayAddress })
    const signal = AbortSignal.any([relayFailure.signal, AbortSignal.timeout(15_000)])
    const started = performance.now()
    duplex = client.openDuplex('session/follow', followRequest, signal)
    await duplex.write(ready)
    await duplex.close()
    iterator = duplex[Symbol.asyncIterator]()
    const received = await iterator.next()
    const firstFrameMs = performance.now() - started
    const append = await iterator.next()
    const end = await iterator.next()
    const transferMs = performance.now() - started
    assert.equal(received.done, false, 'session/follow ended before the snapshot')
    assert.equal(append.done, false, 'session/follow ended before the append')
    assert.equal(end.done, true, 'session/follow did not reach EOF after the append')
    assert.equal(connections, 1, 'history sample must use one pipe connection')
    assert.equal(followRequests, 1, 'history sample must use one session/follow request')
    assert.ok(requestBytes > 0 && responseBytes > 0, 'history sample observed no pipe traffic')

    return { snapshot: received.value, append: append.value, requestBytes, responseBytes, firstFrameMs, transferMs }
  } finally {
    try {
      duplex?.cancel()
    } finally {
      for (const socket of sockets) socket.destroy()
      await Promise.all([
        upstream.close(),
        relay.listening && new Promise((resolve, reject) => relay.close(error => error ? reject(error) : resolve())),
        iterator?.return(),
      ])
    }
  }
}
