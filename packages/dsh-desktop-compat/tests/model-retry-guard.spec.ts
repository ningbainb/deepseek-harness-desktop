import { expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { installModelRetryGuard } from '../src/model-retry-guard.ts'

function fixture(provider = 'local') {
  const handlers = new Map()
  const selected = { provider, model: 'alpha' }
  const original = { ...selected }
  const controller = new AbortController()
  const surface = { replaceGeneration: 1 }
  const agent = { id: 'session', model: { current: () => selected }, session: { surface } }
  installModelRetryGuard({
    on(name: string, handle: unknown) { handlers.set(name, handle) },
    get(name: string) { if (name === 'agents') return { get: (id: string) => id === agent.id ? agent : undefined } },
  } as unknown as Context)
  const input = { turn: 1, step: 1, signal: controller.signal, config: original, agent }
  const prepare = (next: () => Promise<unknown>, step = 1, turn = 1) =>
    handlers.get('agent/pre-step')({ ...input, turn, step, modelSelection: selected }, next)
  let attemptId = 0
  const stream = (frame: object) => handlers.get('agent/assistant-stream')({ agent, frame: { attemptId, ...frame } })
  const start = (step = 1) => {
    attemptId++
    stream({ type: 'start', turn: 1, step })
  }
  const end = () => stream({ type: 'end', outcome: { kind: 'committed', eventType: 'assistant/attempt' } })
  const send = vi.fn(() => new Headers())
  const headers = (baseURL = 'http://127.0.0.1/initial', overrides = {}) => {
    const transport = handlers.get('llm-pi-ai/request-headers')
    const metadata = { ...original, sessionId: agent.id, baseURL, ...overrides }
    return transport(metadata, new Headers(), send)
  }
  const rotate = (ref = 'PROJECT_RELAY_API_KEY') => handlers.get('credentials/reference-updated')(ref)
  const summary = async (provider: string, chunks: object[]) => {
    const options = { provider, sessionId: agent.id, model: 'summary', purpose: 'compaction' }
    const stream = handlers.get('llm/stream')(options, async function* () {
      headers(undefined, options)
      yield* chunks
    })
    for await (const _chunk of stream) { /* exhaust the SDK waterfall */ }
  }
  const request = (step = 1, resolved = step === 1 ? original : selected, turn = 1) => handlers.get('agent/request')({ ...input, step, turn }, async () => resolved)
  const finish = (reason: unknown, next: () => Promise<unknown>, mode?: 'normal' | 'always') =>
    handlers.get('agent/request-finish')({ ...input, attemptId, reason, retryPolicy: mode && { mode } }, next)
  const fail = (next: () => Promise<unknown>) => finish({ kind: 'error', failure: { code: 'TIMEOUT' } }, next)
  const rateLimit = (next: () => Promise<unknown>) =>
    finish({ kind: 'error', failure: { code: 'RATE_LIMIT', status: 429, message: 'busy' } }, next, 'normal')
  const chunk = (chunk: object) => stream({ type: 'chunk', chunk })
  return { prepare, request, fail, rateLimit, finish, selected, controller, start, end, chunk, headers, rotate, send, surface, summary }
}

it('passes a successful finish through once and never schedules a retry itself', async () => {
  const f = fixture()
  await f.request()
  const next = vi.fn(async () => undefined)
  await expect(f.finish({ kind: 'stop' }, next)).resolves.toBeUndefined()
  expect(next).toHaveBeenCalledTimes(1)
})

it.each([
  { code: 'SERVER', status: 500, message: '500: {"code":"insufficient_user_quota"}' },
  { code: 'SERVER', status: 503, message: 'Insufficient user quota' },
  { code: 'RATE_LIMIT', status: 429, message: '令牌额度不足' },
  { code: 'QUOTA', status: 429, message: 'Insufficient token quota' },
  { code: 'PI_AI_ERROR', message: '用户额度不足' },
  { code: 'PI_AI_ERROR', status: 402 },
])('stops automatic replay after a permanent quota rejection ($code/$status)', async failure => {
  const f = fixture('project-relay')
  await f.request()
  f.start()
  const next = vi.fn(async () => ({ kind: 'retry' }))
  await expect(f.finish({ kind: 'error', failure }, next, 'normal')).resolves.toBeUndefined()
  expect(next).not.toHaveBeenCalled()
  await expect(f.request()).rejects.toThrow('额度')
  await expect(f.request(1, undefined, 2)).resolves.toMatchObject({ provider: 'project-relay' })
})

it.each(['Rate limit reached', 'quota service temporarily unavailable', 'insufficient server capacity'])('keeps normal backoff for %s', async message => {
  const f = fixture('project-relay')
  await f.request()
  f.start()
  await expect(f.finish({ kind: 'error', failure: { code: 'SERVER', status: 503, message } },
    async () => ({ kind: 'retry' }), 'normal')).resolves.toEqual({ kind: 'retry' })
})

it('prevents a cancelled retry from reaching the provider after the countdown', async () => {
  const f = fixture()
  await f.request()
  expect(await f.fail(async () => {
    f.controller.abort()
    return { kind: 'retry' }
  })).toBeUndefined()
})

it('preserves the provider retry decision on an unchanged route', async () => {
  const f = fixture()
  const first = await f.request()
  expect(await f.fail(async () => ({ kind: 'retry' }))).toEqual({ kind: 'retry' })
  expect(await f.request()).toEqual(first)
})

it('stops stale retries during backoff without blocking a new step', async () => {
  const f = fixture()
  await f.request()
  expect(await f.fail(async () => {
    f.selected.model = 'beta'
    return { kind: 'retry' }
  })).toBeUndefined()
  await expect(f.request()).rejects.toThrow('已停止旧模型')
  expect(await f.request(2)).toEqual(f.selected)
})

it('does not retry after switching providers with identical model names', async () => {
  const f = fixture()
  await f.request()
  f.selected.provider = 'other'
  const next = vi.fn(async () => ({ kind: 'retry' }))
  expect(await f.fail(next)).toBeUndefined()
  expect(next).not.toHaveBeenCalled()
})

it('refuses a same-step redirect by retry middleware even when the visible selection is unchanged', async () => {
  const f = fixture()
  await f.request()
  await expect(f.request(1, { provider: 'other', model: 'alpha' })).rejects.toThrow('已停止旧模型')
  await expect(f.request(1, { provider: 'local', model: 'other' })).rejects.toThrow('已停止旧模型')
})

it('wraps the 0.4 beforeResend callback without changing a valid recovery', async () => {
  const f = fixture()
  await f.request()
  const beforeResend = vi.fn(async () => {})
  const decision = await f.finish({ kind: 'stop' }, async () => ({ kind: 'retry', beforeResend }))
  await decision.beforeResend()
  expect(beforeResend).toHaveBeenCalledOnce()
  f.selected.model = 'beta'
  await expect(decision.beforeResend()).rejects.toThrow('已停止旧模型')
  expect(beforeResend).toHaveBeenCalledOnce()
})

it('observes route changes and cancellation while preparing a resend', async () => {
  for (const cancel of [false, true]) {
    const f = fixture()
    await f.request()
    const decision = await f.fail(async () => ({ kind: 'retry', beforeResend: async () => {
      if (cancel) f.controller.abort(new Error('cancelled by user'))
      else f.selected.provider = 'other'
    } }))
    await expect(decision.beforeResend()).rejects.toThrow(cancel ? 'cancelled by user' : '已停止旧模型')
  }
})

it('keeps the first submission on its original account while preparing the request and resolving credentials', async () => {
  const preparing = fixture('project-relay')
  const pending = preparing.request()
  preparing.rotate()
  await expect(pending).rejects.toThrow('凭据')
  expect(preparing.send).not.toHaveBeenCalled()

  const resolving = fixture('project-relay')
  await resolving.request()
  resolving.start()
  resolving.rotate()
  expect(() => resolving.headers()).toThrow('凭据')
  expect(resolving.send).not.toHaveBeenCalled()
  resolving.end()
  const retry = vi.fn(async () => ({ kind: 'retry' }))
  expect(await resolving.rateLimit(retry)).toBeUndefined()
  expect(retry).not.toHaveBeenCalled()
  await resolving.request(2)
  resolving.start(2)
  resolving.headers()
  expect(resolving.send).toHaveBeenCalledOnce()
})

it('does not send a pressure summary or its pending user message after an account rotation', async () => {
  const f = fixture('project-relay')
  await f.prepare(async () => {
    f.rotate()
    expect(() => f.headers(undefined, { purpose: 'compaction' })).toThrow('凭据')
  })
  await expect(f.request()).rejects.toThrow('凭据')
  expect(f.send).not.toHaveBeenCalled()
  await f.prepare(async () => {}, 1, 2)
  await expect(f.request(1, f.selected, 2)).resolves.toEqual(f.selected)
})

it('accepts a same-account pressure summary without making a new step look like a retry', async () => {
  const f = fixture('project-relay')
  await f.prepare(async () => { f.headers(undefined, { purpose: 'compaction' }) })
  await f.request()
  f.start()
  f.headers()
  expect(f.send).toHaveBeenCalledTimes(2)
  f.chunk({ type: 'block-end', index: 0, block: { type: 'tool-call', id: 'checked', name: 'read', arguments: '{}' } })
  await f.finish({ kind: 'tool-calls' }, async () => undefined)
  f.end()
  f.rotate()
  await f.prepare(async () => { expect(() => f.headers(undefined, { purpose: 'compaction' })).toThrow('凭据') }, 2)
  await expect(f.request(2)).rejects.toThrow('凭据')
  expect(f.send).toHaveBeenCalledTimes(2)
})

it('does not confuse unrelated credentials or other providers with an account change at admission', async () => {
  for (const provider of ['project-relay', 'local']) {
    const current = fixture(provider)
    const request = current.request()
    current.rotate(provider === 'project-relay' ? 'NOT_RELAY' : 'PROJECT_RELAY_API_KEY')
    await request
    current.start()
    current.headers()
    expect(current.send).toHaveBeenCalledOnce()
  }
})

it('stops a failed relay request when its credential changes in flight or during backoff', async () => {
  for (const timing of ['in-flight', 'backoff']) {
    const f = fixture('project-relay')
    await f.request()
    f.start()
    f.headers()
    if (timing === 'in-flight') f.rotate()
    f.end()
    const retry = vi.fn(async () => {
      if (timing === 'backoff') f.rotate()
      return { kind: 'retry' }
    })
    expect(await f.rateLimit(retry)).toBeUndefined()
    expect(retry).toHaveBeenCalledTimes(timing === 'in-flight' ? 0 : 1)
    await expect(f.request()).rejects.toThrow('凭据')
    await expect(f.request(2)).resolves.toEqual(f.selected)
    f.start(2)
    f.headers()
    expect(f.send).toHaveBeenCalledTimes(2)
  }
})

it.each(['tool-calls', 'stop'])('does not send tool results to a different relay account during a %s continuation', async kind => {
  const f = fixture('project-relay')
  await f.request()
  f.start()
  f.headers()
  f.chunk({ type: 'block-end', index: 0, block: { type: 'tool-call', id: 'accepted', name: 'read', arguments: '{}' } })
  await f.finish({ kind }, async () => undefined, 'normal')
  f.end()
  f.rotate()
  await expect(f.request(2)).rejects.toThrow('凭据')
  expect(f.send).toHaveBeenCalledOnce()
  await expect(f.request(1, f.selected, 2)).resolves.toEqual(f.selected)
})

it.each(['account', 'endpoint'])('keeps the %s for tools assembled from deltas after visible text', async changed => {
  const f = fixture('project-relay')
  await f.request()
  f.start()
  f.headers()
  f.chunk({ type: 'text-delta', index: 0, text: 'reading' })
  f.chunk({ type: 'tool-call-delta', index: 1, id: 'read-1', name: 'read', argumentsDelta: '{}' })
  await f.finish({ kind: 'stop' }, async () => undefined, 'normal')
  f.end()
  if (changed === 'account') f.rotate()
  await f.prepare(async () => {}, 2)
  if (changed === 'account') await expect(f.request(2)).rejects.toThrow('凭据')
  else {
    await f.request(2)
    f.start(2)
    expect(() => f.headers('http://127.0.0.1/changed')).toThrow('地址')
  }
  expect(f.send).toHaveBeenCalledOnce()
  await expect(f.request(1, f.selected, 2)).resolves.toEqual(f.selected)
})

it('checks the relay address after tools, but does not pin the model for the next step', async () => {
  for (const changed of [false, true]) {
    const f = fixture('project-relay')
    await f.request()
    f.start()
    f.headers()
    f.chunk({ type: 'block-end', index: 0, block: { type: 'tool-call', id: 'read-1', name: 'read', arguments: '{}' } })
    await f.finish({ kind: 'tool-calls' }, async () => undefined, 'normal')
    f.end()
    f.selected.model = 'another'
    await f.request(2)
    f.start(2)
    const send = () => f.headers(changed ? 'http://127.0.0.1/other' : undefined, { model: f.selected.model })
    if (changed) expect(send).toThrow('地址')
    else expect(send).not.toThrow()
    expect(f.send).toHaveBeenCalledTimes(changed ? 1 : 2)
  }
})

it('rechecks the account before and after a recovery callback', async () => {
  for (const timing of ['before', 'during']) {
    const f = fixture('project-relay')
    await f.request()
    const beforeResend = vi.fn(async () => { if (timing === 'during') f.rotate() })
    const decision = await f.rateLimit(async () => ({ kind: 'retry', beforeResend }))
    if (timing === 'before') f.rotate()
    await expect(decision.beforeResend()).rejects.toThrow('凭据')
    expect(beforeResend).toHaveBeenCalledTimes(timing === 'before' ? 0 : 1)
  }
})

it('rechecks the account after the adapter resolves credentials for a resend', async () => {
  const f = fixture('project-relay')
  await f.request()
  f.start()
  f.headers()
  f.end()
  const beforeResend = vi.fn(async () => {})
  const decision = await f.rateLimit(async () => ({ kind: 'retry', beforeResend }))
  await decision.beforeResend()
  await f.request()
  f.start()
  f.rotate()
  expect(() => f.headers()).toThrow('凭据')
  expect(f.send).toHaveBeenCalledOnce()
  f.end()
  const retry = vi.fn(async () => ({ kind: 'retry' }))
  expect(await f.fail(retry)).toBeUndefined()
  expect(retry).not.toHaveBeenCalled()
})

it('blocks a changed endpoint on the same provider and model before inference, including later retries', async () => {
  const f = fixture('project-relay')
  const retry = vi.fn(async () => ({ kind: 'retry' }))
  for (let attempt = 1; attempt <= 2; attempt++) {
    await f.request()
    f.start()
    f.headers()
    f.end()
    expect(await f.rateLimit(retry)).toEqual({ kind: 'retry' })
  }
  await f.request()
  f.start()
  const changed = 'http://127.0.0.1/other?token=synthetic-only'
  f.headers(changed, { sessionId: 'another' })
  f.headers(changed, { purpose: 'title' })
  expect(() => f.headers(changed)).toThrow('地址')
  expect(() => f.headers(changed)).not.toThrow('synthetic-only')
  expect(f.send).toHaveBeenCalledTimes(4)
  f.end()
  expect(await f.fail(retry)).toBeUndefined()
  expect(retry).toHaveBeenCalledTimes(2)
  await f.request(2)
  f.start(2)
  f.headers(changed)
  expect(f.send).toHaveBeenCalledTimes(5)
})

it('preserves same-account retries after unrelated credential updates', async () => {
  for (const provider of ['project-relay', 'local']) {
    const f = fixture(provider)
    await f.request()
    f.start()
    f.headers()
    f.end()
    f.rotate(provider === 'project-relay' ? 'OTHER_KEY' : 'PROJECT_RELAY_API_KEY')
    expect(await f.rateLimit(async () => ({ kind: 'retry' }))).toEqual({ kind: 'retry' })
    await f.request()
    f.start()
    f.headers()
    expect(f.send).toHaveBeenCalledTimes(2)
  }
})

it.each([
  { type: 'text-delta', text: 'partial answer' },
  { type: 'reasoning-delta', text: 'first thought' },
  { type: 'block-start', blockType: 'tool-call' },
  { type: 'tool-call-delta', id: 'call', argumentsDelta: '{' },
  { type: 'block-end', block: { type: 'tool-call', id: 'call', name: 'write', arguments: '{}' } },
  { type: 'block-end', block: { type: 'text', text: 'answer' } },
  { type: 'block-end', block: { type: 'reasoning', text: 'thought' } },
  { type: 'usage', usage: { inputTokens: 20, outputTokens: 7 } },
  { type: 'usage', usage: { inputTokens: 20, outputTokens: 0, reasoningTokens: 3 } },
])('does not replay a failed relay attempt after %j', async chunk => {
  for (const code of ['TRANSPORT', 'TIMEOUT', 'STREAM_CLOSED', 'EMPTY_RESPONSE', 'SERVER', 'ABORTED']) {
    const f = fixture('project-relay')
    const reason = { kind: code === 'ABORTED' ? 'aborted' : 'error', failure: { code, message: 'original failure' } }
    await f.request()
    f.start()
    f.chunk({ index: 0, ...chunk })
    f.chunk({ type: 'usage', usage: {} })
    f.chunk({ type: 'finish', reason })
    // The 0.4 loop settles failed attempts before consulting recovery.
    f.end()
    const retry = vi.fn(async () => ({ kind: 'retry' }))
    expect(await f.finish(reason, retry, 'normal')).toBeUndefined()
    expect(retry).not.toHaveBeenCalled()
    expect(reason.failure.message).toBe('original failure')
    await expect(f.request()).rejects.toThrow('已收到')
    await f.request(2)
    f.start(2)
    f.headers()
    expect(f.send).toHaveBeenCalledOnce()
  }
})

it('allows transient relay recovery before content, including metadata and empty deltas', async () => {
  const f = fixture('project-relay')
  await f.request()
  f.start()
  f.chunk({ type: 'block-start', index: 0, blockType: 'reasoning' })
  f.chunk({ type: 'reasoning-delta', index: 0, text: '' })
  f.chunk({ type: 'text-delta', index: 1, text: '' })
  f.chunk({ type: 'block-end', index: 1, block: { type: 'text', text: '' } })
  f.chunk({ type: 'usage', usage: {} })
  f.end()
  const retry = vi.fn(async () => ({ kind: 'retry' }))
  expect(await f.rateLimit(retry)).toEqual({ kind: 'retry' })
  await f.request()
  f.start()
  f.chunk({ type: 'text-delta', index: 0, text: 'partial answer' })
  f.end()
  expect(await f.fail(retry)).toBeUndefined()
  expect(retry).toHaveBeenCalledOnce()
})

it.each([
  { code: 'TIMEOUT', message: 'pi-ai stream idle timeout after 250ms' },
  { code: 'TIMEOUT', message: 'Request timed out.' },
  { code: 'TIMEOUT', message: 'read ETIMEDOUT' },
  { code: 'TRANSPORT', message: 'Connection error.: other side closed (UND_ERR_SOCKET)' },
  { code: 'TRANSPORT', message: 'Connection error.: read ECONNRESET' },
  { code: 'TRANSPORT', message: 'Stream ended without finish_reason' },
  { code: 'TRANSPORT', message: 'upstream connection error: connect ECONNREFUSED 127.0.0.1:9' },
  { code: 'TRANSPORT', message: 'Connection error.: connect ECONNREFUSED 127.0.0.1:9', requestId: 'already-received' },
  { code: 'TRANSPORT', message: 'Connection error.: connect ECONNREFUSED 127.0.0.1:9', status: 200 },
  { code: 'TRANSPORT', message: 'Connection error.: getaddrinfo ENOTFOUND loopback.invalid', traceId: 'received' },
  { code: 'STREAM_CLOSED', message: 'pi-ai stream ended without done/error' },
  { code: 'SERVER', message: 'Bad Gateway', status: 502 },
  { code: 'SERVER', message: 'Gateway Timeout', status: 504 },
  { code: 'SERVER', message: 'Origin read timeout', status: 524 },
  ...[
    'upstream status code: 504', 'upstream HTTP 502 Bad Gateway', 'status_code=524',
    'HTTP/1.1 500: upstream response status=504', '中转响应错误：上游状态码502',
    JSON.stringify({ message: 'upstream error: {"status":504}', code: 'bad_response_status_code' }),
    'read response body failed: unexpected EOF', 'failed to read upstream response body: unexpected EOF',
    'Post request failed: context deadline exceeded (Client.Timeout exceeded while awaiting headers)',
    'net/http: timeout awaiting response headers',
  ].map(message => ({ code: 'SERVER', status: 500, message: '500: ' + message })),
  { code: 'SERVER', message: '500 upstream status code 504', requestId: 'already-received' },
  ...['504 Gateway Timeout', 'Web server returned 524: A timeout occurred', 'Bad gateway (502)', 'error code: 522',
    '[502] Bad Gateway', '<title>524 A Timeout Occurred</title>', '<h1>502 Bad Gateway</h1>',
    '中转站上游响应超时，错误码 504', 'Cloudflare: 524 A timeout occurred', 'upstream connection closed (HTTP_CODE=504)',
    '错误码504：上游未响应', '中转站返回状态码524，请稍后再试', '500: 上游响应超时', '读取上游响应时超时',
    '500 Internal Server Error: 上游连接已断开', '500 upstream read timeout', '500 Response body timeout',
    '500 upstream stream timed out', '500 upstream idle timeout on response stream',
    '500 upstream stream interrupted: unexpected EOF', 'upstream stream ended unexpectedly, no [DONE] event',
    '500 upstream reset before response headers. reset reason: connection termination',
    'request failed: 502 (Bad Gateway)', 'upstream request failed: 504 Gateway Timeout',
    '500 Internal Server Error: upstream timed out while reading response header from upstream',
    '500 Internal Server Error: upstream SSE stream failed', 'upstream disconnected before response. retriable status=500',
    'request timed out after 504 milliseconds',
    '500: upstream prematurely closed connection while reading response header from upstream',
    '500 Internal Server Error: unexpected EOF from upstream stream', 'upstream: [502] gateway error',
    'upstream request exceeded 524 milliseconds',
    '520 Unknown Error', '{"status":504,"message":"Gateway timeout"}'].map(message => ({ code: 'SERVER', message })),
  ...[408, 499, 520, 522, 598, 599].map(status => ({ code: status >= 500 ? 'SERVER' : 'PI_AI_ERROR', message: 'Synthetic response', status })),
])('stops an unconfirmed normal relay retry before the first token for %j', async failure => {
  const f = fixture('project-relay')
  await f.request()
  f.start()
  f.headers()
  f.chunk({ type: 'text-delta', index: 0, text: '' })
  f.chunk({ type: 'usage', usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 } })
  f.end()
  const retry = vi.fn(async () => ({ kind: 'retry' }))
  expect(await f.finish({ kind: 'error', failure }, retry, 'normal')).toBeUndefined()
  expect(retry).not.toHaveBeenCalled()
  await expect(f.request()).rejects.toThrow('请求是否')
  expect(f.send).toHaveBeenCalledOnce()
  await expect(f.request(2)).resolves.toEqual(f.selected)
})

