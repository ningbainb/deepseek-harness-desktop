import { expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { installModelRetryGuard } from '../src/model-retry-guard.ts'

function fixture(provider = 'local') {
  const handlers = new Map()
  const selected = { provider, model: 'alpha' }
  const original = { ...selected }
  const controller = new AbortController()
  const agent = { id: 'session', model: { current: () => selected } }
  installModelRetryGuard({
    on(name: string, handle: unknown) { handlers.set(name, handle) },
    get(name: string) { if (name === 'agents') return { get: (id: string) => id === agent.id ? agent : undefined } },
  } as unknown as Context)
  const input = { turn: 1, step: 1, signal: controller.signal, config: original, agent }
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
  const request = (step = 1, resolved = step === 1 ? original : selected) => handlers.get('agent/request')({ ...input, step }, async () => resolved)
  const finish = (reason: unknown, next: () => Promise<unknown>, mode?: 'normal' | 'always') =>
    handlers.get('agent/request-finish')({ ...input, attemptId, reason, retryPolicy: mode && { mode } }, next)
  const fail = (next: () => Promise<unknown>) => finish({ kind: 'error', failure: { code: 'TIMEOUT' } }, next)
  const rateLimit = (next: () => Promise<unknown>) =>
    finish({ kind: 'error', failure: { code: 'RATE_LIMIT', status: 429, message: 'busy' } }, next, 'normal')
  const chunk = (chunk: object) => stream({ type: 'chunk', chunk })
  return { request, fail, rateLimit, finish, selected, controller, start, end, chunk, headers, rotate, send }
}

it('passes a successful finish through once and never schedules a retry itself', async () => {
  const f = fixture()
  await f.request()
  const next = vi.fn(async () => undefined)
  await expect(f.finish({ kind: 'stop' }, next)).resolves.toBeUndefined()
  expect(next).toHaveBeenCalledTimes(1)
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
  ...['504 Gateway Timeout', 'Web server returned 524: A timeout occurred', 'Bad gateway (502)', 'error code: 522',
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
