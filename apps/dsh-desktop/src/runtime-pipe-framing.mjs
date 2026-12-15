import { createHash, randomBytes } from 'node:crypto'

export const MAX_FRAME_BYTES = 512 * 1024
export const MAX_MESSAGE_BYTES = 32 * 1024 * 1024
export const CHUNK_BYTES = 192 * 1024
const FRAGMENT_TYPES = new Set(['message-start', 'message-chunk', 'message-end'])
const MESSAGE_TYPES = new Set(['stream-open', 'stream-item', 'duplex-open', 'duplex-input', 'duplex-output'])
const writeQueues = new WeakMap()
const binaryFragmentSockets = new WeakSet()

export class RuntimePipeTransportError extends Error {
  constructor(code, bytes, limit) {
    super(`runtime pipe ${code}`)
    this.name = 'RuntimePipeTransportError'
    this.code = code
    if (bytes !== undefined) this.bytes = bytes
    if (limit !== undefined) this.limit = limit
  }
}

function invalidFragment() {
  return new RuntimePipeTransportError('transport/invalid-fragment')
}

export function createFrameReader(socket) {
  const frames = []
  const waiters = []
  let partial
  let partialBytes = 0
  let failure
  let ended = false
  let fragmentsAllowed = false
  let responseBytesAllowed = false
  let bodyChunk
  let bodyOffset = 0
  let message
  let queuedBytes = 0
  const dequeue = () => {
    const entry = frames.shift()
    queuedBytes -= entry.bytes
    if (queuedBytes < MAX_MESSAGE_BYTES) socket.resume()
    return entry.frame
  }
  const enqueue = (frame, bytes) => {
    queuedBytes += bytes
    if (queuedBytes > 2 * MAX_MESSAGE_BYTES) {
      throw new RuntimePipeTransportError('transport/queue-too-large', queuedBytes, 2 * MAX_MESSAGE_BYTES)
    }
    frames.push({ frame, bytes })
    if (queuedBytes >= MAX_MESSAGE_BYTES) socket.pause()
  }
  const clearMessage = () => {
    message = undefined
    bodyChunk = undefined
  }
  const settle = () => {
    while (waiters.length > 0 && (frames.length > 0 || failure || ended)) {
      const waiter = waiters.shift()
      if (failure) waiter.reject(failure)
      else if (frames.length > 0) waiter.resolve(dequeue())
      else waiter.resolve(undefined)
    }
  }
  const fail = error => {
    failure = error
    clearMessage()
    partial = undefined
    partialBytes = 0
    frames.length = 0
    queuedBytes = 0
    socket.destroy(error)
    settle()
  }
  const accept = (frame, frameBytes) => {
    if (frame === null || typeof frame !== 'object' || Array.isArray(frame)) throw invalidFragment()
    if (frame.type === 'response-bytes') {
      if (!responseBytesAllowed || message || !Number.isSafeInteger(frame.bytes)
        || frame.bytes < 1 || frame.bytes > CHUNK_BYTES) throw invalidFragment()
      bodyChunk = Buffer.allocUnsafe(frame.bytes)
      bodyOffset = 0
      return
    }
    if (!FRAGMENT_TYPES.has(frame.type)) {
      if (message !== undefined) throw invalidFragment()
      enqueue(frame, frameBytes)
      return
    }
    if (!fragmentsAllowed) throw invalidFragment()
    if (frame.type === 'message-start') {
      if (message !== undefined
        || typeof frame.id !== 'string' || !/^[a-f0-9]{32}$/u.test(frame.id)
        || !Number.isSafeInteger(frame.bytes) || frame.bytes < MAX_FRAME_BYTES
        || frame.bytes > MAX_MESSAGE_BYTES
        || frame.count !== Math.ceil(frame.bytes / CHUNK_BYTES)
        || (frame.encoding !== undefined && (frame.encoding !== 'binary' || !binaryFragmentSockets.has(socket)))
        || typeof frame.sha256 !== 'string' || !/^[a-f0-9]{64}$/u.test(frame.sha256)) throw invalidFragment()
      message = { ...frame, chunks: [], received: 0, buffer: undefined }
      return
    }
    if (message === undefined || frame.id !== message.id) throw invalidFragment()
    if (frame.type === 'message-chunk') {
      if (message.encoding === 'binary' || frame.index !== message.chunks.length || frame.index >= message.count
        || typeof frame.body !== 'string' || frame.body.length > Math.ceil(CHUNK_BYTES / 3) * 4) throw invalidFragment()
      const chunk = Buffer.from(frame.body, 'base64')
      if (chunk.toString('base64') !== frame.body
        || chunk.length !== Math.min(CHUNK_BYTES, message.bytes - message.received)) throw invalidFragment()
      message.received += chunk.length
      message.chunks.push(chunk)
      return
    }
    if (message.received !== message.bytes
      || (message.encoding !== 'binary' && message.chunks.length !== message.count)) throw invalidFragment()
    const bytes = message.buffer ?? Buffer.concat(message.chunks, message.bytes)
    if (createHash('sha256').update(bytes).digest('hex') !== message.sha256) throw invalidFragment()
    let decoded
    try {
      decoded = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
    } catch {
      throw invalidFragment()
    }
    if (decoded === null || typeof decoded !== 'object' || !MESSAGE_TYPES.has(decoded.type)) throw invalidFragment()
    clearMessage()
    enqueue(decoded, bytes.length)
  }
  // Most lines arrive in one read. Only a split physical frame needs storage.
  // Grow it geometrically so splitting one line into many reads stays linear.
  const appendPartial = (chunk, start, end, length) => {
    if (partial === undefined || partial.length < length) {
      const capacity = Math.min(MAX_FRAME_BYTES, Math.max(length, (partial?.length ?? 128) * 2))
      const grown = Buffer.allocUnsafe(capacity)
      partial?.copy(grown, 0, 0, partialBytes)
      partial = grown
    }
    chunk.copy(partial, partialBytes, start, end)
    partialBytes = length
  }
  socket.on('data', chunk => {
    if (failure || ended) return
    try {
      for (let start = 0; start < chunk.length;) {
        if (bodyChunk) {
          const size = Math.min(bodyChunk.length - bodyOffset, chunk.length - start)
          chunk.copy(bodyChunk, bodyOffset, start, start + size)
          bodyOffset += size
          start += size
          if (bodyOffset === bodyChunk.length) {
            enqueue({ type: 'response-chunk', body: bodyChunk }, bodyOffset)
            bodyChunk = undefined
          }
          continue
        }
        if (message?.encoding === 'binary' && message.received < message.bytes) {
          // The negotiated length is bounded before allocation and verified by the final digest.
          const size = Math.min(message.bytes - message.received, chunk.length - start)
          message.buffer ??= Buffer.allocUnsafe(message.bytes)
          chunk.copy(message.buffer, message.received, start, start + size)
          message.received += size
          start += size
          continue
        }
        const newline = chunk.indexOf(10, start)
        const end = newline === -1 ? chunk.length : newline
        const length = partialBytes + end - start
        if (length + 1 > MAX_FRAME_BYTES) {
          throw new RuntimePipeTransportError('transport/frame-too-large', length + 1, MAX_FRAME_BYTES)
        }
        if (newline === -1) {
          appendPartial(chunk, start, end, length)
          break
        }
        if (length > 0) {
          let json
          if (partial === undefined) json = chunk.toString('utf8', start, end)
          else {
            appendPartial(chunk, start, end, length)
            json = partial.toString('utf8', 0, length)
            partial = undefined
            partialBytes = 0
          }
          let frame
          try { frame = JSON.parse(json) } catch {
            throw new RuntimePipeTransportError('transport/invalid-json')
          }
          accept(frame, length)
        }
        start = newline + 1
      }
    } catch (error) {
      fail(error)
      return
    }
    settle()
  })
  socket.once('error', error => {
    failure = error
    clearMessage()
    partial = undefined
    partialBytes = 0
    frames.length = 0
    queuedBytes = 0
    settle()
  })
  const end = () => {
    ended = true
    if (!failure && (message !== undefined || bodyChunk || partialBytes > 0)) {
      failure = new RuntimePipeTransportError('transport/message-truncated')
    }
    if (!failure && !socket.readableEnded) failure = new RuntimePipeTransportError('transport/closed')
    clearMessage()
    if (failure) {
      partial = undefined
      partialBytes = 0
      frames.length = 0
      queuedBytes = 0
    }
    settle()
  }
  socket.once('end', end)
  socket.once('close', end)
  const readFrame = () => {
    if (failure) return Promise.reject(failure)
    if (socket.destroyed && !socket.readableEnded) return Promise.reject(socket.errored ?? new RuntimePipeTransportError('transport/closed'))
    if (frames.length > 0) return Promise.resolve(dequeue())
    if (ended) return Promise.resolve(undefined)
    return new Promise((resolve, reject) => waiters.push({ resolve, reject }))
  }
  readFrame.enableFragments = ({ binary = false } = {}) => {
    fragmentsAllowed = true
    if (binary) binaryFragmentSockets.add(socket)
  }
  readFrame.enableResponseBytes = () => {
    if (!fragmentsAllowed) throw invalidFragment()
    responseBytesAllowed = true
  }
  return readFrame
}

