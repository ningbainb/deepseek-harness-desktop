import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { createConnection, createServer } from 'node:net'
import { dirname, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const [baseline, candidate, output] = process.argv.slice(2)
assert.ok(baseline && candidate && output, 'expected baseline module, candidate module, and receipt file')

const hash = data => createHash('sha256').update(data).digest('hex')
const source = async path => ({
  pipe: hash(await readFile(path)),
  framing: hash(await readFile(resolve(dirname(path), 'runtime-pipe-framing.mjs'))),
})
const codes = await Promise.all([baseline, candidate].map(source))
const [base, next] = await Promise.all([baseline, candidate].map(path => import(pathToFileURL(resolve(path)).href)))
const cases = [
  { name: 'small-stream', records: 16, repetitions: 20, line: 'tool ok 007; retained tab\t' },
  { name: 'ascii-terminal', records: 18, repetitions: 9000, line: '2026-12-07T04:00:00Z INFO [42] durable shell row\n' },
  { name: 'mixed-reopened-history', records: 38, repetitions: 9650, line: '历史 1723 | stdout ≈ 40 | \u{1f642} | value="\\\t\u001b" | footer\n' },
].map(({ name, records, repetitions, line }) => {
  const body = line.repeat(repetitions)
  const snapshot = {
    type: 'snapshot', hasMore: false, cursor: records, records: Array.from({ length: records }, (_, index) => ({
      type: 'event', event: { seq: index, type: 'message', data: { role: index % 2 ? 'tool' : 'user',
        text: String(index) + '\n' + body + '\nend ' + index,
      } },
    })),
  }
  const json = JSON.stringify(snapshot)
  return { name, snapshot, records, logicalBytes: Buffer.byteLength(json), digest: hash(json) }
})

async function sample(writer, reader, item) {
  const identity = writer.createRuntimePipeIdentity()
  const relayIdentity = writer.createRuntimePipeIdentity()
  const suffix = { type: 'append', records: [{ seq: item.records + 1, ok: true }] }
  let requestBytes = 0
  let responseBytes = 0
  const upstream = await writer.createRuntimePipeServer({
    identity, runtimeVersion: 'test', profile: 'matched-history',
    fetch: async () => new Response(), openStream: async function * () { assert.fail('unexpected stream') },
    openDuplex: async function * (endpoint, payload, input) {
      assert.equal(endpoint, 'session/follow')
      assert.deepEqual(payload, { sessionId: item.name })
      for await (const value of input) assert.deepEqual(value, { type: 'ready' })
      yield item.snapshot
      yield suffix
    },
  })
  const connections = new Set()
  const relay = createServer({ allowHalfOpen: true }, downstream => {
    const upstreamSocket = createConnection({ path: identity.address, allowHalfOpen: true })
    for (const socket of [downstream, upstreamSocket]) {
      connections.add(socket)
      socket.on('error', () => {
        downstream.destroy()
        upstreamSocket.destroy()
      })
      socket.once('close', () => connections.delete(socket))
    }
    downstream.on('data', buffer => { requestBytes += buffer.length })
    upstreamSocket.on('data', buffer => { responseBytes += buffer.length })
    downstream.pipe(upstreamSocket).pipe(downstream)
  })
  try {
    await new Promise((resolve, reject) => {
      relay.once('error', reject)
      relay.listen(relayIdentity.address, resolve)
    })
    const client = new reader.RuntimePipeClient({ ...identity, address: relayIdentity.address })
    const signal = AbortSignal.timeout(15_000)
    const startCpu = process.cpuUsage()
    const started = performance.now()
    const duplex = client.openDuplex('session/follow', { sessionId: item.name }, signal)
    await duplex.write({ type: 'ready' })
    await duplex.close()
    const iterator = duplex[Symbol.asyncIterator]()
    const result = await iterator.next()
    const firstFrameMs = performance.now() - started
    const append = await iterator.next()
    const end = await iterator.next()
    const wallMs = performance.now() - started
    const cpu = process.cpuUsage(startCpu)
    assert.equal(result.done, false)
    assert.equal(hash(JSON.stringify(result.value)), item.digest)
    assert.deepEqual(append.value, suffix)
    assert.equal(end.done, true)
    assert.ok(requestBytes > 0 && responseBytes > 0)
    return { requestBytes, responseBytes, wallMs, firstFrameMs, cpuMs: (cpu.user + cpu.system) / 1000, digest: item.digest }
  } finally {
    for (const socket of connections) socket.destroy()
    const closure = new Promise(resolve => relay.close(() => resolve()))
    await Promise.all([upstream.close(), closure])
  }
}

const median = values => values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)]
const metrics = ['requestBytes', 'responseBytes', 'firstFrameMs', 'wallMs', 'cpuMs']
const medians = samples => Object.fromEntries(metrics.map(key => [key, median(samples.map(row => row[key]))]))
const comparisons = []
for (const item of cases) {
  await sample(base, base, item)
  await sample(next, next, item)
  const A = []
  const B = []
  for (let index = 0; index < 7; index++) {
    if (index % 2 === 0) {
      A.push(await sample(base, base, item))
      B.push(await sample(next, next, item))
    } else {
      B.push(await sample(next, next, item))
      A.push(await sample(base, base, item))
    }
  }
  const oldWriter = await sample(base, next, item)
  const oldReader = await sample(next, base, item)
  assert.equal(oldWriter.responseBytes, A[0].responseBytes, 'older writer must receive the compatible response')
  assert.equal(oldReader.responseBytes, A[0].responseBytes, 'older reader must receive the compatible response')
  const comparison = { name: item.name, logicalBytes: item.logicalBytes, digest: item.digest,
    mediansA: medians(A), mediansB: medians(B), mixed: { oldWriter, oldReader }, A, B,
  }
  comparisons.push(comparison)
  console.log(JSON.stringify({ name: item.name, logicalBytes: item.logicalBytes, A: comparison.mediansA, B: comparison.mediansB }))
}
await writeFile(output, JSON.stringify({ runtime: process.version, platform: process.platform, codes, comparisons }, null, 2) + '\n')
