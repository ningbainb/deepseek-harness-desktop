const uncertainStatus = new Set([408, 499, 502, 504, 520, 522, 524, 598, 599])

export interface RelayFailure {
  code?: string
  status?: number
  message?: string
  requestId?: string
  traceId?: string
}

export type RelayRejection = 'account-quota' | 'key-quota' | 'permission' | 'auth'

const outcomes = ['account-quota', 'key-quota', 'permission', 'auth', 'running', 'completed', 'tools', 'length',
  'cancelled', 'timeout', 'interrupted', 'transport', 'rate-limit', 'server', 'invalid', 'other'] as const
export type RelayOutcome = typeof outcomes[number]
export const RELAY_TRACE_LIMIT = 32

export function isUpstreamId(value: unknown): value is string {
  return typeof value === 'string' && /^(?:20\d{12}[a-z0-9]{6,36}|req[_-][a-f0-9]{16,48})$/iu.test(value)
}

/** Memory-only, value-free diagnostic fields. Never include the headers,
 * prompt, generated text, account, session, model name or raw SDK error. */
export interface RelayTrace {
  id: string
  firstId?: string
  attempt: number
  attached: boolean
  purpose: 'chat' | 'compaction' | 'other'
  startedAt: number
  firstOutputMs?: number
  durationMs?: number
  status?: number
  upstreamId?: string
  result: RelayOutcome
}

export interface RelayHistory {
  read(): readonly RelayTrace[]
  clear(): void
}

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/iu
const milliseconds = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0

/** Rebuild the allowlisted view at the local bridge and before copying.
 * A newer plugin may supply fields that do not belong in a support report. */
export function relayTraceView(input: unknown): RelayTrace[] {
  if (!Array.isArray(input)) return []
  const rows: RelayTrace[] = []
  for (const item of input.slice(0, RELAY_TRACE_LIMIT)) {
    if (!item || typeof item !== 'object') continue
    const { id, attempt, attached, startedAt, purpose, result, firstId, status, upstreamId, durationMs, firstOutputMs } = item
    if (typeof id !== 'string' || !uuid.test(id) || !Number.isSafeInteger(attempt) || attempt < 1
      || !milliseconds(startedAt) || startedAt > 8.64e15 || typeof attached !== 'boolean'
      || !['chat', 'compaction', 'other'].includes(purpose) || !outcomes.includes(result)) continue
    const row: RelayTrace = { id, attempt, attached, startedAt, purpose, result }
    if (typeof firstId === 'string' && uuid.test(firstId)) row.firstId = firstId
    if (isUpstreamId(upstreamId)) row.upstreamId = upstreamId
    if (Number.isInteger(status) && status >= 400 && status <= 599) row.status = status
    if (milliseconds(durationMs)) row.durationMs = durationMs
    if (milliseconds(firstOutputMs)) row.firstOutputMs = firstOutputMs
    rows.push(row)
  }
  return rows
}

/** The adapter maps both invalid credentials and a valid, unfunded account
 * to AUTH. Some gateways also wrap the same rejection in 429, 5xx or SSE. */
export function relayRejection(failure: RelayFailure): RelayRejection | undefined {
  const { code, status } = failure
  if (status === 401) return 'auth'
  const detail = typeof failure.message === 'string' ? failure.message.slice(0, 4096) : ''
  const message = (typeof code === 'string' ? code.slice(0, 80) : '') + ' ' + detail
  if (/\binsufficient[ _-](?:token|(?:api[ _-]?)?key)[ _-]quota\b|(?:令牌|密钥)额度(?:不足|已用尽)/iu.test(message)) return 'key-quota'
  if (status === 402 || code === 'QUOTA'
    || /\binsufficient[ _-](?:user[ _-]|account[ _-])?(?:quota|balance|credits?)\b|(?:额度|余额)(?:不足|已用尽)/iu.test(message)) return 'account-quota'
  if (status === 403 && (/\b(?:access[ _-]denied|forbidden|insufficient[ _-]permissions?)\b|无权访问|没有权限/iu.test(message))) return 'permission'
  if (code === 'AUTH') return 'auth'
}

