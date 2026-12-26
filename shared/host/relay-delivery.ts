const uncertainStatus = new Set([408, 499, 502, 504, 520, 522, 524, 598, 599])

/** Successful HTTP responses can carry a gateway failure in an SSE event.
 * Prefer an explicit HTTP status. Ignore arbitrary digits in delays and IDs. */
function gatewayStatus(message: string): number | undefined {
  const match = /^\s*\[?([45]\d\d)\b/u.exec(message)
    ?? /(?:\b(?:http(?:\/[\d.]+)?|status|code|error|returned|cloudflare)(?:[_ -]?code)?["']?[\s:：=(]+|(?:错误码|状态码)[\s:：=(]*)["']?([45]\d\d)\b/iu.exec(message)
    ?? /(?:<(?:title|h1)>|\()\s*([45]\d\d)\b/iu.exec(message)
    ?? /\b([45]\d\d)\]?\s+\(?(?:bad gateway|gateway (?:timeout|error)|a timeout occurred|connection timed out)\b/iu.exec(message)
  if (!match || /^\s*(?:ms|milliseconds?|seconds?|bytes?|tokens?)\b/iu.test(message.slice(match.index + match[0].length))) return
  return Number(match[1])
}

function upstreamInterrupted(message: string): boolean {
  return /(?<!\bno )\b(?:upstream(?: (?:read|idle|stream))?|gateway|request|response body) (?:timed? out|timeout)\b(?! (?:configured|set|disabled)\b)/iu.test(message)
    || /(?:上游(?:响应|请求|读取)?|读取上游响应时?|网关)超时|上游连接已?断开/u.test(message)
    || /\bupstream (?:reset before response headers|stream (?:interrupted|ended unexpectedly))\b/iu.test(message)
    || /\bupstream[ _-](?:sse[ _-]stream[ _-]failed|disconnected|connection closed|prematurely closed connection)\b/iu.test(message)
    || /\b(?:unexpected EOF from upstream|upstream request exceeded \d+\s*(?:ms|milliseconds?|seconds?))\b/iu.test(message)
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
  const message = failure.message ?? ''
  const status = failure.status ?? gatewayStatus(message)
  if (status !== undefined && uncertainStatus.has(status)) return true
  if (failure.code === 'STREAM_CLOSED') return true
  if (status === 429 || status === 503) return false
  // A relay may wrap an upstream read failure in a generic 500. A plain
  // server error or retry delay alone is not evidence of an interrupted POST.
  if (failure.code === 'SERVER') return upstreamInterrupted(message)
  if (failure.code !== 'TRANSPORT' && failure.code !== 'TIMEOUT') return false
  if (failure.status !== undefined || failure.requestId !== undefined || failure.traceId !== undefined) return true
  // pi-ai 0.4 flattens the network cause into its message. Only recognize
  // DNS and connect-stage codes in that format. A reset or an idle socket
  // can follow a fully received POST, even before the first response byte.
  const cause = message.replace(/^(?:Connection error\.|Request timed out\.): /u, '')
  return !(/^getaddrinfo (?:EAI_AGAIN|ENOTFOUND)(?: \S+)?$/u.test(cause)
    || /^connect (?:ECONNREFUSED|ENETUNREACH|EHOSTUNREACH|ETIMEDOUT)(?: \S+)?(?: - Local \([^()\r\n]+\))?$/u.test(cause)
    || /^AggregateError \((?:ECONNREFUSED|ENETUNREACH|EHOSTUNREACH)\)$/u.test(cause)
    || /^Connect Timeout Error(?: \([^()\r\n]+\))? \(UND_ERR_CONNECT_TIMEOUT\)$/u.test(cause))
}
