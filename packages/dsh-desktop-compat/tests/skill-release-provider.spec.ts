import type { Context } from '@deepseek-ai/cordis'
import { EventEmitter } from 'node:events'
import { expect, it, vi } from 'vitest'
import { installSkillReleaseProviders } from '../src/skill-release-provider.ts'
import { createUserMessage, markAgentLoopRequest, renderSkillContent, type GenerateOptions, type UserMessage } from './session-sdk-fixture.ts'

type ProviderFactory = Parameters<Context['skills']['registerProvider']>[0]
type Provider = ReturnType<ProviderFactory>
type Candidate = Parameters<Provider['get']>[0]

const first = { name: 'check-totals', version: 1, description: 'Review a worksheet', digest: 'a'.repeat(64), revision: 1 }
const second = { ...first, version: 2, digest: 'b'.repeat(64), revision: 2 }

function createFixture() {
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
  let changed!: () => void
  const unsubscribe = vi.fn()
  const { dispose } = installSkillReleaseProviders(ctx, {
    hasActiveTrial: async id => id === agent.session.id && current !== undefined,
    catalog, load, subscribe: observer => { changed = observer; return unsubscribe },
  })
  const local = providers[0]!

  async function select() {
    const snapshot = await local.list({ cwd: '/worksheet' })
    if (!('candidates' in snapshot)) throw new Error('missing trial catalog')
    return snapshot.candidates[0]!
  }

  async function admit({ candidate, messages, signal, other = [] }: { candidate: Candidate | Candidate[]; messages: UserMessage[]; signal: AbortSignal; other?: UserMessage[] }) {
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
      return { kind: 'enter', messages: [...messages, ...other, ...invocations] }
    })
    return decision.messages
  }

  async function dispatch(messages: UserMessage[], signal: AbortSignal, agentLoop = true) {
    const request: GenerateOptions = { provider: 'fixture', model: 'fixture', messages: [...messages], signal, sessionId: agent.session.id }
    if (agentLoop) markAgentLoopRequest(request)
    Object.freeze(request.messages)
    Object.freeze(request)
    let sent: GenerateOptions | undefined
    const stream = events.listeners('llm/stream')[0]!
    const runtime = {
      stream(options: GenerateOptions): AsyncIterable<unknown> {
        return stream.call(runtime, options, async function* () { sent = options })
      },
    }
    for await (const _chunk of runtime.stream(request)) {}
    if (sent === undefined) throw new Error('fixture request did not reach the provider')
    return { request, sent }
  }

  return {
    events, peer, providers, official, controls, dispose, catalog, load, local, select, admit, dispatch, unregister, unsubscribe,
    setOccupied(value: boolean) { occupied = value },
    setCurrent(value: typeof first | undefined) { current = value; changed() },
  }
}

function user(text: string) {
  return createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] })
}

it('registers session-scoped catalog entries and preserves existing skill precedence', async () => {
  const { official, events, peer, providers, catalog, local, select, controls, dispose, unregister, unsubscribe, setOccupied, setCurrent, admit } = createFixture()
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
    expect(await admit({ candidate: selected, messages: [message], signal: new AbortController().signal, other: [existing] })).toEqual([message, existing])
    setOccupied(false)
    setCurrent(second)
    expect(controls.invalidate).toHaveBeenCalledOnce()
  } finally { await dispose() }
  expect(unregister).toHaveBeenCalledTimes(2)
  expect(unsubscribe).toHaveBeenCalledOnce()
})

it('sends private instructions only on the current AgentLoop request and preserves ordinary skill messages', async () => {
  const { select, admit, dispatch, load, dispose } = createFixture()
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
  const { select, admit, dispatch, load, dispose } = createFixture()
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
  } finally { await dispose() }
})

it.each(['shared', 'rolled back'] as const)('drops an earlier body when the session is %s during a second skill load', async change => {
  const { local, admit, dispatch, catalog, load, dispose } = createFixture()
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
    if (change === 'shared') expect(sent.messages).toEqual([input])
    else expect(JSON.stringify(sent.messages)).toContain('Second personal instructions')
  } finally { await dispose() }
})
