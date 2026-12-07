import type { Context } from '@deepseek-ai/cordis'
import type { StreamChunk } from '@deepseek-ai/dsh-llm'
import { EventEmitter } from 'node:events'
import { expect, it, vi } from 'vitest'
import { installSkillReleaseProviders, type SkillTrialUseEvidence } from '../src/skill-release-provider.ts'
import { createUserMessage, markAgentLoopRequest, renderSkillContent, type GenerateOptions, type UserMessage } from './session-sdk-fixture.ts'

type ProviderFactory = Parameters<Context['skills']['registerProvider']>[0]
type Provider = ReturnType<ProviderFactory>
type Candidate = Parameters<Provider['get']>[0]

const first = { name: 'check-totals', version: 1, description: 'Review a worksheet', digest: 'a'.repeat(64), revision: 1 }
const second = { ...first, version: 2, digest: 'b'.repeat(64), revision: 2 }

function createFixture({ recordUse = true } = {}) {
  const events = new EventEmitter()
  const controls = { signal: new AbortController().signal, invalidate: vi.fn() }
  const providers: Provider[] = []
  const unregister = vi.fn()
  const registerProvider = vi.fn((factory: ProviderFactory) => { providers.push(factory(controls)); return unregister })
  let occupied = false
  const winner = { name: 'check-totals', provider: 'filesystem' }
  const snapshot = vi.fn(async () => ({ complete: true, skills: occupied ? [winner] : [] }))
  const registry = { registerProvider, snapshot }
  const agentCtx = { inject: (_names: string[], fn: (scoped: { skills: typeof registry }) => () => void) => {
    const remove = fn({ skills: registry })
    return { await: async () => {}, dispose: async () => { remove() } }
  } }
  const agent = { ctx: agentCtx, session: { id: 'owned-session' } }
  const peer = { ctx: agentCtx, session: { id: 'different-session' } }
  const official = { registerProvider: vi.fn(), snapshot }
  const ctx = { skills: official, agents: { list: () => [agent], get: (id: string) => id === agent.session.id ? agent : undefined }, on: events.on.bind(events) } as unknown as Context
  let current: typeof first | undefined = first
  const catalog = vi.fn(async (id: string) => id === agent.session.id ? current ? [current] : [] : undefined)
  const load = vi.fn(async (id: string, ref: Pick<typeof first, 'name' | 'version' | 'digest' | 'revision'>) => id === agent.session.id && current
    && current.name === ref.name && current.version === ref.version && current.digest === ref.digest && current.revision === ref.revision
    ? { skill: current, body: `Write the version ${current.version} answer.` } : undefined)
  const recordTrialUse = vi.fn(async (_id: string, _evidence: SkillTrialUseEvidence) => {})
  let adapter = async function* (_options: GenerateOptions): AsyncIterable<StreamChunk> {
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
  let changed!: () => void
  const unsubscribe = vi.fn()
  const { dispose } = installSkillReleaseProviders(ctx, {
    hasActiveTrial: async id => id === agent.session.id && current !== undefined,
    ...(recordUse ? { recordTrialUse } : {}),
    catalog, load, subscribe: observer => { changed = observer; return unsubscribe },
  })
  const local = providers[0]!

  async function select() {
    const snapshot = await local.list({ cwd: '/worksheet' })
    if (!('candidates' in snapshot)) throw new Error('missing trial catalog')
    return snapshot.candidates[0]!
  }

  async function admit({ candidate, messages, signal, other = [], omit }: {
    candidate: Candidate | Candidate[]; messages: UserMessage[]; signal: AbortSignal; other?: UserMessage[]; omit?: UserMessage
  }) {
    const preStep = events.listeners('agent/pre-step')[0]!
    const decision: { kind: 'enter'; messages: UserMessage[] } = await preStep({ agent, messages, signal }, async () => {
      const invocations: UserMessage[] = []
      for (const selected of Array.isArray(candidate) ? candidate : [candidate]) {
        const skill = await local.get(selected, { cwd: '/worksheet', signal })
        if (skill === undefined) continue
        invocations.push(createUserMessage({
          source: { kind: 'skill-invocation', name: skill.name, form: 'instructions' },
          content: [{ type: 'text', text: renderSkillContent(skill) }],
        }))
      }
      return { kind: 'enter', messages: [...messages.filter(message => message !== omit), ...other, ...invocations] }
    })
    return decision.messages
  }

  function startDispatch(messages: UserMessage[], signal: AbortSignal, agentLoop = true) {
    const request: GenerateOptions = { provider: 'fixture', model: 'fixture', messages: [...messages], signal, sessionId: agent.session.id }
    if (agentLoop) markAgentLoopRequest(request)
    Object.freeze(request.messages)
    Object.freeze(request)
    const sent: GenerateOptions[] = []
    const stream = events.listeners('llm/stream')[0]!
    const runtime = {
      stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
        return stream.call(runtime, options, async function* () {
          sent.push(options)
          yield* adapter(options)
        })
      },
    }
    return { request, sent, stream: runtime.stream(request) }
  }

  async function dispatch(messages: UserMessage[], signal: AbortSignal, agentLoop = true) {
    const { request, sent, stream } = startDispatch(messages, signal, agentLoop)
    const chunks = []
    for await (const chunk of stream) chunks.push(chunk)
    expect(sent).toHaveLength(1)
    return { request, sent: sent[0]!, chunks }
  }

  return {
    events, peer, providers, official, controls, dispose, catalog, load, local, select, admit,
    startDispatch, dispatch, recordTrialUse, unregister, unsubscribe,
    setAdapter(value: typeof adapter) { adapter = value },
    setOccupied(value: boolean) { occupied = value },
    setCurrent(value: typeof first | undefined) { current = value; changed() },
  }
}

