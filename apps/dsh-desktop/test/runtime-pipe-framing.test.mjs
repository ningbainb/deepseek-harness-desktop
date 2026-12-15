import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { PassThrough } from 'node:stream'
import { test } from 'node:test'
import {
  CHUNK_BYTES, createFrameReader, MAX_FRAME_BYTES, MAX_MESSAGE_BYTES, writeFrame,
} from '../src/runtime-pipe-framing.mjs'

function fragments(value) {
  const bytes = Buffer.from(JSON.stringify(value))
  const id = 'a'.repeat(32)
  const frames = [{ type: 'message-start', id, bytes: bytes.length,
    count: Math.ceil(bytes.length / CHUNK_BYTES), sha256: createHash('sha256').update(bytes).digest('hex') }]
  for (let offset = 0; offset < bytes.length; offset += CHUNK_BYTES) {
    frames.push({ type: 'message-chunk', id, index: offset / CHUNK_BYTES,
      body: bytes.subarray(offset, offset + CHUNK_BYTES).toString('base64') })
  }
  frames.push({ type: 'message-end', id })
  return frames
}

function fixture(context, authenticated = true) {
  const socket = new PassThrough()
  const reader = createFrameReader(socket)
  if (authenticated) reader.enableFragments()
  context.after(() => socket.destroy())
  return { socket, reader, send: frames => socket.write(frames.map(frame => JSON.stringify(frame)).join('\n') + '\n') }
}

test('fetch bytes preserve arbitrary line breaks, partial reads and following JSON frames', async t => {
  const { socket, reader, send } = fixture(t)
  reader.enableResponseBytes()
  send([{ type: 'response-bytes', bytes: 5 }])
  socket.write(Buffer.from([0, 10]))
  socket.write(Buffer.concat([Buffer.from([255, 10, 123]), Buffer.from('{"type":"response-end"}\n')]))
  assert.deepEqual(await reader(), { type: 'response-chunk', body: Buffer.from([0, 10, 255, 10, 123]) })
  assert.deepEqual(await reader(), { type: 'response-end' })
})

test('reject unnegotiated, excessive or truncated raw response bodies', async t => {
  for (const bytes of [0, -1, 1.5, CHUNK_BYTES + 1, 5]) {
    const { reader, send } = fixture(t)
    if (bytes !== 5) reader.enableResponseBytes()
    send([{ type: 'response-bytes', bytes }])
    await assert.rejects(reader(), { code: 'transport/invalid-fragment' })
  }
  const { socket, reader, send } = fixture(t)
  reader.enableResponseBytes()
  send([{ type: 'response-bytes', bytes: 5 }])
  socket.end(Buffer.from([13, 10]))
  await assert.rejects(reader(), { code: 'transport/message-truncated' })
})

const snapshot = { type: 'duplex-output', value: { type: 'snapshot', content: '历史'.repeat(200_000) } }

test('a physical frame writes the same serialization it measured', async context => {
  const { socket, reader } = fixture(context)
  let serializations = 0
  await writeFrame(socket, { type: 'stream-item', value: { toJSON: () => ++serializations } })
  assert.deepEqual(await reader(), { type: 'stream-item', value: 1 })
  assert.equal(serializations, 1)
})

test('physical lines preserve split UTF-8, adjacent frames, and the exact byte limit', async context => {
  const { socket, reader } = fixture(context)
  const value = { type: 'item', value: '次'.repeat(37) }
  const data = Buffer.from('\n' + JSON.stringify(value) + '\n\n{"type":"second"}\n')
  for (let offset = 0; offset < data.length; offset += 2) socket.write(data.subarray(offset, offset + 2))
  const frame = { type: 'item', value: '' }
  frame.value = 'x'.repeat(MAX_FRAME_BYTES - Buffer.byteLength(JSON.stringify(frame)) - 1)
  const exact = Buffer.from(JSON.stringify(frame) + '\n')
  for (let offset = 0; offset < exact.length; offset += 8191) socket.write(exact.subarray(offset, offset + 8191))
  assert.deepEqual(await reader(), value)
  assert.deepEqual(await reader(), { type: 'second' })
  assert.deepEqual(await reader(), frame)
})

