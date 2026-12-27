import { AsyncLocalStorage } from 'node:async_hooks'
import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import { LlmError, type GenerateOptions, type StreamChunk } from '@deepseek-ai/dsh-llm'
import type { PiAiEvents } from './model-retry-guard.ts'
import { deliveryUncertain, isUpstreamId, RELAY_TRACE_LIMIT, relayRejection, type RelayFailure, type RelayHistory, type RelayOutcome, type RelayTrace } from './relay-delivery.ts'

const lifetime = 30 * 60_000
const header = 'x-client-request-id'

function failureResult(trace: RelayTrace, failure: RelayFailure): RelayOutcome {
  const { status, code, requestId, message } = failure
  if (typeof status === 'number' && Number.isInteger(status) && status >= 400 && status <= 599) trace.status = status
  // Accept the relay's timestamp-prefixed ID or a conventional SDK request
  // id. An arbitrary error string or request header must never become a log.
  if (isUpstreamId(requestId)) {
    trace.upstreamId = requestId
  } else if (typeof message === 'string') {
    const match = /\(request id:\s*(20\d{12}[a-z0-9]{6,36})\)/iu.exec(message.slice(0, 4096))
    if (match) trace.upstreamId = match[1]
  }
  if (trace.firstOutputMs !== undefined) return 'interrupted'
  const rejection = relayRejection(failure)
  if (rejection) return rejection
  if (code === 'TIMEOUT' || status === 408 || status === 504 || status === 524) return 'timeout'
  if (code === 'RATE_LIMIT' || status === 429) return 'rate-limit'
  if (deliveryUncertain(failure)) return 'interrupted'
  if (code === 'TRANSPORT') return 'transport'
  if (code === 'SERVER' || (trace.status ?? 0) >= 500) return 'server'
  if (code === 'INVALID_RESPONSE') return 'invalid'
  return 'other'
}

function observe(trace: RelayTrace, chunk: StreamChunk) {
  if (chunk.type !== 'finish') {
    if (trace.firstOutputMs === undefined && (chunk.type === 'text-delta' || chunk.type === 'reasoning-delta'
      || chunk.type === 'tool-call-delta' || chunk.type === 'block-end')) {
      trace.firstOutputMs = Math.max(0, Date.now() - trace.startedAt)
    }
    return
  }
  const { reason } = chunk
  switch (reason.kind) {
    case 'error': trace.result = failureResult(trace, reason.failure); break
    case 'stop': trace.result = 'completed'; break
    case 'tool-calls': trace.result = 'tools'; break
    case 'max-tokens': trace.result = 'length'; break
    case 'aborted': trace.result = 'cancelled'; break
    default: trace.result = 'other'
  }
}

type Request = GenerateOptions<string>
type Stream = AsyncIterable<StreamChunk>

/** Keep only a small in-memory projection of relay attempts. Never use
 * diagnostic metadata to decide whether or how to send an inference. */
export function installRelayDiagnostics(ctx: Context, stepGroup: (request: Request) => object | undefined): RelayHistory {
  const current = new AsyncLocalStorage<RelayTrace>()
  let groups = new WeakMap<object, { firstId: string; count: number }>()
  const recent: RelayTrace[] = []
  let disposed = false
  const clear = () => { recent.length = 0; groups = new WeakMap() }
  ctx.on('credentials/reference-updated', ref => {
    if (ref === 'PROJECT_RELAY_API_KEY') clear()
  })
  const prune = () => {
    const cutoff = Date.now() - lifetime
    while (recent.length && recent[recent.length - 1]!.startedAt <= cutoff) recent.pop()
  }
  ctx.effect(() => () => { disposed = true; clear(); current.disable() }, 'dsh-desktop-compat: release relay diagnostics')

  const transport = ctx as unknown as PiAiEvents
  transport.on('llm-pi-ai/request-headers', (request, _headers, next) => {
    const headers = next()
    if (request.provider !== 'project-relay') return headers
    const trace = current.getStore()
    if (!trace || trace.attached || !recent.includes(trace)) return headers
    try {
      if (!headers.has(header)) {
        headers.set(header, trace.id)
        trace.attached = true
      }
    } catch { /* A read-only header set still supports local diagnostics. */ }
    return headers
  })

  function begin(request: Request): RelayTrace {
    const id = randomUUID()
    const key = stepGroup(request)
    const group = key && groups.get(key)
    const trace: RelayTrace = {
      id, attached: false, startedAt: Date.now(), result: 'running',
      purpose: request.purpose === 'compaction' ? 'compaction' : key ? 'chat' : 'other',
      attempt: group ? ++group.count : 1,
    }
    if (group) trace.firstId = group.firstId
    else if (key) groups.set(key, { firstId: id, count: 1 })
    prune()
    recent.unshift(trace)
    if (recent.length > RELAY_TRACE_LIMIT) recent.pop()
    return trace
  }

  // The adapter creates a new metadata object after asynchronous credential
  // resolution. Scope header correlation to this iterator, never a global
  // "latest" entry keyed by model or session. Once prepared, read directly.
  async function* track(request: Request, next: () => Stream): Stream {
    let trace: RelayTrace
    try { trace = begin(request) }
    catch { yield* next(); return }
    let iterator: AsyncIterator<StreamChunk> | undefined
    let done = false
    try {
      iterator = current.run(trace, () => next()[Symbol.asyncIterator]())
      while (true) {
        const result = await (trace.attached ? iterator.next() : current.run(trace, () => iterator!.next()))
        if (result.done) { done = true; break }
        try { observe(trace, result.value) } catch { trace.result = 'other' }
        yield result.value
      }
    } catch (error) {
      try {
        trace.result = request.signal?.aborted ? 'cancelled'
          : error instanceof LlmError ? failureResult(trace, error.failure) : 'other'
      } catch { trace.result = 'other' }
      throw error
    } finally {
      if (trace.result === 'running') trace.result = request.signal?.aborted ? 'cancelled' : 'interrupted'
      trace.durationMs = Math.max(0, Date.now() - trace.startedAt)
      if (!done) await iterator?.return?.()
    }
  }

  ctx.on('llm/stream', (request: Request, next) =>
    !disposed && request.provider === 'project-relay' ? track(request, next) : next())
  return { clear, read: () => { prune(); return recent.map(item => ({ ...item })) } }
}