it.each([
  { code: 'TRANSPORT', message: 'Connection error.: connect ECONNREFUSED 127.0.0.1:9' },
  { code: 'TRANSPORT', message: 'Connection error.: connect ENETUNREACH ::1:8080' },
  { code: 'TRANSPORT', message: 'Connection error.: AggregateError (ECONNREFUSED)' },
  { code: 'TRANSPORT', message: 'Connection error.: connect EHOSTUNREACH 127.0.0.1:9 - Local (127.0.0.1:0)' },
  { code: 'TIMEOUT', message: 'Request timed out.: connect ETIMEDOUT 127.0.0.1:9' },
  { code: 'TRANSPORT', message: 'Connection error.: getaddrinfo EAI_AGAIN loopback.invalid' },
  { code: 'TRANSPORT', message: 'Connection error.: getaddrinfo ENOTFOUND loopback.invalid' },
  { code: 'TIMEOUT', message: 'Request timed out.: Connect Timeout Error (attempted address: 127.0.0.1:9, timeout: 100ms) (UND_ERR_CONNECT_TIMEOUT)' },
  { code: 'RATE_LIMIT', message: 'busy', status: 429, providerRetryAfterMs: 750 },
  { code: 'SERVER', message: 'unavailable', status: 503 },
  { code: 'SERVER', message: 'provider failure', status: 500 },
  { code: 'SERVER', message: '503 retry in 504 ms.' },
  { code: 'SERVER', message: '500 Internal Server Error' },
  { code: 'SERVER', status: 503, message: 'Gateway timeout (504) in a quoted error' },
  { code: 'SERVER', message: 'overloaded, request id 524' },
  { code: 'SERVER', message: 'queue length exceeded 524 entries' },
  { code: 'SERVER', message: 'worker returned 524 bytes' },
  { code: 'SERVER', message: 'trace [524] after 3 attempts' },
  { code: 'SERVER', message: 'upstream request exceeded 524 tokens' },
  { code: 'SERVER', message: '500 no upstream timeout, model overloaded' },
  { code: 'SERVER', message: '500 upstream timeout configured to 524 milliseconds' },
  { code: 'SERVER', message: '500 unable to connect: upstream connect timeout' },
  { code: 'SERVER', message: '503 服务忙，上游请求超时，请在 524 秒后重试' },
  { code: 'SERVER', message: '500 内部异常，读取了 524 字节' },
  { code: 'SERVER', message: 'HTTP 500: worker code 504 bytes of output' },
  ...[
    'status code: 504 milliseconds', 'worker returned 502 bytes', 'read 524 tokens',
    'upstream request id: 504', 'request id 502-abcdef', 'trace 524', 'status 524 字节',
    'context deadline exceeded while connecting', 'read request body failed: unexpected EOF',
    'timeout awaiting connection', 'response header timeout configured to 504 ms',
  ].map(message => ({ code: 'SERVER', status: 500, message: '500: ' + message })),
  { code: 'SERVER', status: 503, message: '503: upstream status code 504' },
  { code: 'RATE_LIMIT', status: 429, message: '429: upstream HTTP 502' },
  { code: 'SERVER', message: '503 Service Unavailable, next retry after 524 seconds' },
  { code: 'RATE_LIMIT', message: '429 Too many requests, retry in 524ms' },
  { code: 'EMPTY_RESPONSE', message: 'model returned a completed response with no content' },
])('delegates confirmed pre-connect failures and explicit responses to the provider ($code, $message)', async failure => {
  const f = fixture('project-relay')
  await f.request()
  f.start()
  f.headers()
  f.end()
  const retry = vi.fn(async () => ({ kind: 'retry' }))
  expect(await f.finish({ kind: 'error', failure }, retry, 'normal')).toEqual({ kind: 'retry' })
  expect(retry).toHaveBeenCalledOnce()
  await f.request()
  f.start()
  f.headers()
  expect(f.send).toHaveBeenCalledTimes(2)
})

