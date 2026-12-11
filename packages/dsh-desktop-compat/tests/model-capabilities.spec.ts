import { afterEach, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { createModelCapabilities } from '../src/model-capabilities.ts'
import { installContextBudgetService } from '../src/context-budget.ts'
import { installLoopGuard, type LoopGuardService } from '../src/loop-guard.ts'

afterEach(() => vi.useRealTimers())

const info = (provider: string, id: string) => ({ provider, id, name: id, inputModalities: ['text', 'image'] })
const route = { provider: 'p', model: 'm' }

it('coalesces exact lookups and rejects late metadata across catalog generations', async () => {
  const ctx = new Context()
  let finish!: (value: unknown) => void
  const resolveModelInfo = vi.fn(info).mockImplementationOnce(() => new Promise(done => { finish = done }) as never)
  ctx.provide('llm', { resolveModelInfo } as never)
  const cache = createModelCapabilities(ctx)
  try {
    const first = cache.resolve('p', 'm')
    expect(cache.resolve('p', 'm')).toBe(first)
    await Promise.resolve()
    ctx.emit('llm/models-updated', 'p')
    expect(await first).toBeUndefined()
    expect(await cache.resolve('p', 'm')).toEqual(info('p', 'm'))
    finish({ provider: 'p', id: 'm', name: 'stale' })
    await Promise.resolve()
    expect(cache.read(route)?.name).toBe('m')
    expect(await cache.resolve('a:b', 'c')).toEqual(info('a:b', 'c'))
    expect(await cache.resolve('a', 'b:c')).toEqual(info('a', 'b:c'))
    expect(resolveModelInfo).toHaveBeenCalledTimes(4)
    ctx.emit('llm/adapters-updated')
    expect(cache.read(route)).toBeUndefined()
  } finally { cache.dispose() }
})

it('bounds hung requests, backs off repeated probes, and restores capabilities without a model call', async () => {
  vi.useFakeTimers()
  const ctx = new Context()
  const resolveModelInfo = vi.fn().mockImplementationOnce(() => new Promise(() => {}))
    .mockRejectedValueOnce(new Error('private response')).mockResolvedValue(info('p', 'm'))
  ctx.provide('llm', { resolveModelInfo } as never)
  const cache = createModelCapabilities(ctx)
  try {
    const first = cache.resolve('p', 'm')
    await vi.advanceTimersByTimeAsync(2500)
    expect(await first).toBeUndefined()
    expect(resolveModelInfo.mock.calls[0][2].aborted).toBe(true)
    expect(await cache.resolve('p', 'm')).toBeUndefined()
    expect(resolveModelInfo).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1000)
    expect(await cache.resolve('p', 'm')).toBeUndefined()
    await vi.advanceTimersByTimeAsync(1999)
    expect(await cache.resolve('p', 'm')).toBeUndefined()
    expect(resolveModelInfo).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(1)
    expect(await cache.resolve('p', 'm')).toEqual(info('p', 'm'))
    expect(cache.stats()).toMatchObject({ known: 1, vision: 1, restoredLookups: 1, failed: 0 })
    expect(vi.getTimerCount()).toBe(0)
  } finally { cache.dispose() }
})

it('paces only the limited provider/model and leaves retry and billing to the SDK', async () => {
  vi.useFakeTimers()
  const ctx = new Context()
  ctx.provide('llm', { resolveModelInfo: info } as never)
  const dispose = installContextBudgetService(ctx)
  const dispatched = vi.fn()
  const stream = async (model: string, limited = false) => {
    const request = Object.freeze({ ...route, model, signal: new AbortController().signal, messages: [] })
    const gen = ctx.bail('llm/stream' as never, request as never, async function* () {
      dispatched(model)
      yield { type: 'finish', reason: limited
        ? { kind: 'error', failure: { code: 'RATE_LIMIT', providerRetryAfterMs: 300 } }
        : { kind: 'stop' } }
    }) as AsyncIterable<unknown>
    for await (const _ of gen) { /* consume the stream */ }
  }
  try {
    await stream('m', true)
    const retry = stream('m')
    await stream('other')
    await vi.advanceTimersByTimeAsync(299)
    expect(dispatched.mock.calls).toEqual([['m'], ['other']])
    await vi.advanceTimersByTimeAsync(1)
    await retry
    expect(dispatched.mock.calls).toEqual([['m'], ['other'], ['m']])
  } finally { dispose() }
})

it('minifies only original JSON, respects redactions and lets the model read again after compaction', async () => {
  const ctx = new Context()
  const dispose = installLoopGuard(ctx)
  try {
    const session = { id: 's' }
    const args = { files: [{ path: 'file', offset: 1, limit: 100 }] }
    const value = { items: Array.from({ length: 16 }, (_, n) => ({ path: 'p', line: n, text: ' a  b\n c ' })) }
    const raw = JSON.stringify(value, null, 2)
    const run = async (callId: string, text: string) => {
      const exec = { name: 'fast_read_files', arguments: args, agent: { session }, callId }
      const pre = await ctx.bail('tools/pre-execute' as never, exec as never, async () => ({ kind: 'allow' })) as { kind: string }
      if (pre.kind === 'deny') return pre
      return ctx.bail('tools/post-execute' as never, exec as never, {
        isError: false, value, content: [{ type: 'text', text }],
      } as never, async () => ({ kind: 'accept' }))
    }
    const compact = await run('a', raw) as { content: { text: string }[] }
    expect(JSON.parse(compact.content[0].text)).toEqual(value)
    expect(await run('b', raw.replace(' a  b', '[redacted]'))).toEqual({ kind: 'accept' })
    expect(await run('c', raw)).toMatchObject({ kind: 'deny' })
    ctx.emit('session/event', session as never, { type: 'user/message', surfaceOp: { op: 'replace' } } as never)
    expect(await run('d', raw)).toMatchObject({ kind: 'accept' })
    const guard = ctx.get('loopGuard', false) as LoopGuardService
    expect(guard.stats()).toMatchObject({ compactedResults: 2, removedBytes: 2 * (raw.length - JSON.stringify(value).length) })
  } finally { dispose() }
})