function isQuantity(message: string, match: RegExpExecArray): boolean {
  return /^\s*(?:(?:ms|milliseconds?|seconds?|bytes?|tokens?)\b|毫秒|秒|字节|个?令牌)/iu.test(message.slice(match.index + match[0].length))
}

/** Successful HTTP responses can carry a gateway failure in an SSE event.
 * Prefer an explicit HTTP status. Ignore arbitrary digits in delays and IDs. */
function gatewayStatus(message: string): number | undefined {
  const match = /^\s*\[?([45]\d\d)\b/u.exec(message)
    ?? /(?:\b(?:http(?:\/[\d.]+)?|status|code|error|returned|cloudflare)(?:[_ -]?code)?["']?[\s:：=(]+|(?:错误码|状态码)[\s:：=(]*)["']?([45]\d\d)\b/iu.exec(message)
    ?? /(?:<(?:title|h1)>|\()\s*([45]\d\d)\b/iu.exec(message)
    ?? /\b([45]\d\d)\]?\s+\(?(?:bad gateway|gateway (?:timeout|error)|a timeout occurred|connection timed out)\b/iu.exec(message)
  if (!match || isQuantity(message, match)) return
  return Number(match[1])
}

// An outer 500 may wrap an upstream HTTP status, including a JSON string
// quoted inside the adapter error. A bare number or application code is ambiguous.
function wrappedGatewayFailure(message: string): boolean {
  const status = /(?:\b(?:http(?:\/[\d.]+)?|status)(?:[_ -]?code)?(?:\\?["'])?[\s:：=(]+|(?:错误码|状态码)[\s:：=(]*)(?:\\?["'])?([45]\d\d)\b/giu
  for (const match of message.matchAll(status)) {
    if (uncertainStatus.has(Number(match[1])) && !isQuantity(message, match)) return true
  }
  return false
}

function upstreamInterrupted(message: string): boolean {
  return /(?<!\bno )\b(?:upstream(?: (?:read|idle|stream))?|gateway|request|response body) (?:timed? out|timeout)\b(?! (?:configured|set|disabled)\b)/iu.test(message)
    || /(?:上游(?:响应|请求|读取)?|读取上游响应时?|网关)超时|上游连接已?断开/u.test(message)
    || /\bupstream (?:reset before response headers|stream (?:interrupted|ended unexpectedly))\b/iu.test(message)
    || /\bupstream[ _-](?:sse[ _-]stream[ _-]failed|disconnected|connection closed|prematurely closed connection)\b/iu.test(message)
    || /\b(?:unexpected EOF from upstream|upstream request exceeded \d+\s*(?:ms|milliseconds?|seconds?))\b/iu.test(message)
    || /\b(?:read (?:upstream )?response body failed|failed to read (?:upstream )?response body):\s*(?:unexpected EOF|i\/o timeout|context deadline exceeded)\b/iu.test(message)
    || /\b(?:Client\.Timeout exceeded while awaiting headers|timeout awaiting response headers)\b/iu.test(message)
}

/** Some relays emit output accounting even when they lose the text stream. */
export function reportedOutput(usage: { outputTokens?: number; reasoningTokens?: number }): boolean {
  return (usage.outputTokens ?? 0) > 0 || (usage.reasoningTokens ?? 0) > 0
}

/** A failed request can still have reached the upstream model. Keep the
 * retry decision and the interrupted message warning on the same evidence. */
export function deliveryUncertain(failure: RelayFailure): boolean {
  // A gateway can lose the upstream response after forwarding the full POST.
  // The adapter classifies gateway read timeouts as SERVER, not TIMEOUT.
  const message = failure.message ?? ''
  const status = failure.status ?? gatewayStatus(message)
  if (status !== undefined && uncertainStatus.has(status)) return true
  if (failure.code === 'STREAM_CLOSED') return true
  if (status === 429 || status === 503) return false
  // A relay may wrap an upstream read failure in a generic 500. A plain
  // server error or retry delay alone is not evidence of an interrupted POST.
  if (failure.code === 'SERVER') return upstreamInterrupted(message) || (status === 500 && wrappedGatewayFailure(message))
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
