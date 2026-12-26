const uncertainStatus = new Set([408, 499, 502, 504, 520, 522, 524, 598, 599])

/** Successful HTTP responses can carry a gateway failure in an SSE event.
 * Prefer an explicit HTTP status. Ignore arbitrary digits in delays and IDs. */
function gatewayStatus(message: string): number | undefined {
  const match = /(?:^\s*|\b(?:http(?:\/[\d.]+)?|status(?:[_ -]?code)?|code|error|returned)["']?[\s:=(]+["']?|\(\s*)([45]\d\d)\b/iu.exec(message)
  return match ? Number(match[1]) : undefined
}

/** Some relays emit output accounting even when they lose the text stream. */
export function reportedOutput(usage: { outputTokens?: number; reasoningTokens?: number }): boolean {
  return (usage.outputTokens ?? 0) > 0 || (usage.reasoningTokens ?? 0) > 0
}

/** A failed request can still have reached the upstream model. Keep the
 * retry decision and the interrupted message warning on the same evidence. */
export function deliveryUncertain(failure: {
  code: string; status?: number; message?: string; requestId?: string; traceId?: string
}): boolean {
  // A gateway can lose the upstream response after forwarding the full POST.
  // The adapter classifies gateway read timeouts as SERVER, not TIMEOUT.
  const status = failure.status ?? gatewayStatus(failure.message ?? '')
  if (status !== undefined && uncertainStatus.has(status)) return true
  if (failure.code === 'STREAM_CLOSED') return true
  if (failure.code !== 'TRANSPORT' && failure.code !== 'TIMEOUT') return false
  if (failure.status === 429 || failure.status === 503) return false
  if (failure.status !== undefined || failure.requestId !== undefined || failure.traceId !== undefined) return true
  // pi-ai 0.4 flattens the network cause into its message. Only recognize
  // DNS and connect-stage codes in that format. A reset or an idle socket
  // can follow a fully received POST, even before the first response byte.
  const cause = (failure.message ?? '').replace(/^(?:Connection error\.|Request timed out\.): /u, '')
  return !(/^getaddrinfo (?:EAI_AGAIN|ENOTFOUND)(?: \S+)?$/u.test(cause)
    || /^connect (?:ECONNREFUSED|ENETUNREACH|EHOSTUNREACH|ETIMEDOUT)(?: \S+)?(?: - Local \([^()\r\n]+\))?$/u.test(cause)
    || /^AggregateError \((?:ECONNREFUSED|ENETUNREACH|EHOSTUNREACH)\)$/u.test(cause)
    || /^Connect Timeout Error(?: \([^()\r\n]+\))? \(UND_ERR_CONNECT_TIMEOUT\)$/u.test(cause))
}
