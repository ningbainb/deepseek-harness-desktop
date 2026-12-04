import { addAbortListener } from 'node:events'
import { runBestEffort } from './best-effort-events.mjs'

export class ResponseBodyLimitError extends Error {
  constructor() {
    super('response exceeds size limit')
  }
}

export function discardResponseBody(response) {
  runBestEffort(() => response?.body?.cancel())
}

export async function fetchResponseUntilAbort(fetchResponse, signal) {
  if (!signal) return fetchResponse()
  signal.throwIfAborted()
  const pending = Promise.withResolvers()
  const subscription = addAbortListener(signal, () => pending.reject(signal.reason))
  const request = Promise.resolve().then(() => {
    signal.throwIfAborted()
    return fetchResponse()
  }).then(response => {
    if (signal.aborted) {
      discardResponseBody(response)
      signal.throwIfAborted()
    }
    return response
  })
  try {
    return await Promise.race([request, pending.promise])
  } finally {
    subscription[Symbol.dispose]()
  }
}

export async function* boundedResponseChunks(response, { maxBytes, signal }) {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) throw new TypeError('response size limit is invalid')
  if (signal?.aborted) {
    discardResponseBody(response)
    signal.throwIfAborted()
  }

  const encoding = response.headers?.get?.('content-encoding')?.trim().toLowerCase()
  const length = response.headers?.get?.('content-length')
  if ((!encoding || encoding === 'identity') && /^\d+$/u.test(length ?? '') && Number(length) > maxBytes) {
    discardResponseBody(response)
    throw new ResponseBodyLimitError()
  }
  const body = response.body
  if (!body) return
  const stream = typeof body.getReader === 'function' ? body : ReadableStream.from(body)
  const reader = stream.getReader()
  // Aborting can interrupt the pending read without racing work on a yielded chunk.
  let rejectRead
  let cancelled = false
  let completed = false
  const cancel = () => {
    if (completed || cancelled) return
    cancelled = true
    runBestEffort(() => reader.cancel())
  }
  const subscription = signal && addAbortListener(signal, () => {
    rejectRead?.(signal.reason)
    cancel()
  })
  try {
    let received = 0
    for (;;) {
      signal?.throwIfAborted()
      const { done, value } = await (signal ? new Promise((resolve, reject) => {
        rejectRead = reject
        reader.read().then(resolve, reject)
      }) : reader.read())
      rejectRead = undefined
      signal?.throwIfAborted()
      if (done) {
        completed = true
        return
      }
      const bytes = value instanceof Uint8Array ? value : Buffer.from(value)
      received += bytes.byteLength
      if (received > maxBytes) throw new ResponseBodyLimitError()
      yield bytes
    }
  } finally {
    subscription?.[Symbol.dispose]()
    cancel()
    reader.releaseLock()
  }
}

export async function readBoundedResponseBytes(response, options) {
  let buffer = Buffer.alloc(0)
  let received = 0
  for await (const value of boundedResponseChunks(response, options)) {
    const end = received + value.byteLength
    if (end > buffer.length) {
      const grown = Buffer.allocUnsafe(Math.min(options.maxBytes, Math.max(end, buffer.length * 2, 4096)))
      buffer.copy(grown, 0, 0, received)
      buffer = grown
    }
    buffer.set(value, received)
    received = end
  }
  return buffer.subarray(0, received)
}
