import { expect, it, vi } from 'vitest'
import { apply } from '../src/index.ts'
import { conductCouncil } from '../src/core/conduct.ts'
import {
  makeCouncilModel, selectCouncilRoutes, type CommandInvocation, type CommandResult, type Context,
} from '../src/host/sdk-adapter.ts'

const route = { provider: 'fixture-a', model: 'model-a' }

function councilHost() {
  const listeners = new Set<(ref: string) => void>()
  const dispose: (() => void)[] = []
  const records: unknown[] = []
  type Handler = (invocation: CommandInvocation) => Promise<CommandResult>
  let handler: Handler
  const ctx = {
    commands: { register(command: { handler: Handler }) { handler = command.handler } },
    get: () => ({ record: (sample: unknown) => records.push(sample) }),
    effect(run: () => (() => void) | undefined) {
      const cleanup = run()
      if (cleanup) dispose.push(cleanup)
    },
    on(name: string, listener: (ref: string) => void) {
      expect(name).toBe('credentials/reference-updated')
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
  apply(ctx as unknown as Context)
  const run = (rawInput: string, llm: unknown, id = 'session') => handler({
    commandId: 'fixture', rawInput, signal: new AbortController().signal,
    agent: { session: { id }, model: { current: () => route }, ctx: { llm } },
  } as unknown as CommandInvocation)
  const update = (ref = 'PROJECT_RELAY_API_KEY') => listeners.forEach(listener => listener(ref))
  return { run, update, listeners, records, unload: () => dispose.forEach(cleanup => cleanup()) }
}

it('stops the old council before sending its proposal to another relay account', async () => {
  const host = councilHost()
  const input = 'quick --models project-relay/m -- Question'
  let account = 1
  const sent: number[] = []
  const llm = {
    listProviders: () => [{ id: 'project-relay' }],
    async *stream() {
      sent.push(account)
      yield { type: 'text-delta', text: 'Proposal' }
      yield { type: 'usage', usage: { inputTokens: 11, outputTokens: 3 } }
      yield { type: 'finish', reason: { kind: 'stop' } }
      if (account === 1) {
        account++
        host.update()
      } else host.update('ANOTHER_REFERENCE')
    },
  }
  const first = await host.run(input, llm)
  expect(sent).toEqual([1])
  expect(first).toMatchObject({ kind: 'error', text: 'Council cancelled.' })
  expect(host.records).toHaveLength(1)
  expect(host.listeners.size).toBe(0)
  expect(await host.run(input, llm)).toMatchObject({ kind: 'success' })
  expect(sent).toEqual([1, 2, 2])
  expect(host.listeners.size).toBe(0)
})

it.each(['rotation', 'unload'])('cancels both active seats and removes the one command listener on %s', async action => {
  const host = councilHost()
  const ready = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const signals: AbortSignal[] = []
  const llm = {
    listProviders: () => [route, { provider: 'project-relay' }].map(({ provider: id }) => ({ id })),
    async *stream({ signal }: { signal: AbortSignal }) {
      signals.push(signal)
      yield { type: 'usage', usage: { inputTokens: 3, outputTokens: 2 } }
      if (signals.length === 2) ready.resolve()
      await release.promise
      yield { type: 'text-delta', text: 'Too late' }
    },
  }
  try {
    const affected = host.run('deep --models project-relay/m,fixture-a/model-a -- Question', llm)
    await ready.promise
    expect(host.listeners.size).toBe(1)
    if (action === 'unload') host.unload()
    else {
      const unaffected = await host.run('quick --models fixture-a/model-a -- Independent', {
        ...llm,
        async *stream() {
          host.update()
          yield { type: 'text-delta', text: 'Answer' }
          yield { type: 'finish', reason: { kind: 'stop' } }
        },
      }, 'unrelated-session')
      expect(unaffected.kind).toBe('success')
    }
    expect(await affected).toMatchObject({ kind: 'error', text: 'Council cancelled.' })
    expect(signals.map(signal => signal.aborted)).toEqual([true, true])
    expect(host.records).toHaveLength(2)
    expect(host.listeners.size).toBe(0)
  } finally {
    release.resolve()
  }
})

it('only cancels discovery after rotation when the relay gets a seat', async () => {
  const host = councilHost()
  const stream = vi.fn(async function* () {
    yield { type: 'text-delta', text: 'Answer' }
    yield { type: 'finish', reason: { kind: 'stop' } }
  })
  const llm = {
    listProviders: () => [{ id: route.provider }, { id: 'fixture-b' }, { id: 'project-relay' }],
    async listModels(provider: string) {
      if (provider === 'project-relay') host.update()
      return [{ id: 'fixture-model' }]
    },
    stream,
  }
  expect(await host.run('quick Question', llm)).toMatchObject({ kind: 'error', text: 'Council cancelled.' })
  expect(stream).not.toHaveBeenCalled()
  expect(await host.run('debate Question', llm)).toMatchObject({ kind: 'success' })
  expect(stream).toHaveBeenCalledTimes(5)
  expect(host.listeners.size).toBe(0)
})

it('records a late receipt once even when iterator cleanup stalls after cancellation', async () => {
  const receipt = Promise.withResolvers<void>()
  const closing = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const usage = { inputTokens: 10, outputTokens: 4 }
  const records: unknown[] = []
  async function* stream() {
    try {
      await receipt.promise
      yield { type: 'usage', usage }
      yield { type: 'text-delta', text: 'Too late' }
    } finally {
      closing.resolve()
      await release.promise
    }
  }
  const invocation = {
    commandId: 'late',
    agent: { session: { id: 'isolated' }, model: { current: () => route }, ctx: { llm: { stream } } },
  } as unknown as CommandInvocation
  const ctx = { get: () => ({ record: (sample: unknown) => records.push(sample) }) } as unknown as Context
  const controller = new AbortController()
  const answer = makeCouncilModel(ctx, invocation)({ route, phase: 'answer', role: 'member',
    system: 'Purpose', input: 'Question', signal: controller.signal, maxTokens: 80 })
  controller.abort()
  receipt.resolve()
  try {
    await closing.promise
    expect(records).toEqual([{ ...usage, model: route.model, dedupeKey: 'isolated:council:late:0' }])
  } finally {
    release.resolve()
    await expect(answer).rejects.toMatchObject({ name: 'AbortError' })
  }
  expect(records).toHaveLength(1)
})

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
