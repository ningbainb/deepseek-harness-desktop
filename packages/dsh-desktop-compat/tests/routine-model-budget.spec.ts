import { afterEach, expect, it, vi } from 'vitest'
import { installRoutineModelBudgetGate } from '../src/routine-model-budget.ts'
import type { RoutineModelBudget } from '../src/task-scheduler-contract.ts'
import { Context, LlmAdapter, LlmRuntime, SessionId, type GenerateOptions, type StreamChunk, type TokenUsage } from './session-sdk-fixture.ts'

const routineSession = SessionId('routine-session')
const ordinarySession = SessionId('routine-session-related')
const completed = { type: 'finish', reason: { kind: 'stop' } } satisfies StreamChunk
const exactUsage = {
  inputTokens: 7, outputTokens: 9, totalTokens: 31, cacheReadTokens: 11, cacheWriteTokens: 4, reasoningTokens: 5,
} satisfies TokenUsage
const providerFailure = { code: 'FIXTURE_ERROR', message: 'Fixture provider failed.' }

let ctx: Context | undefined
afterEach(async () => {
  await ctx?.fiber.dispose()
  ctx = undefined
})

async function fixture(
  adapterStream: () => AsyncIterable<StreamChunk> = async function* () { yield completed },
  middleware?: (ctx: Context) => void,
) {
  const root = new Context()
  ctx = root
  await root.plugin(LlmRuntime)
  const adapterDispatch = vi.fn((_request: GenerateOptions) => adapterStream())
  class FixtureAdapter extends LlmAdapter {
    providerInfo(provider: string) { return { id: provider, name: provider } }
    stream(request: GenerateOptions) { return adapterDispatch(request) }
  }
  root.llm.registerAdapter(['fixture-provider'], new FixtureAdapter())
  const admit = vi.fn<RoutineModelBudget['admit']>(async () => 'admitted')
  const settle = vi.fn<RoutineModelBudget['settle']>(async () => {})
  const resolve = vi.fn((owner: string): RoutineModelBudget | undefined => owner === 'desktop-owner' ? { admit, settle } : undefined)
  let track!: ReturnType<typeof installRoutineModelBudgetGate>
  await root.plugin((gateCtx: Context) => { track = installRoutineModelBudgetGate(gateCtx, resolve) })
  middleware?.(root)
  function stream(sessionId?: GenerateOptions['sessionId'], signal?: AbortSignal) {
    return root.llm.stream({ provider: 'fixture-provider', model: 'fixture-model', messages: [], sessionId, signal })
  }
  async function collect(sessionId?: GenerateOptions['sessionId'], signal?: AbortSignal) {
    const chunks: StreamChunk[] = []
    for await (const chunk of stream(sessionId, signal)) chunks.push(chunk)
    return chunks
  }
  return { track, admit, settle, resolve, adapterDispatch, stream, collect }
}

it('charges only the exact tracked session until its registration is released', async () => {
  const { track, admit, settle, adapterDispatch, collect } = await fixture()
  const release = track('desktop-owner', routineSession, 'slot-key')
  expect(release).toBeTypeOf('function')
  expect(track('desktop-owner', routineSession, 'other-slot')).toBeUndefined()
  expect(await collect(ordinarySession)).toEqual([completed])
  expect(await collect()).toEqual([completed])
  expect(admit).not.toHaveBeenCalled()

  expect(await collect(routineSession)).toEqual([completed])
  const [attempt] = admit.mock.calls[0]!
  expect(attempt).toEqual({ id: expect.any(String), executionKey: 'slot-key', sessionId: 'routine-session', provider: 'fixture-provider', model: 'fixture-model' })
  expect(settle).toHaveBeenCalledExactlyOnceWith({ id: attempt.id, outcome: 'completed' })

  release!()
  expect(await collect(routineSession)).toEqual([completed])
  expect(admit).toHaveBeenCalledTimes(1)
  expect(adapterDispatch).toHaveBeenCalledTimes(4)
})