const cut = { kind: 'max-tokens', maxTokens: 1024 }

it.each([
  { type: 'text-delta', text: '  \n' },
  { type: 'reasoning-delta', text: 'private' },
  { type: 'block-end', block: { type: 'reasoning', text: 'private' } },
  { type: 'block-end', block: { type: 'text', text: ' \t ' } },
  { type: 'usage', usage: { inputTokens: 42, outputTokens: 9 } },
])('does not report empty success or resend when the relay ends after only $type', async chunk => {
  const f = fixture('project-relay')
  await f.request()
  f.start()
  f.chunk(chunk)
  const retry = vi.fn(async () => ({ kind: 'retry' }))
  await expect(f.finish({ kind: 'stop' }, retry, 'normal')).rejects.toMatchObject({
    failure: { code: 'INVALID_RESPONSE', message: expect.stringContaining('可显示的正文') },
  })
  expect(retry).not.toHaveBeenCalled()
  await expect(f.request()).rejects.toThrow('可显示的正文')
})

it.each([
  { type: 'text-delta', text: 'answer' },
  { type: 'block-end', block: { type: 'text', text: 'answer' } },
  { type: 'block-end', block: { type: 'tool-call', id: 'one', name: 'read', arguments: '{}' } },
  { type: 'block-end', block: { type: 'image', data: 'test' } },
])('accepts a real response alongside reasoning and usage (%#)', async chunk => {
  const f = fixture('project-relay')
  await f.request()
  f.start()
  f.chunk({ type: 'reasoning-delta', text: 'private' })
  f.chunk(chunk)
  f.chunk({ type: 'text-delta', text: '\n' })
  f.chunk({ type: 'usage', usage: { outputTokens: 7 } })
  const settle = vi.fn(async () => undefined)
  await expect(f.finish({ kind: 'stop' }, settle, 'normal')).resolves.toBeUndefined()
  expect(settle).toHaveBeenCalledOnce()
})