function user(text: string, rpcId?: string) {
  const source = { kind: 'user' as const, ...(rpcId === undefined ? {} : { rpcId }) }
  return createUserMessage({ source, content: [{ type: 'text', text }] })
}

it('registers session-scoped catalog entries and preserves existing skill precedence', async () => {
  const { official, events, peer, providers, catalog, local, select, controls, dispose, unregister, unsubscribe, setOccupied, setCurrent, admit, dispatch, recordTrialUse } = createFixture()
  try {
    expect(official.registerProvider).not.toHaveBeenCalled()
    events.emit('agent/created', { agent: peer })
    const remote = await providers[1]!.list({})
    expect(remote).toEqual({ candidates: [], complete: false })
    catalog.mockResolvedValueOnce([])
    expect(await local.list({})).toEqual([])
    const selected = await select()
    expect(selected).toMatchObject({ name: first.name, invocation: { userInvocable: true, modelInvocable: false } })
    expect(await local.get(selected, {})).toBeUndefined()
    setOccupied(true)
    expect(await local.list({})).toEqual({ candidates: [], complete: false })
    const message = user('/check-totals')
    const existing = createUserMessage({
      source: { kind: 'skill-invocation', name: first.name, form: 'instructions' },
      content: [{ type: 'text', text: 'Existing skill instructions' }],
    })
    const signal = new AbortController().signal
    const history = await admit({ candidate: selected, messages: [message], signal, other: [existing] })
    expect(history).toEqual([message, existing])
    expect((await dispatch(history, signal)).sent.messages).toEqual([message, existing])
    expect(recordTrialUse).not.toHaveBeenCalled()
    setOccupied(false)
    setCurrent(second)
    expect(controls.invalidate).toHaveBeenCalledOnce()
  } finally { await dispose() }
  expect(unregister).toHaveBeenCalledTimes(2)
  expect(unsubscribe).toHaveBeenCalledOnce()
})