it('awaits durable admission and stops an exhausted stream before invoking the adapter', async () => {
  const { track, admit, settle, adapterDispatch, collect } = await fixture()
  track('desktop-owner', routineSession, 'slot-key')
  const pending = Promise.withResolvers<Awaited<ReturnType<RoutineModelBudget['admit']>>>()
  const admissionStarted = Promise.withResolvers<void>()
  admit.mockImplementationOnce(() => {
    admissionStarted.resolve()
    return pending.promise
  })
  const result = collect(routineSession)
  await admissionStarted.promise
  expect(adapterDispatch).not.toHaveBeenCalled()
  pending.resolve('exhausted')
  expect(await result).toEqual([{
    type: 'finish', reason: { kind: 'error', failure: {
      code: 'PERSONAL_ROUTINE_REQUEST_ALLOWANCE_EXHAUSTED', message: expect.any(String),
    } },
  }])
  expect(adapterDispatch).not.toHaveBeenCalled()
  expect(settle).not.toHaveBeenCalled()
})

it.each(['revoked', 'rejected'] as const)('stops before generation when the accounting service is %s', async failure => {
  const { track, admit, resolve, settle, adapterDispatch, collect } = await fixture()
  track('desktop-owner', routineSession, 'slot-key')
  if (failure === 'revoked') resolve.mockReturnValueOnce(undefined)
  else admit.mockRejectedValueOnce(new Error('private storage detail'))

  expect(await collect(routineSession)).toEqual([{
    type: 'finish', reason: { kind: 'error', failure: {
      code: 'PERSONAL_ROUTINE_REQUEST_ALLOWANCE_UNAVAILABLE', message: 'Personal routine model request accounting is unavailable.',
    } },
  }])
  expect(adapterDispatch).not.toHaveBeenCalled()
  expect(settle).not.toHaveBeenCalled()
})

it('skips the adapter when an admitted request is cancelled while admission is pending', async () => {
  const { track, admit, settle, adapterDispatch, collect } = await fixture()
  track('desktop-owner', routineSession, 'slot-key')
  const controller = new AbortController()
  admit.mockImplementationOnce(async () => { controller.abort(); return 'admitted' })

  expect(await collect(routineSession, controller.signal)).toEqual([{
    type: 'finish', reason: { kind: 'aborted', failure: expect.objectContaining({ code: 'ABORTED' }) },
  }])
  expect(adapterDispatch).not.toHaveBeenCalled()
  expect(settle).toHaveBeenCalledExactlyOnceWith({ id: admit.mock.calls[0]![0].id, outcome: 'cancelled' })
})

it('checks the live owner again after admitting a request and before calling the adapter', async () => {
  const { track, admit, resolve, settle, adapterDispatch, collect } = await fixture()
  track('desktop-owner', routineSession, 'slot-key')
  const started = Promise.withResolvers<void>()
  const admission = Promise.withResolvers<Awaited<ReturnType<RoutineModelBudget['admit']>>>()
  admit.mockImplementationOnce(() => {
    started.resolve()
    return admission.promise
  })

  const result = collect(routineSession)
  await started.promise
  resolve.mockReturnValue(undefined)
  admission.resolve('admitted')

  expect(await result).toEqual([{
    type: 'finish', reason: { kind: 'error', failure: expect.objectContaining({ code: 'PERSONAL_ROUTINE_REQUEST_ALLOWANCE_UNAVAILABLE' }) },
  }])
  expect(adapterDispatch).not.toHaveBeenCalled()
  expect(settle).toHaveBeenCalledExactlyOnceWith({ id: admit.mock.calls[0]![0].id, outcome: 'cancelled' })
})

it.each([
  [{ kind: 'stop' }, 'completed'],
  [{ kind: 'max-tokens' }, 'truncated'],
  [{ kind: 'error', failure: providerFailure }, 'failed'],
  [{ kind: 'aborted', failure: providerFailure }, 'cancelled'],
] as const)('settles exact SDK counters once for a %j finish', async (reason, outcome) => {
  const chunks: StreamChunk[] = [
    { type: 'usage', usage: { inputTokens: 7, outputTokens: 2 } },
    { type: 'usage', usage: exactUsage },
    { type: 'finish', reason },
  ]
  const { track, admit, settle, collect } = await fixture(async function* () { yield* chunks })
  track('desktop-owner', routineSession, 'slot-key')
  expect(await collect(routineSession)).toEqual(chunks)
  expect(settle).toHaveBeenCalledExactlyOnceWith({ id: admit.mock.calls[0]![0].id, outcome, usage: exactUsage })
})