it.each([
  { type: 'text-delta', text: 'keep this prefix' },
  { type: 'reasoning-delta', text: 'thinking' },
  { type: 'block-start', blockType: 'tool-call' },
  { type: 'usage', usage: { inputTokens: 20, outputTokens: 7 } },
])('retains a capped relay response instead of regenerating after $type', async chunk => {
  const f = fixture('project-relay')
  await f.request()
  f.start()
  f.chunk(chunk)
  f.chunk({ type: 'finish', reason: cut })
  const recover = vi.fn(async () => ({ kind: 'retry', beforeResend: vi.fn() }))
  expect(await f.finish(cut, recover, 'normal')).toBeUndefined()
  expect(recover).not.toHaveBeenCalled()
  f.end()
  await expect(f.request()).rejects.toThrow('已收到')
})

it('requires real compaction progress before replaying a capped relay attempt with no output', async () => {
  for (const progress of [true, false]) {
    const f = fixture('project-relay')
    await f.request()
    f.start()
    const compact = vi.fn(async () => { if (progress) f.surface.replaceGeneration++ })
    const decision = await f.finish(cut, async () => ({ kind: 'retry', beforeResend: compact }), 'normal')
    expect(decision.kind).toBe('retry')
    f.end()
    if (progress) {
      await decision.beforeResend()
      await expect(f.request()).resolves.toEqual(f.selected)
    } else {
      await expect(decision.beforeResend()).rejects.toThrow('压缩')
      await expect(f.request()).rejects.toThrow('压缩')
    }
    expect(compact).toHaveBeenCalledOnce()
  }
})

