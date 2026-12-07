import { afterEach, expect, it, vi } from 'vitest'
import { installTaskRunModelMetering } from '../src/routine-model-budget.ts'
import type { RequestTariffSource, TaskRunModelMeter, TaskRunModelSource } from '../src/task-run-model-meter.ts'
import {
  Context, LlmAdapter, LlmRuntime, Session, SessionId, buildSessionHeader, createUserMessage, markAgentLoopRequest,
  type Agent, type GenerateOptions, type PreStepDecision, type StreamChunk, type TokenUsage, type UserMessage,
} from './session-sdk-fixture.ts'

const completed = { type: 'finish', reason: { kind: 'stop' } } satisfies StreamChunk
const exactUsage = { inputTokens: 7, outputTokens: 9, totalTokens: 31, cacheReadTokens: 11, cacheWriteTokens: 4, reasoningTokens: 5 } satisfies TokenUsage
const prompt = 'Run the saved task'
const rpcId = 'persisted-task-execution'
const tariff = { currency: 'CNY' }

function user(options: { id?: string; text?: string; principal?: object } = {}) {
  const { id = rpcId, text = prompt, principal } = options
  return createUserMessage({
    source: { kind: 'user', rpcId: id, ...(principal === undefined ? {} : { principal }) } as UserMessage['source'],
    content: [{ type: 'text', text }],
  })
}

let ctx: Context | undefined
afterEach(async () => {
  await ctx?.fiber.dispose()
  ctx = undefined
})

async function fixture() {
  const root = new Context()
  ctx = root
  const runtime = new LlmRuntime(root)
  const agents = new Map<Agent['id'], Agent>()
  root.provide('agents', { get: (id: Agent['id']) => agents.get(id) } as Context['agents'])
  const adapterDispatch = vi.fn<(_request: GenerateOptions) => AsyncIterable<StreamChunk>>(async function* () { yield completed })
  class FixtureAdapter extends LlmAdapter {
    providerInfo(provider: string) { return { id: provider, name: provider } }
    stream(request: GenerateOptions) { return adapterDispatch(request) }
  }
  runtime.registerAdapter(['fixture-provider', 'alternate-provider'], new FixtureAdapter())
  const admit = vi.fn<TaskRunModelMeter['admit']>(async () => true)
  const settle = vi.fn<TaskRunModelMeter['settle']>(async () => {})
  const resolve = vi.fn<TaskRunModelSource>(input => input.sessionId === 'task-session' && input.rpcId === rpcId && input.prompt === prompt
    ? { admit, settle } : undefined)
  const resolveTariff = vi.fn<RequestTariffSource>(() => tariff)
  await root.plugin((scope: Context) => installTaskRunModelMetering(scope, resolve, resolveTariff))

  function agent(id: string, parent?: Agent) {
    const sessionId = SessionId(id)
    const header = buildSessionHeader(sessionId, parent && { origin: 'subagent', parentSession: parent.id, delegationDepth: 1 })
    const session = Session.create(sessionId, undefined, header)
    const registered = { id: sessionId, session } as Agent
    agents.set(sessionId, registered)
    return registered
  }

  function step(
    active: Agent, signal: AbortSignal, proposed: UserMessage[], options: { turn?: number; step?: number; decision?: PreStepDecision } = {},
  ) {
    const payload = { agent: active, messages: proposed, signal, turn: options.turn ?? 1, step: options.step ?? 1,
      modelSelection: { provider: 'fixture-provider', model: 'fixture-model' } }
    return root.waterfall('agent/pre-step', payload, async () => options.decision ?? { kind: 'enter', messages: proposed })
  }

  function end(active: Agent, turn: number) {
    root.emit('session/event', active.session, { type: 'turn/end', data: { turn, reason: { kind: 'completed' } } } as never)
  }

  function stream(
    session: Agent, signal: AbortSignal, options: Partial<GenerateOptions<string>> & { mark?: boolean } = {},
  ) {
    const { mark = true, ...overrides } = options
    const request = { provider: 'fixture-provider', model: 'fixture-model', messages: [], sessionId: session.id, signal,
      ...overrides } as GenerateOptions
    return runtime.stream(mark ? markAgentLoopRequest(request) : request)
  }

  async function collect(...args: Parameters<typeof stream>) {
    const chunks: StreamChunk[] = []
    for await (const chunk of stream(...args)) chunks.push(chunk)
    return chunks
  }

  return { root, agent, step, end, stream, collect, admit, settle, resolve, resolveTariff, adapterDispatch }
}