function writePhysicalFrame(socket, frame, json = JSON.stringify(frame)) {
  return writePhysicalBytes(socket, Buffer.from(json + '\n'))
}

async function writePhysicalBytes(socket, bytes) {
  if (bytes.length > MAX_FRAME_BYTES) {
    throw new RuntimePipeTransportError('transport/frame-too-large', bytes.length, MAX_FRAME_BYTES)
  }
  if (socket.destroyed || socket.writableEnded) throw new RuntimePipeTransportError('transport/closed')
  if (socket.write(bytes)) return
  await new Promise((resolve, reject) => {
    const cleanup = () => {
      socket.removeListener('drain', drained)
      socket.removeListener('error', failed)
      socket.removeListener('close', closed)
    }
    const drained = () => { cleanup(); resolve() }
    const failed = error => { cleanup(); reject(error) }
    const closed = () => failed(new RuntimePipeTransportError('transport/closed'))
    socket.once('drain', drained)
    socket.once('error', failed)
    socket.once('close', closed)
  })
}

export function writeFrame(socket, frame) {
  const pending = (writeQueues.get(socket) ?? Promise.resolve()).catch(() => {}).then(async () => {
    if (frame.type === 'response-bytes' && Buffer.isBuffer(frame.body)) {
      if (!frame.body.length || frame.body.length > CHUNK_BYTES) throw invalidFragment()
      try {
        await writePhysicalFrame(socket, { type: frame.type, bytes: frame.body.length })
        await writePhysicalBytes(socket, frame.body)
      } catch (error) {
        socket.destroy()
        throw error
      }
      return
    }
    const json = JSON.stringify(frame)
    const length = Buffer.byteLength(json)
    if (length + 1 <= MAX_FRAME_BYTES) return writePhysicalFrame(socket, frame, json)
    if (!MESSAGE_TYPES.has(frame.type)) {
      throw new RuntimePipeTransportError('transport/frame-too-large', length + 1, MAX_FRAME_BYTES)
    }
    if (length > MAX_MESSAGE_BYTES) {
      throw new RuntimePipeTransportError('transport/message-too-large', length, MAX_MESSAGE_BYTES)
    }
    const bytes = Buffer.from(json)
    const id = randomBytes(16).toString('hex')
    const binary = binaryFragmentSockets.has(socket)
    try {
      await writePhysicalFrame(socket, {
        type: 'message-start', id, bytes: bytes.length,
        count: Math.ceil(bytes.length / CHUNK_BYTES),
        sha256: createHash('sha256').update(bytes).digest('hex'),
        ...(binary ? { encoding: 'binary' } : {}),
      })
      for (let offset = 0; offset < bytes.length; offset += CHUNK_BYTES) {
        const chunk = bytes.subarray(offset, offset + CHUNK_BYTES)
        if (binary) await writePhysicalBytes(socket, chunk)
        else await writePhysicalFrame(socket, {
          type: 'message-chunk', id, index: offset / CHUNK_BYTES, body: chunk.toString('base64'),
        })
      }
      await writePhysicalFrame(socket, { type: 'message-end', id })
    } catch (error) {
      socket.destroy()
      throw error
    }
  })
  writeQueues.set(socket, pending)
  return pending
}