it.each(['overflow', 'cut'])('checks the identity before a %s summary leaves the adapter', async timing => {
  for (const change of ['none', 'credential', 'endpoint']) {
    const f = fixture('project-relay')
    await f.request()
    f.start()
    f.headers()
    f.end()
    const summarize = async () => {
      if (change === 'credential') f.rotate()
      f.headers(change === 'endpoint' ? 'http://127.0.0.1/other' : undefined, { purpose: 'compaction', model: 'summary' })
      f.surface.replaceGeneration++
    }
    const recover = async () => {
      if (timing === 'overflow') {
        await f.finish({ kind: 'error', failure: { code: 'CONTEXT_WINDOW_EXCEEDED' } }, summarize, 'normal')
      } else {
        const decision = await f.finish(cut, async () => ({ kind: 'retry', beforeResend: summarize }), 'normal')
        await decision.beforeResend()
      }
    }
    if (change === 'none') await recover()
    else await expect(recover()).rejects.toThrow(change === 'endpoint' ? '地址' : '凭据')
    expect(f.send).toHaveBeenCalledTimes(change === 'none' ? 2 : 1)
    // A later, independently requested summary must not inherit this step.
    f.headers('http://127.0.0.1/other', { purpose: 'compaction' })
    expect(f.send).toHaveBeenCalledTimes(change === 'none' ? 3 : 2)
  }
})