it('uses the exact admitted RPC and holds dispatch and the terminal frame for durable accounting', async () => {
  const { agent, step, stream, admit, settle, resolve, resolveTariff, adapterDispatch } = await fixture()
  const task = agent('task-session')
  const signal = new AbortController().signal
  const input = user()
  const projected = { ...input, content: [{ type: 'text' as const, text: prompt }] }
  await step(task, signal, [input], { decision: { kind: 'enter', messages: [projected] } })
  expect(resolve).toHaveBeenCalledExactlyOnceWith({ sessionId: task.id, rpcId, messageId: input.id, prompt })

  const admissionStarted = Promise.withResolvers<void>()
  const admission = Promise.withResolvers<boolean>()
  const settlementStarted = Promise.withResolvers<void>()
  const settlement = Promise.withResolvers<void>()
  admit.mockImplementationOnce(() => { admissionStarted.resolve(); return admission.promise })
  settle.mockImplementationOnce(() => { settlementStarted.resolve(); return settlement.promise })
  const iterator = stream(task, signal)[Symbol.asyncIterator]()
  const onTerminal = vi.fn()
  const pending = iterator.next().then(onTerminal)
  await admissionStarted.promise
  expect(adapterDispatch).not.toHaveBeenCalled()
  admission.resolve(true)
  await settlementStarted.promise
  expect(adapterDispatch).toHaveBeenCalledTimes(1)
  expect(onTerminal).not.toHaveBeenCalled()
  settlement.resolve()
  await pending
  expect(onTerminal).toHaveBeenCalledExactlyOnceWith({ done: false, value: completed })
  await iterator.return!()

  expect(resolveTariff).toHaveBeenCalledExactlyOnceWith('fixture-provider', 'fixture-model')
  const [attempt] = admit.mock.calls[0]!
  expect(attempt).toEqual({ id: expect.any(String), provider: 'fixture-provider', model: 'fixture-model', tariff })
  expect(settle).toHaveBeenCalledExactlyOnceWith({ id: attempt.id, outcome: 'completed' })
})

it('excludes unadmitted, batched, amended, remote and delegated input', async () => {
  const { agent, step, collect, admit, resolve, adapterDispatch } = await fixture()
  const task = agent('task-session')
  const child = agent('worker-session', task)
  const input = user()
  const manual = user({ id: 'ordinary-user-message' })
  const remote = user({ principal: { origin: 'remote' } })
  const amended = { ...input, source: { kind: 'user' as const, rpcId: 'a-different-rpc' } }
  const multipart = { ...input, content: [...input.content, { type: 'text' as const, text: 'extra' }] }
  const cases: Array<[Agent, UserMessage[], PreStepDecision]> = [
    [task, [input], { kind: 'reject' }],
    [task, [input], { kind: 'enter', messages: [manual] }],
    [task, [input, manual], { kind: 'enter', messages: [input, manual] }],
    [task, [input], { kind: 'enter', messages: [amended] }],
    [task, [multipart], { kind: 'enter', messages: [multipart] }],
    [task, [remote], { kind: 'enter', messages: [remote] }],
    [child, [input], { kind: 'enter', messages: [input] }],
  ]
  for (const [active, messages, decision] of cases) {
    const signal = new AbortController().signal
    await step(active, signal, messages, { decision })
    expect(await collect(active, signal)).toEqual([completed])
  }
  expect(resolve).not.toHaveBeenCalled()
  expect(admit).not.toHaveBeenCalled()
  expect(adapterDispatch).toHaveBeenCalledTimes(cases.length)
})

it('retains attempts across steps on the same turn and excludes unrelated stream traffic', async () => {
  const { agent, step, end, collect, admit, settle, resolve, adapterDispatch } = await fixture()
  const task = agent('task-session')
  const ordinary = agent('unrelated-session')
  const input = user()
  const signal = new AbortController().signal
  await step(task, signal, [input])
  expect(await collect(ordinary, signal)).toEqual([completed])
  expect(await collect(task, signal, { purpose: 'auxiliary-evaluation' })).toEqual([completed])
  expect(await collect(task, signal, { mark: false })).toEqual([completed])
  expect(await collect(task, new AbortController().signal)).toEqual([completed])
  expect(admit).not.toHaveBeenCalled()

  expect(await collect(task, signal)).toEqual([completed])
  await step(task, signal, [], { step: 2 })
  expect(await collect(task, signal, { provider: 'alternate-provider', model: 'alternate-model' })).toEqual([completed])
  const [first, second] = admit.mock.calls.map(([attempt]) => attempt)
  expect(first!.id).not.toBe(second!.id)
  expect(second).toMatchObject({ provider: 'alternate-provider', model: 'alternate-model' })
  expect(settle.mock.calls).toEqual([[{ id: first!.id, outcome: 'completed' }], [{ id: second!.id, outcome: 'completed' }]])
  expect(resolve).toHaveBeenCalledTimes(1)

  end(task, 1)
  expect(await collect(task, signal)).toEqual([completed])
  const laterSignal = new AbortController().signal
  await step(task, laterSignal, [user({ id: 'manual-follow-up' })], { turn: 2 })
  expect(await collect(task, laterSignal)).toEqual([completed])
  expect(admit).toHaveBeenCalledTimes(2)
  expect(adapterDispatch).toHaveBeenCalledTimes(8)
})

