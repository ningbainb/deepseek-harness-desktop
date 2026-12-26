/** Release the connection even if a gateway never finishes its error body. */
export function discardRelayBody(response: Response): void {
  void response.body?.cancel().catch(() => {})
}

/** Enforce the caller's deadline even when a proxy doesn't forward abort
 * before headers. A late response belongs to the abandoned request. */
export async function fetchRelayResponse(
  fetchImpl: typeof fetch,
  url: string,
  init: RequestInit & { signal: AbortSignal },
): Promise<Response> {
  const { signal } = init
  signal.throwIfAborted()
  const pending = fetchImpl(url, init)
  return new Promise<Response>((resolve, reject) => {
    const cancel = () => reject(signal.reason)
    if (signal.aborted) cancel()
    else signal.addEventListener('abort', cancel, { once: true })
    pending.then(response => {
      signal.removeEventListener('abort', cancel)
      if (signal.aborted) discardRelayBody(response)
      else resolve(response)
    }, error => {
      signal.removeEventListener('abort', cancel)
      reject(error)
    })
  })
}

export class RelayBodyLimitError extends Error {}

/** Count decompressed bytes, including responses with no Content-Length. */
export async function readRelayJson(response: Response, limit: number, signal: AbortSignal): Promise<unknown> {
  if (signal.aborted) {
    discardRelayBody(response)
    signal.throwIfAborted()
  }
  if (Number(response.headers.get('content-length')) > limit) {
    discardRelayBody(response)
    throw new RelayBodyLimitError()
  }
  if (!response.body) throw new SyntaxError('Missing relay response')
  const reader = response.body.getReader()
  // Proxy and privacy adapters may expose a new stream that is not tied to
  // fetch's signal. Release a pending read even if no more bytes arrive.
  const cancel = () => { void reader.cancel().catch(() => {}) }
  signal.addEventListener('abort', cancel, { once: true })
  const decoder = new TextDecoder()
  let size = 0
  let text = ''
  try {
    while (true) {
      const part = await reader.read()
      signal.throwIfAborted()
      if (part.done) break
      size += part.value.byteLength
      if (size > limit) {
        cancel()
        throw new RelayBodyLimitError()
      }
      text += decoder.decode(part.value, { stream: true })
    }
  } finally {
    signal.removeEventListener('abort', cancel)
    reader.releaseLock()
  }
  return JSON.parse(text + decoder.decode()) as unknown
}
