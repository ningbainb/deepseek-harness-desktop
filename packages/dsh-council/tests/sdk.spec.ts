import { expect, it, vi } from 'vitest'
import { conductCouncil } from '../src/core/conduct.ts'
import {
  makeCouncilModel, selectCouncilRoutes, type CommandInvocation, type Context,
} from '../src/host/sdk-adapter.ts'

const route = { provider: 'fixture-a', model: 'model-a' }

it('records the measured usage once at timeout even if the adapter ignores cancellation', async () => {
  const release = Promise.withResolvers<void>()
  const records: unknown[] = []
  const usage = { inputTokens: 15, outputTokens: 4, cacheReadTokens: 3 }
  const stream = vi.fn(async function* () {
    yield { type: 'usage', usage }
    yield { type: 'usage', usage: { inputTokens: 0, outputTokens: 0 } }
    await release.promise
    yield { type: 'text-delta', text: 'Late answer' }
    yield { type: 'finish', reason: { kind: 'stop' } }
  })
  const invocation = {
    commandId: 'timed-out',
    agent: { session: { id: 'isolated' }, model: { current: () => route }, ctx: { llm: { stream } } },
  } as unknown as CommandInvocation
  const ctx = { get: () => ({ record: (sample: unknown) => records.push(sample) }) } as unknown as Context
  const call = makeCouncilModel(ctx, invocation)
  const completed = Promise.withResolvers<void>()
  vi.useFakeTimers()
  try {
    const answer = conductCouncil({ mode: 'quick', question: 'Compare' }, [route],
      request => call(request).finally(completed.resolve), new AbortController().signal, 25)
    await vi.advanceTimersByTimeAsync(25)
    expect(await answer).toBeUndefined()
    expect(stream).toHaveBeenCalledOnce()
    expect(records).toEqual([{ ...usage, model: route.model, dedupeKey: 'isolated:council:timed-out:0' }])
  } finally {
    release.resolve()
    await completed.promise
    vi.useRealTimers()
  }
  expect(records).toHaveLength(1)
})

it('uses the scoped official model stream with session policy and records provider usage once', async () => {
  const replies: unknown[] = []
  const records: unknown[] = []
  const invocation = {
    commandId: 'command-fixture',
    agent: {
      session: { id: 'session-fixture' },
      model: { current: () => ({ ...route, reasoningEffort: 'high' }) },
      ctx: { llm: {
        async *stream(request: unknown) {
          replies.push(request)
          yield { type: 'text-delta', text: 'Answer' }
          yield { type: 'usage', usage: { inputTokens: 4, outputTokens: 7, cacheReadTokens: 3, cacheWriteTokens: 0 } }
          yield { type: 'finish', reason: { kind: 'stop' } }
        },
      } },
    },
  } as unknown as CommandInvocation
  const ctx = { get: () => ({ record: (sample: unknown) => records.push(sample) }) } as unknown as Context
  const call = makeCouncilModel(ctx, invocation)
  const signal = new AbortController().signal
  await expect(call({ route, phase: 'answer', role: 'member', system: 'Purpose', input: 'Fixture', signal, maxTokens: 80 }))
    .resolves.toBe('Answer')
  expect(replies).toEqual([{
    ...route, sessionId: 'session-fixture', purpose: 'community-council', signal,
    reasoningEffort: 'high', system: 'Purpose', maxTokens: 80, tools: [],
    messages: [{ role: 'user', content: [{ type: 'text', text: 'Fixture' }] }],
  }])
  expect(records).toEqual([{
    model: 'model-a', inputTokens: 4, outputTokens: 7, cacheReadTokens: 3, cacheWriteTokens: 0,
    dedupeKey: 'session-fixture:council:command-fixture:0',
  }])
})

it('takes the active model plus registered text alternatives and ignores dormant routes', async () => {
  const llm = {
    listProviders: () => [{ id: 'fixture-a' }, { id: 'fixture-b' }],
    listModels: async () => [
      { id: 'image-only', inputModalities: ['image'] },
      { id: 'model-b', inputModalities: ['text'] },
    ],
  } as unknown as Parameters<typeof selectCouncilRoutes>[0]
  const input = { mode: 'quick', question: 'How?' } as const
  const signal = new AbortController().signal
  expect(await selectCouncilRoutes(llm, route, input, signal))
    .toEqual([route, { provider: 'fixture-b', model: 'model-b' }])
  expect(await selectCouncilRoutes(llm, route, { ...input, routes: [
    { provider: 'dormant-provider', model: 'model-x' }, route,
  ] }, signal)).toEqual([route])
})