it('preserves usage already received when the SDK consumer closes the stream', async () => {
  const usage: StreamChunk = { type: 'usage', usage: exactUsage }
  const { track, admit, settle, stream } = await fixture(async function* () { yield usage; yield completed })
  track('desktop-owner', routineSession, 'slot-key')
  const iterator = stream(routineSession)[Symbol.asyncIterator]()
  expect(await iterator.next()).toEqual({ done: false, value: usage })
  await iterator.return!()
  expect(settle).toHaveBeenCalledExactlyOnceWith({ id: admit.mock.calls[0]![0].id, outcome: 'cancelled', usage: exactUsage })
})

it('awaits settlement before exposing the terminal SDK event', async () => {
  const { track, settle, stream } = await fixture()
  track('desktop-owner', routineSession, 'slot-key')
  const pending = Promise.withResolvers<void>()
  const settlementStarted = Promise.withResolvers<void>()
  settle.mockImplementationOnce(() => {
    settlementStarted.resolve()
    return pending.promise
  })
  const iterator = stream(routineSession)[Symbol.asyncIterator]()
  const onTerminal = vi.fn()
  const next = iterator.next().then(onTerminal)
  await settlementStarted.promise
  expect(onTerminal).not.toHaveBeenCalled()
  pending.resolve()
  await next
  expect(onTerminal).toHaveBeenCalledExactlyOnceWith({ done: false, value: completed })
  await iterator.return!()
})

it('accounts separately for a retry and preserves unknown usage if the first attempt failed without a receipt', async () => {
  let attempts = 0
  const { track, admit, settle, adapterDispatch, collect } = await fixture(async function* () {
    if (++attempts === 1) throw new Error('Fixture connection closed.')
    yield completed
  })
  track('desktop-owner', routineSession, 'slot-key')
  expect(await collect(routineSession)).toEqual([{ type: 'finish', reason: { kind: 'error', failure: expect.any(Object) } }])
  expect(adapterDispatch).toHaveBeenCalledTimes(1)
  expect(await collect(routineSession)).toEqual([completed])
  const [[first], [second]] = admit.mock.calls
  expect(first!.id).not.toBe(second!.id)
  expect(settle.mock.calls).toEqual([
    [{ id: first!.id, outcome: 'failed' }],
    [{ id: second!.id, outcome: 'completed' }],
  ])
})

it('recovers the same admission identity after a restart and leaves an already counted attempt undispatched', async () => {
  const { track, admit, settle, adapterDispatch, collect } = await fixture()
  const admittedIds = new Set<string>()
  admit.mockImplementation(async ({ id }) => {
    if (admittedIds.has(id)) return 'unavailable'
    admittedIds.add(id)
    return 'admitted'
  })
  const release = track('desktop-owner', routineSession, 'slot-key')!
  expect(await collect(routineSession)).toEqual([completed])
  release()

  track('desktop-owner', routineSession, 'slot-key')
  expect(await collect(routineSession)).toEqual([{
    type: 'finish', reason: { kind: 'error', failure: expect.objectContaining({ code: 'PERSONAL_ROUTINE_REQUEST_ALLOWANCE_UNAVAILABLE' }) },
  }])
  expect(admit.mock.calls[1]![0].id).toBe(admit.mock.calls[0]![0].id)
  expect(adapterDispatch).toHaveBeenCalledTimes(1)
  expect(settle).toHaveBeenCalledTimes(1)
})

it('charges one request when earlier middleware projects the request into a detached stream', async () => {
  const { track, admit, adapterDispatch, collect } = await fixture(undefined, root => {
    root.on('llm/stream', async function* (request, next) {
      if (request.system === undefined) yield* this.stream({ ...request, system: 'Projected by policy' })
      else yield* next()
    }, { prepend: true })
  })
  track('desktop-owner', routineSession, 'slot-key')

  expect(await collect(routineSession)).toEqual([completed])
  expect(admit).toHaveBeenCalledTimes(1)
  expect(adapterDispatch).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ system: 'Projected by policy' }))
})