it.each(['project-relay', 'local'])('blocks uncertain summary fallback after a cold switch to %s', async selected => {
  const finish = (code: string, message: string) => ({ type: 'finish', reason: { kind: 'error', failure: { code, message } } })
  for (const failed of [
    [finish('TIMEOUT', 'idle timeout')],
    [finish('SERVER', 'upstream read timeout')],
    [{ type: 'text-delta', text: 'partial' }, finish('SERVER', 'overloaded')],
    [{ type: 'usage', usage: { outputTokens: 3 } }, finish('RATE_LIMIT', 'busy')],
    [{ type: 'reasoning-delta', text: 'private' }, { type: 'finish', reason: { kind: 'stop' } }],
    [{ type: 'text-delta', text: 'partial' }],
  ]) {
    const f = fixture(selected)
    await f.prepare(async () => {
      await f.summary('project-relay', failed)
      await expect(f.summary(selected, [])).rejects.toThrow('摘要')
      expect(f.send).toHaveBeenCalledOnce()
    })
    await f.summary(selected, [])
    expect(f.send).toHaveBeenCalledTimes(2)
  }
})

it('does not escape a rejected summary by switching providers inside the same pre-step', async () => {
  const f = fixture('local')
  await f.prepare(async () => {
    f.rotate()
    await expect(f.summary('project-relay', [])).rejects.toThrow('凭据')
    await expect(f.summary('local', [])).rejects.toThrow('凭据')
    expect(f.send).not.toHaveBeenCalled()
  })
  await expect(f.request()).resolves.toEqual(f.selected)
})