test('fragmented frames preserve unicode and each physical frame remains bounded', async context => {
  const { socket, reader } = fixture(context)
  const physicalLines = []
  socket.on('data', bytes => physicalLines.push(...bytes.toString().trimEnd().split('\n')))
  await writeFrame(socket, snapshot)
  assert.deepEqual(await reader(), snapshot)
  assert.ok(physicalLines.length > 3)
  for (const line of physicalLines) assert.ok(Buffer.byteLength(line) + 1 <= MAX_FRAME_BYTES)
})

test('concurrent large writes cannot interleave message fragments', async context => {
  const { socket, reader } = fixture(context)
  const values = [snapshot, { type: 'duplex-output', value: 2 }, snapshot]
  await Promise.all(values.map(value => writeFrame(socket, value)))
  for (const value of values) assert.deepEqual(await reader(), value)
})

function binaryMessage(value) {
  const bytes = Buffer.from(JSON.stringify(value))
  const id = 'b'.repeat(32)
  const start = { type: 'message-start', id, bytes: bytes.length, count: Math.ceil(bytes.length / CHUNK_BYTES),
    sha256: createHash('sha256').update(bytes).digest('hex'), encoding: 'binary' }
  const encode = frame => Buffer.from(JSON.stringify(frame) + '\n')
  return { bytes, start, encode, end: encode({ type: 'message-end', id }) }
}

test('negotiated writer sends bounded raw fragments and preserves adjacent frames', async context => {
  const { socket, reader } = fixture(context)
  reader.enableFragments({ binary: true })
  const physical = []
  socket.on('data', bytes => physical.push(bytes))
  const small = { type: 'duplex-output', value: { type: 'append', seq: 8 } }
  await Promise.all([writeFrame(socket, snapshot), writeFrame(socket, small)])
  assert.deepEqual(await reader(), snapshot)
  assert.deepEqual(await reader(), small)
  assert.ok(physical.every(bytes => bytes.length <= MAX_FRAME_BYTES))
  const first = JSON.parse(physical[0].toString())
  const expected = binaryMessage(snapshot).bytes
  assert.equal(first.encoding, 'binary')
  assert.equal(first.bytes, expected.length)
  const actual = Buffer.concat(physical.slice(1, 1 + first.count))
  assert.ok(actual.equals(expected), 'raw writes must contain exactly the original UTF-8 data')
  assert.equal(JSON.parse(physical[1 + first.count].toString()).id, first.id)
})

test('binary reader joins split header and UTF-8 body without losing the following frame', async context => {
  const { socket, reader } = fixture(context)
  reader.enableFragments({ binary: true })
  const tail = { type: 'duplex-end' }
  const { bytes, start, encode, end } = binaryMessage(snapshot)
  const physical = Buffer.concat([encode(start), bytes, end, encode(tail)])
  for (let offset = 0; offset < physical.length; offset += 8191) socket.write(physical.subarray(offset, offset + 8191))
  assert.deepEqual(await reader(), snapshot)
  assert.deepEqual(await reader(), tail)
})

test('binary fragment mode requires an explicit authenticated negotiation', async context => {
  const { socket, reader } = fixture(context)
  const { start, encode } = binaryMessage(snapshot)
  socket.end(encode(start))
  await assert.rejects(reader(), /transport\/invalid-fragment/u)
})

test('binary fragment loss and byte corruption do not yield a snapshot', async context => {
  const damaged = fixture(context)
  damaged.reader.enableFragments({ binary: true })
  const { bytes, start, encode, end } = binaryMessage(snapshot)
  const altered = Buffer.from(bytes)
  altered[altered.length - 4] ^= 1
  damaged.socket.end(Buffer.concat([encode(start), altered, end]))
  await assert.rejects(damaged.reader(), /transport\/invalid-fragment/u)

  const truncated = fixture(context)
  truncated.reader.enableFragments({ binary: true })
  truncated.socket.end(Buffer.concat([encode(start), bytes.subarray(0, bytes.length - 1)]))
  await assert.rejects(truncated.reader(), /transport\/message-truncated/u)
})