it('sends private instructions only on the current AgentLoop request and preserves ordinary skill messages', async () => {
  const { select, admit, dispatch, load, recordTrialUse, dispose } = createFixture()
  try {
    const candidate = await select()
    const signal = new AbortController().signal
    const input = user('/check-totals /existing-skill')
    const ordinary = createUserMessage({
      source: { kind: 'skill-invocation', name: 'existing-skill', form: 'instructions' },
      content: [{ type: 'text', text: 'Ordinary skill instructions' }],
    })
    const history = await admit({ candidate, messages: [input], signal, other: [ordinary] })
    expect(history).toEqual([input, ordinary])
    expect(load).not.toHaveBeenCalled()

    const unrelated = await dispatch(history, signal, false)
    expect(unrelated.sent).toBe(unrelated.request)
    const otherTurn = await dispatch([user('different input')], signal)
    expect(otherTurn.sent).toBe(otherTurn.request)
    expect(recordTrialUse).not.toHaveBeenCalled()
    const { request, sent } = await dispatch(history, signal)
    expect(sent).not.toBe(request)
    expect(request.messages).toEqual([input, ordinary])
    expect(sent.messages.slice(0, 2)).toEqual([input, ordinary])
    expect(sent.messages[2]).toMatchObject({ source: { kind: 'skill-invocation', name: 'check-totals' } })
    expect(JSON.stringify(sent.messages[2])).toContain('Write the version 1 answer.')
    expect(JSON.stringify(sent.messages[2])).not.toContain('dsh-trial:')
    expect(load).toHaveBeenCalledExactlyOnceWith('owned-session', first)

    const retry = await dispatch(history, signal)
    expect(retry.sent).toBe(retry.request)
    expect(JSON.stringify(retry.sent.messages)).not.toContain('Write the version 1 answer.')
    expect(recordTrialUse).toHaveBeenCalledTimes(1)
  } finally { await dispose() }
})

it('rechecks the exact trial reference on dispatch and ignores revoked claims in the same session', async () => {
  const { select, admit, dispatch, load, setCurrent, dispose } = createFixture()
  try {
    const input1 = user('/check-totals')
    const signal1 = new AbortController().signal
    const firstHistory = await admit({ candidate: await select(), messages: [input1], signal: signal1 })
    setCurrent(second)
    const stale = await dispatch(firstHistory, signal1)
    expect(stale.sent.messages).toEqual([input1])
    expect(load).toHaveBeenCalledExactlyOnceWith('owned-session', first)

    const input2 = user('/check-totals')
    const signal2 = new AbortController().signal
    const secondHistory = await admit({ candidate: await select(), messages: [input2], signal: signal2 })
    const active = await dispatch([...firstHistory, ...secondHistory], signal2)
    expect(JSON.stringify(active.sent.messages)).toContain('Write the version 2 answer.')
    expect(JSON.stringify(active.sent.messages)).not.toContain('Write the version 1 answer.')
    expect(load).toHaveBeenLastCalledWith('owned-session', second)

    const input3 = user('/check-totals')
    const signal3 = new AbortController().signal
    const thirdHistory = await admit({ candidate: await select(), messages: [input3], signal: signal3 })
    setCurrent(undefined)
    const disabled = await dispatch([...firstHistory, ...secondHistory, ...thirdHistory], signal3)
    expect(disabled.sent.messages).toEqual([input1, input2, input3])
  } finally { await dispose() }
})

it('does not accept a prior invocation or a new message attributed to a paired device as a desktop gesture', async () => {
  const { select, admit, dispatch, load, recordTrialUse, dispose } = createFixture()
  try {
    const candidate = await select()
    const signal = new AbortController().signal
    const remote = createUserMessage({
      source: { kind: 'user', principal: { deviceId: 'paired-device', principalId: 'member' } },
      content: [{ type: 'text', text: '/check-totals' }],
    })
    const history = await admit({ candidate, messages: [remote], signal })
    expect((await dispatch(history, signal)).sent.messages).toEqual([remote])
    const prior = user('/check-totals')
    expect((await dispatch([prior, ...history], signal)).sent.messages).toEqual([prior, remote])
    expect(load).not.toHaveBeenCalled()
    expect(recordTrialUse).not.toHaveBeenCalled()
  } finally { await dispose() }
})

it.each(['shared', 'rolled back'] as const)('drops an earlier body when the session is %s during a second skill load', async change => {
  const { local, admit, dispatch, catalog, load, recordTrialUse, dispose } = createFixture()
  try {
    const alternate = { ...first, name: 'explain-sum', digest: 'c'.repeat(64) }
    catalog.mockResolvedValue([first, alternate])
    const snapshot = await local.list({})
    if (!('candidates' in snapshot)) throw new Error('missing trial catalog')
    load.mockImplementation(async (_id, reference) => {
      if (reference.name === first.name) return { skill: first, body: 'First personal instructions' }
      catalog.mockResolvedValue(change === 'shared' ? undefined : [second, alternate])
      return change === 'shared' ? undefined : { skill: alternate, body: 'Second personal instructions' }
    })
    const signal = new AbortController().signal
    const input = user('/check-totals /explain-sum')
    const history = await admit({ candidate: snapshot.candidates, messages: [input], signal })
    expect(history).toEqual([input])
    const { sent } = await dispatch(history, signal)
    expect(JSON.stringify(sent.messages)).not.toContain('First personal instructions')
    if (change === 'shared') {
      expect(sent.messages).toEqual([input])
      expect(recordTrialUse).not.toHaveBeenCalled()
    } else {
      expect(JSON.stringify(sent.messages)).toContain('Second personal instructions')
      expect(recordTrialUse.mock.calls[0]?.[1].references).toEqual([
        { name: 'explain-sum', version: 1, digest: 'c'.repeat(64), revision: 1 },
      ])
    }
  } finally { await dispose() }
})