it.each(['model', 'credential'])('rechecks a %s change after a relay summary is rejected and before provider fallback', async change => {
  const f = fixture('local')
  await f.prepare(async () => {
    await f.summary('project-relay', [{ type: 'finish', reason: { kind: 'error',
      failure: { code: 'RATE_LIMIT', status: 429, message: 'busy' } } }])
    if (change === 'model') f.selected.model = 'different'
    else f.rotate()
    await expect(f.summary('local', [])).rejects.toThrow(change === 'model' ? '模型已切换' : '凭据')
    expect(f.send).toHaveBeenCalledOnce()
  })
})

it('allows summary fallback after a definite rejection and leaves unrelated providers alone', async () => {
  for (const [provider, code, message] of [
    ['project-relay', 'TRANSPORT', 'connect ECONNREFUSED 127.0.0.1:9'],
    ['project-relay', 'RATE_LIMIT', '429 Busy'],
    ['local', 'TIMEOUT', 'idle timeout'],
  ]) {
    const f = fixture('local')
    await f.prepare(async () => {
      await f.summary(provider!, [{ type: 'finish', reason: { kind: 'error', failure: { code, message } } }])
      await f.summary('local', [])
      expect(f.send).toHaveBeenCalledTimes(2)
    })
  }
})

it('preserves non-relay recovery and a genuinely empty overflow without affecting other errors', async () => {
  for (const provider of ['project-relay', 'local']) {
    const f = fixture(provider)
    await f.request()
    f.start()
    if (provider === 'local') f.chunk({ type: 'text-delta', text: 'keep provider policy' })
    const overflow = { kind: 'error', failure: { code: 'CONTEXT_WINDOW_EXCEEDED' } }
    const recover = vi.fn(async () => ({ kind: 'retry' }))
    expect(await f.finish(provider === 'local' ? cut : overflow, recover, 'normal')).toEqual({ kind: 'retry' })
    expect(recover).toHaveBeenCalledOnce()
  }
})

it('never replays reported completion usage, including an empty response in always mode', async () => {
  const f = fixture('project-relay')
  await f.request()
  f.start()
  f.chunk({ type: 'usage', usage: { inputTokens: 20, outputTokens: 7 } })
  f.end()
  const retry = vi.fn(async () => ({ kind: 'retry' }))
  expect(await f.finish({ kind: 'error', failure: { code: 'EMPTY_RESPONSE' } }, retry, 'always')).toBeUndefined()
  expect(retry).not.toHaveBeenCalled()
})