const malformed = {
  unauthenticated: frames => frames,
  'out-of-order': frames => { frames[1].index = 1; return frames },
  duplicate: frames => { frames.splice(2, 0, frames[1]); return frames },
  'missing-chunk': frames => { frames.splice(1, 1); return frames },
  'incorrect-size': frames => { frames[0].bytes -= 1; return frames },
  'invalid-base64': frames => { frames[1].body += '!'; return frames },
  'wrong-id': frames => { frames[1].id = 'b'.repeat(32); return frames },
  'hash-mismatch': frames => { frames[0].sha256 = '0'.repeat(64); return frames },
  'excessive-allocation': frames => { frames[0].bytes = MAX_MESSAGE_BYTES + 1; return frames },
  nested: frames => { frames.splice(1, 0, frames[0]); return frames },
  'interleaved-control': frames => { frames.splice(1, 0, { type: 'duplex-end' }); return frames },
  'unsupported-message': () => fragments({ type: 'hello', value: snapshot }),
}
for (const [name, corrupt] of Object.entries(malformed)) {
  test(`fragment reader rejects ${name}`, async context => {
    const { reader, send } = fixture(context, name !== 'unauthenticated')
    send(corrupt(fragments(snapshot)))
    await assert.rejects(reader(), /transport\/invalid-fragment/u)
  })
}

test('fragment reader rejects partial message disconnect without yielding history', async context => {
  const { socket, reader, send } = fixture(context)
  send(fragments(snapshot).slice(0, 2))
  socket.end()
  await assert.rejects(reader(), /transport\/message-truncated/u)
})

test('fragment reader rejects truncated physical JSON', async context => {
  const { socket, reader } = fixture(context)
  socket.end('{"type":')
  await assert.rejects(reader(), /transport\/message-truncated/u)
})

test('fragment reader preserves the physical size guard including trailing partial input', async context => {
  const { socket, reader } = fixture(context)
  socket.write(Buffer.concat([Buffer.from('{"type":"item"}\n'), Buffer.alloc(MAX_FRAME_BYTES, 120)]))
  await assert.rejects(reader(), /transport\/frame-too-large/u)
})

test('fragment writer rejects oversized unfragmentable control frames', async context => {
  const { socket } = fixture(context)
  await assert.rejects(writeFrame(socket, { type: 'hello', value: snapshot }), /transport\/frame-too-large/u)
})

test('fragment cancellation rejects pending writes and clears partial history', async context => {
  const { socket, reader, send } = fixture(context)
  send(fragments(snapshot).slice(0, 2))
  socket.destroy(new Error('synthetic cancellation'))
  await assert.rejects(reader(), /synthetic cancellation|transport\/closed/u)
  await assert.rejects(writeFrame(socket, snapshot), /transport\/closed/u)
})

test('cancellation discards complete queued snapshots rather than yielding late history', async context => {
  const { socket, reader, send } = fixture(context)
  send(fragments(snapshot))
  socket.destroy(new Error('cancelled history'))
  await assert.rejects(reader(), /cancelled history|transport\/closed/u)
})

test('reader resumes after its 32 MiB queued high water mark without losing complete frames', async context => {
  const { socket, reader, send } = fixture(context)
  const value = { type: 'duplex-output', value: 'q'.repeat(400 * 1024) }
  const count = 85
  send(Array.from({ length: count }, () => value))
  assert.equal(socket.isPaused(), true)
  for (let index = 0; index < count; index += 1) assert.deepEqual(await reader(), value)
  assert.equal(socket.isPaused(), false)
  socket.end()
  assert.equal(await reader(), undefined)
})

test('FIN during a paused queue with a partial next message fails without yielding partial history', async context => {
  const { socket, reader, send } = fixture(context)
  const completed = { type: 'duplex-output', value: 'q'.repeat(400 * 1024) }
  send([...Array.from({ length: 85 }, () => completed), ...fragments(snapshot).slice(0, 2)])
  assert.equal(socket.isPaused(), true)
  socket.end()
  await assert.rejects(async () => {
    for (;;) {
      const frame = await reader()
      assert.deepEqual(frame, completed, 'no part of the truncated snapshot may be yielded')
    }
  }, /transport\/message-truncated/u)
})
