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

export async function readBoundedResponseBytes(response, { maxBytes, signal }) {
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
  if (!response.body) return Buffer.alloc(0)

  const reader = response.body.getReader()
  // A single cancellation race covers the entire stream, including a stalled read.
  const cancelled = signal && Promise.withResolvers()
  const subscription = signal && addAbortListener(signal, () => cancelled.reject(signal.reason))
  let completed = false

  const consume = async () => {
    let buffer = Buffer.alloc(0)
    let received = 0
    signal?.throwIfAborted()
    for (;;) {
      const { done, value } = await reader.read()
      signal?.throwIfAborted()
      if (done) {
        completed = true
        return buffer.subarray(0, received)
      }
      const end = received + value.byteLength
      if (end > maxBytes) throw new ResponseBodyLimitError()
      if (end > buffer.length) {
        const grown = Buffer.allocUnsafe(Math.min(maxBytes, Math.max(end, buffer.length * 2, 4096)))
        buffer.copy(grown, 0, 0, received)
        buffer = grown
      }
      buffer.set(value, received)
      received = end
    }
  }

  try {
    return await (cancelled ? Promise.race([consume(), cancelled.promise]) : consume())
  } finally {
    subscription?.[Symbol.dispose]()
    if (!completed) runBestEffort(() => reader.cancel())
    reader.releaseLock()
  }
}