it('rejects an incomplete tool finish on the relay only and accepts a completed tool after text', async () => {
  for (const provider of ['local', 'project-relay']) {
    const f = fixture(provider)
    await f.request()
    f.start()
    f.chunk({ type: 'text-delta', index: 0, text: 'first' })
    const next = vi.fn(async () => undefined)
    const end = () => f.finish({ kind: 'tool-calls' }, next, 'normal')
    if (provider === 'project-relay') {
      await expect(end()).rejects.toThrow(/工具/)
      expect(next).not.toHaveBeenCalled()
      await f.request(2)
      f.start(2)
      f.chunk({ type: 'text-delta', index: 0, text: 'first' })
      f.chunk({ type: 'block-end', index: 1, block: { type: 'tool-call', name: 'test', id: 'call', arguments: '{}' } })
    }
    await expect(end()).resolves.toBeUndefined()
    expect(next).toHaveBeenCalledOnce()
  }
})

it('respects always mode before content, preserving output, route and cancellation guards', async () => {
  for (const change of ['none', 'content', 'credential', 'cancel']) {
    const f = fixture('project-relay')
    await f.request()
    f.start()
    f.headers()
    if (change === 'content') f.chunk({ type: 'reasoning-delta', index: 0, text: 'reasoning' })
    if (change === 'credential') f.rotate()
    if (change === 'cancel') f.controller.abort()
    f.end()
    const retry = vi.fn(async () => ({ kind: 'retry' }))
    const decision = await f.finish({ kind: 'error', failure: { code: 'TIMEOUT', message: 'idle timeout' } }, retry, 'always')
    expect(decision).toEqual(change === 'none' ? { kind: 'retry' } : undefined)
    expect(retry).toHaveBeenCalledTimes(change === 'none' ? 1 : 0)
  }
})

it('does not override a different provider normal transport policy', async () => {
  const f = fixture()
  await f.request()
  const retry = vi.fn(async () => ({ kind: 'retry' }))
  expect(await f.finish({ kind: 'error', failure: { code: 'TRANSPORT', message: 'socket closed' } }, retry, 'normal'))
    .toEqual({ kind: 'retry' })
  expect(retry).toHaveBeenCalledOnce()
})

it('preserves successful settlement and other providers after content', async () => {
  for (const provider of ['project-relay', 'local']) {
    const f = fixture(provider)
    await f.request()
    f.start()
    f.chunk({ type: 'text-delta', index: 0, text: 'answer' })
    const next = vi.fn(async () => ({ kind: 'retry' }))
    const result = provider === 'project-relay' ? await f.finish({ kind: 'stop' }, next) : await f.fail(next)
    expect(result).toEqual({ kind: 'retry' })
    expect(next).toHaveBeenCalledOnce()
    f.end()
    await f.request()
    f.start()
    f.end()
    expect(await f.rateLimit(next)).toEqual({ kind: 'retry' })
  }
})

it('blocks same-step re-entry even when another listener owns recovery before request-finish', async () => {
  const f = fixture('project-relay')
  await f.request()
  f.start()
  f.chunk({ type: 'text-delta', index: 0, text: 'received' })
  f.chunk({ type: 'finish', reason: { kind: 'error', failure: { code: 'TRANSPORT' } } })
  f.end()
  await expect(f.request()).rejects.toThrow('已收到')
})

it('keeps concurrent agent streams and late chunks isolated in Cordis', async () => {
  const ctx = new Context()
  try {
    const config = { provider: 'project-relay', model: 'alpha' }
    const attempt = (id: string) => {
      const agent = { id, model: { current: () => config } }
      const request = { agent, turn: 1, step: 1, signal: new AbortController().signal }
      const emit = (frame: object) => ctx.emit('agent/assistant-stream', { agent, frame: { attemptId: id, ...frame } } as never)
      return {
        async start() {
          await ctx.waterfall('agent/request', request as never, async () => config)
          emit({ type: 'start', turn: 1, step: 1 })
        },
        emit,
        finish() {
          emit({ type: 'end', outcome: { kind: 'committed', eventType: 'assistant/attempt' } })
          const reason = { kind: 'error', failure: { code: 'TIMEOUT' } }
          return ctx.waterfall('agent/request-finish', { ...request, config, attemptId: id, reason } as never, async () => undefined)
        },
      }
    }
    const recover = vi.fn(async () => ({ kind: 'retry' }) as const)
    ctx.on('agent/request-finish', recover)
    installModelRetryGuard(ctx)
    const first = attempt('first')
    const second = attempt('second')
    await Promise.all([first.start(), second.start()])
    const chunk = { type: 'reasoning-delta', index: 0, text: 'received' }
    first.emit({ type: 'chunk', chunk })
    second.emit({ type: 'chunk', attemptId: 'earlier', chunk })
    expect(await first.finish()).toBeUndefined()
    expect(recover).not.toHaveBeenCalled()
    expect(await second.finish()).toEqual({ kind: 'retry' })
    expect(recover).toHaveBeenCalledOnce()
  } finally {
    await ctx.fiber.dispose()
  }
})