it('records one logical detached stream for two exact versions using admitted inputs and the final usage snapshot', async () => {
  const { local, admit, dispatch, catalog, load, recordTrialUse, setAdapter, dispose } = createFixture()
  let now = 1000
  const clock = vi.spyOn(Date, 'now').mockImplementation(() => now)
  try {
    const alternate = { ...second, name: 'explain-sum' }
    catalog.mockResolvedValue([first, alternate])
    load.mockResolvedValueOnce({ skill: first, body: 'First private instructions' })
      .mockResolvedValueOnce({ skill: alternate, body: 'Second private instructions' })
    const snapshot = await local.list({})
    if (!('candidates' in snapshot)) throw new Error('missing trial catalog')
    const signal = new AbortController().signal
    const prior = user('Historical private request', 'historical-rpc')
    const input = user('/check-totals /explain-sum', 'accepted-rpc')
    const extraInput = user('A second accepted input', 'accepted-rpc')
    const omitted = user('Filtered input', 'filtered-rpc')
    const history = await admit({ candidate: snapshot.candidates, messages: [input, extraInput, omitted], signal, omit: omitted })
    const usage = { inputTokens: 20, outputTokens: 8, totalTokens: 39, cacheReadTokens: 10, cacheWriteTokens: 1, reasoningTokens: 3 }
    const updates: StreamChunk[] = [
      { type: 'text-delta', index: 0, text: 'Private output' },
      { type: 'usage', usage: { inputTokens: 20, outputTokens: 3 } },
      { type: 'usage', usage: Object.assign({}, usage, { transport: 'Private adapter metadata' }) },
      { type: 'finish', reason: { kind: 'stop' } },
    ]
    setAdapter(async function* () {
      yield* updates.slice(0, -1)
      now = 1400
      yield updates[3]!
      now = 1800
    })
    const { sent, chunks } = await dispatch([prior, omitted, ...history], signal)
    expect(chunks).toEqual(updates)
    expect(sent.messages).toHaveLength(6)
    expect(recordTrialUse).toHaveBeenCalledExactlyOnceWith('owned-session', {
      id: expect.any(String),
      references: [
        { name: 'check-totals', version: 1, digest: 'a'.repeat(64), revision: 1 },
        { name: 'explain-sum', version: 2, digest: 'b'.repeat(64), revision: 2 },
      ],
      inputIds: [input.id, extraInput.id], inputRequestIds: ['accepted-rpc'],
      startedAt: 1000, finishedAt: 1400, outcome: 'completed', provider: 'fixture', model: 'fixture', usage,
    })
  } finally {
    clock.mockRestore()
    await dispose()
  }
})

it.each([['aborted', 'cancelled'], ['error', 'failed']] as const)('preserves the official %s terminal chunk and records its outcome', async (kind, outcome) => {
  const { admit, select, dispatch, recordTrialUse, setAdapter, dispose } = createFixture()
  try {
    const signal = new AbortController().signal
    const input = user('/check-totals')
    const history = await admit({ candidate: await select(), messages: [input], signal })
    const finish = { type: 'finish', reason: { kind, failure: { code: 'FIXTURE', message: 'Private provider failure' } } } as const
    setAdapter(async function* () { yield finish })
    expect((await dispatch(history, signal)).chunks).toEqual([finish])
    expect(recordTrialUse).toHaveBeenCalledTimes(1)
    const evidence = recordTrialUse.mock.calls[0]![1]
    expect(evidence).toMatchObject({ outcome, inputIds: [input.id], inputRequestIds: [] })
    expect(evidence).not.toHaveProperty('usage')
    expect(JSON.stringify(evidence)).not.toContain('Private provider failure')
  } finally { await dispose() }
})