it('does not attribute a subsequent step with another direct user message to the original turn', async () => {
  const { agent, step, collect, admit } = await fixture()
  const task = agent('task-session')
  const signal = new AbortController().signal
  await step(task, signal, [user()])
  expect(await collect(task, signal)).toEqual([completed])
  await step(task, signal, [user({ id: 'steering-input' })], { step: 2 })
  expect(await collect(task, signal)).toEqual([completed])
  await step(task, signal, [], { step: 3 })
  expect(await collect(task, signal)).toEqual([completed])
  expect(admit).toHaveBeenCalledTimes(1)
})

it('counts the projected provider request once using metadata preserved across outbound policy', async () => {
  const { root, agent, step, collect, admit, settle, adapterDispatch } = await fixture()
  root.on('llm/stream', async function* (request, next) {
    if (request.system === undefined) {
      const messages = request.messages.map(message => ({ ...message, content: [{ type: 'text' as const, text: 'Redacted input' }] })) as GenerateOptions['messages']
      yield* this.stream({ ...request, messages, system: 'Projected by policy' })
    } else yield* next()
  }, { prepend: true })
  const task = agent('task-session')
  const input = user()
  const signal = new AbortController().signal
  await step(task, signal, [input])
  expect(await collect(task, signal, { messages: [input] })).toEqual([completed])
  expect(admit).toHaveBeenCalledTimes(1)
  expect(settle).toHaveBeenCalledTimes(1)
  expect(adapterDispatch).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ system: 'Projected by policy' }))
})

it('lets the provider run when resolving, pricing, admitting or settling the meter fails', async () => {
  const { agent, step, collect, admit, settle, resolve, resolveTariff, adapterDispatch } = await fixture()
  const task = agent('task-session')
  const input = user()
  const signal = new AbortController().signal
  resolve.mockImplementationOnce(() => { throw new Error('private lookup detail') })
  await step(task, signal, [input])
  expect(await collect(task, signal)).toEqual([completed])
  expect(admit).not.toHaveBeenCalled()

  const nextSignal = new AbortController().signal
  await step(task, nextSignal, [input], { turn: 2 })
  resolveTariff.mockImplementationOnce(() => { throw new Error('private tariff detail') })
  settle.mockRejectedValueOnce(new Error('private settlement detail'))
  expect(await collect(task, nextSignal)).toEqual([completed])
  expect(admit.mock.calls[0]![0]).not.toHaveProperty('tariff')
  admit.mockResolvedValueOnce(false).mockRejectedValueOnce(new Error('private admission detail'))
  expect(await collect(task, nextSignal)).toEqual([completed])
  expect(await collect(task, nextSignal)).toEqual([completed])
  expect(admit).toHaveBeenCalledTimes(3)
  expect(settle).toHaveBeenCalledTimes(1)
  expect(adapterDispatch).toHaveBeenCalledTimes(4)
})

it('preserves real usage if a subsequent counter is empty and abort sheds the terminal frame', async () => {
  const { agent, step, collect, admit, settle, adapterDispatch } = await fixture()
  const task = agent('task-session')
  const controller = new AbortController()
  await step(task, controller.signal, [user()])
  adapterDispatch.mockImplementationOnce(async function* () {
    const receipt = { ...exactUsage, hidden: 'private provider metadata' }
    yield { type: 'usage', usage: receipt }
    yield { type: 'usage', usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 } }
    controller.abort()
  })
  expect(await collect(task, controller.signal)).toHaveLength(2)
  expect(settle).toHaveBeenCalledExactlyOnceWith({ id: admit.mock.calls[0]![0].id, outcome: 'cancelled', usage: exactUsage })
})

it('keeps malformed or missing usage unknown and accounts for a retry after a provider error', async () => {
  const { agent, step, collect, admit, settle, adapterDispatch } = await fixture()
  const task = agent('task-session')
  const signal = new AbortController().signal
  await step(task, signal, [user()])
  adapterDispatch.mockImplementationOnce(async function* () {
    yield { type: 'usage', usage: { ...exactUsage, cacheReadTokens: -1 } }
    throw new Error('Fixture connection closed')
  })
  expect(await collect(task, signal)).toEqual([
    { type: 'usage', usage: { ...exactUsage, cacheReadTokens: -1 } },
    { type: 'finish', reason: { kind: 'error', failure: expect.any(Object) } },
  ])
  adapterDispatch.mockImplementationOnce(async function* () {
    yield { type: 'usage', usage: exactUsage }
  })
  expect(await collect(task, signal)).toEqual([{ type: 'usage', usage: exactUsage }])
  const [first, second] = admit.mock.calls.map(([attempt]) => attempt)
  expect(first!.id).not.toBe(second!.id)
  expect(settle.mock.calls).toEqual([[{ id: first!.id, outcome: 'failed' }], [{ id: second!.id, outcome: 'failed', usage: exactUsage }]])
})