it('records partial usage as cancelled when the caller stops consuming an in-flight stream', async () => {
  const { admit, select, startDispatch, recordTrialUse, setAdapter, dispose } = createFixture()
  try {
    const controller = new AbortController()
    const history = await admit({ candidate: await select(), messages: [user('/check-totals')], signal: controller.signal })
    const usage = { inputTokens: 7, outputTokens: 1 }
    const close = vi.fn()
    setAdapter(async function* () {
      try {
        yield { type: 'usage', usage }
        yield { type: 'finish', reason: { kind: 'stop' } }
      } finally { close() }
    })
    const { sent, stream } = startDispatch(history, controller.signal)
    const iterator = stream[Symbol.asyncIterator]()
    expect(await iterator.next()).toEqual({ done: false, value: { type: 'usage', usage } })
    expect(recordTrialUse).not.toHaveBeenCalled()
    controller.abort()
    await iterator.return!()
    expect(close).toHaveBeenCalledTimes(1)
    expect(sent).toHaveLength(1)
    expect(recordTrialUse.mock.calls[0]?.[1]).toMatchObject({ outcome: 'cancelled', usage })
  } finally { await dispose() }
})

it('preserves a thrown middleware failure while recording the attempted detached stream', async () => {
  const { admit, select, dispatch, recordTrialUse, setAdapter, dispose } = createFixture()
  try {
    const signal = new AbortController().signal
    const history = await admit({ candidate: await select(), messages: [user('/check-totals')], signal })
    const failure = new Error('Private middleware failure')
    setAdapter(async function* () { throw failure })
    await expect(dispatch(history, signal)).rejects.toBe(failure)
    expect(recordTrialUse.mock.calls[0]?.[1]).toMatchObject({ outcome: 'failed' })
    expect(JSON.stringify(recordTrialUse.mock.calls[0])).not.toContain(failure.message)
  } finally { await dispose() }
})

it('does not wait for a pending evidence write or surface its rejection to chat', async () => {
  const { admit, select, dispatch, recordTrialUse, dispose } = createFixture()
  let rejectWrite!: (reason: Error) => void
  const write = new Promise<void>((_, reject) => { rejectWrite = reject })
  recordTrialUse.mockReturnValueOnce(write)
  try {
    const signal = new AbortController().signal
    const history = await admit({ candidate: await select(), messages: [user('/check-totals')], signal })
    expect((await dispatch(history, signal)).chunks).toEqual([{ type: 'finish', reason: { kind: 'stop' } }])
    expect(recordTrialUse).toHaveBeenCalledTimes(1)
    rejectWrite(new Error('Store unavailable'))
  } finally { await dispose() }
})

it('falls back to the original request when the Host cannot load the trial', async () => {
  const { admit, select, dispatch, load, recordTrialUse, dispose } = createFixture()
  try {
    const signal = new AbortController().signal
    const history = await admit({ candidate: await select(), messages: [user('/check-totals')], signal })
    load.mockRejectedValueOnce(new Error('Store unavailable'))
    const { sent, request } = await dispatch(history, signal)
    expect(sent).toBe(request)
    expect(recordTrialUse).not.toHaveBeenCalled()
  } finally { await dispose() }
})

it('continues streaming without recording through a retired source', async () => {
  const { admit, select, dispatch, recordTrialUse, setAdapter, dispose } = createFixture()
  const signal = new AbortController().signal
  const history = await admit({ candidate: await select(), messages: [user('/check-totals')], signal })
  const finish = { type: 'finish', reason: { kind: 'stop' } } as const
  setAdapter(async function* () {
    await dispose()
    yield finish
  })
  expect((await dispatch(history, signal)).chunks).toEqual([finish])
  expect(recordTrialUse).not.toHaveBeenCalled()
})

it('continues to dispatch private invocations when the older source has no evidence sink', async () => {
  const { admit, select, dispatch, dispose } = createFixture({ recordUse: false })
  try {
    const signal = new AbortController().signal
    const history = await admit({ candidate: await select(), messages: [user('/check-totals')], signal })
    const { sent } = await dispatch(history, signal)
    expect(JSON.stringify(sent.messages)).toContain('Write the version 1 answer.')
  } finally { await dispose() }
})
