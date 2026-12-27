import type { TypertGateway } from '@deepseek-ai/dsh-api-gateway'
import { expect, it, vi } from 'vitest'
import { createMobileGatewayProxy } from '../src/mobile-gateway.ts'
import { createAsideAnswer } from '../src/session-aside.ts'

it('flattens every batched projection change in order with its shared cursor and session isolation', async () => {
  const gateway: Pick<TypertGateway, 'invoke' | 'stream'> = {
    invoke: async () => undefined,
    stream: async request => (async function* () {
      if (request.method !== 'control') return
      yield { type: 'projection', sessionId: 'other', seq: 8, changes: [{ key: 'title', val: 'private' }] }
      yield { type: 'projection', sessionId: 'selected', seq: 9, changes: [
        { key: 'title', val: 'new title' }, { key: 'modelSelection', val: { next: null, lastUsed: null } },
      ] }
      yield { type: 'projection', sessionId: 'selected', seq: 10, changes: [] }
      yield { type: 'projection', sessionId: 'selected', seq: 11, changes: [{ key: 'title', val: null }] }
    })(),
  }
  const peer = {} as Parameters<TypertGateway['invoke']>[0]['peer']
  const proxy = createMobileGatewayProxy(gateway, peer)
  const frames = []
  for await (const push of proxy.events.mux({ rpcId: 'mux', payload: { sessionId: 'selected' } }, new AbortController().signal)) {
    frames.push(push.payload)
  }
  expect(frames).toEqual([
    { type: 'session/projection', sessionId: 'selected', key: 'title', value: 'new title', seq: 9 },
    { type: 'session/projection', sessionId: 'selected', key: 'modelSelection', value: { next: null, lastUsed: null }, seq: 9 },
    { type: 'session/projection', sessionId: 'selected', key: 'title', value: null, seq: 11 },
  ])
})

type GatewayRequest = Parameters<TypertGateway['invoke']>[0]

it.each(['models', 'legacy'])('reads the %s catalog with the mobile peer and honors the session selection', async source => {
  const calls: GatewayRequest[] = []
  const current = { provider: 'relay', model: 'selected' }
  const catalog = {
    default: { provider: 'other', model: 'fallback' }, routableProviders: ['relay'],
    groups: [{ id: 'relay', models: [{ id: 'selected' }] }], failures: [{ id: 'other' }],
  }
  const peer = {} as GatewayRequest['peer']
  const { signal } = new AbortController()
  const proxy = createMobileGatewayProxy({
    async invoke(request) {
      calls.push(request)
      if (source === 'legacy' && request.namespace === 'models') {
        throw Object.assign(new Error('missing endpoint'), { code: 'gateway/invocation-unavailable', endpoint: 'models/catalog' })
      }
      return catalog
    },
    async stream(request) {
      calls.push(request)
      return (async function* () {
        yield { type: 'snapshot', cursor: 1, projections: { values: { modelSelection: { next: current } } } }
      })()
    },
  }, peer)
  const result = await proxy.sessions.models({ rpcId: 'catalog', payload: { sessionId: 's1' }, signal })
  expect(result).toEqual({
    rpcId: 'catalog',
    result: { ok: true, value: { current, routable: true, groups: catalog.groups, failures: catalog.failures } },
  })
  expect(calls.map(call => `${call.namespace}/${call.method}`)).toEqual(
    source === 'models' ? ['models/catalog', 'session/follow'] : ['models/catalog', 'session/modelCatalog', 'session/follow'],
  )
  for (const call of calls) expect(call.peer).toBe(peer)
  for (const call of calls.slice(0, -1)) {
    expect(call.signal).toBe(signal)
    expect(call.args).toEqual({})
  }
})

it.each(['next', 'lastUsed', 'default', 'empty catalog', 'disabled provider'])(
  'preserves an unroutable %s choice without sending an aside to a substitute', async source => {
    const current = { provider: 'project-relay', model: 'deepseek-flash' }
    const replacement = { provider: current.provider, model: 'deepseek-v4.1-flash' }
    const models = [{ id: 'claude-opus-4-6', name: current.model }, { id: replacement.model }]
    if (source === 'disabled provider') models.push({ id: current.model })
    const catalog = {
      default: source === 'default' ? current : replacement,
      routableProviders: source === 'disabled provider' ? ['other'] : ['other', current.provider],
      groups: source === 'empty catalog' ? [] : [
        { id: 'other', models: [{ id: current.model }] },
        { id: current.provider, models },
      ], failures: [],
    }
    const modelSelection = source === 'default' ? {} : source === 'lastUsed' ? { lastUsed: current } : { next: current }
    const proxy = createMobileGatewayProxy({
      async invoke(request) {
        if (request.method === 'projections') return { kind: 'sequenced', asOfSeq: 1, values: { modelSelection } }
        return catalog
      },
      async stream() {
        return (async function* () {
          yield { type: 'snapshot', cursor: 1, projections: { values: { modelSelection } } }
        })()
      },
    }, {} as GatewayRequest['peer'])
    const signal = new AbortController().signal
    const getStream = vi.fn()
    const answer = createAsideAnswer(proxy, getStream, (_, texts) => texts)
    await expect(answer({ sessionId: 's', mode: 'btw', context: 'question-only', question: 'test' }, signal, () => true))
      .rejects.toThrow('unavailable')
    expect(getStream).not.toHaveBeenCalled()
    const result = await proxy.sessions.models({ rpcId: 'model', payload: { sessionId: 's' }, signal })
    expect(result.result).toMatchObject({ ok: true, value: { current, routable: false, groups: catalog.groups } })
  })

function asideGateway() {
  const old = { provider: 'project-relay', model: 'deepseek-flash' }
  const next = { provider: old.provider, model: 'deepseek-v4.1-flash' }
  const peer = {} as GatewayRequest['peer']
  const snapshot = (choice: typeof old) => ({ kind: 'sequenced', asOfSeq: choice === old ? 1 : 2,
    values: { modelSelection: { next: choice } } })
  const read = vi.fn<(request: GatewayRequest) => unknown>(() => snapshot(old))
  const history = vi.fn(async function* () {
    yield { type: 'snapshot', cursor: 1, records: [], projections: snapshot(old) }
  })
  const proxy = createMobileGatewayProxy({
    async invoke(request) {
      if (request.method === 'projections') return read(request)
      return { default: old, routableProviders: [old.provider],
        groups: [{ id: old.provider, models: [{ id: old.model }, { id: next.model }] }], failures: [] }
    },
    async stream() { return history() },
  }, peer)
  return { old, next, snapshot, read, history, proxy, peer }
}

it.each(['interrupted', 'aside-privacy-review'])('refreshes the model on a question-only retry after %s without reopening history', async failure => {
  const { old, next, snapshot, read, history, proxy, peer } = asideGateway()
  const { signal } = new AbortController()
  const sends: string[] = []
  const answer = createAsideAnswer(proxy, () => async function* (options) {
    sends.push(options.model)
    if (sends.length === 1 && failure === 'interrupted') throw new Error(failure)
    yield { type: 'text-delta', index: 0, text: 'ok' }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }, (selection, texts) => {
    if (failure === 'aside-privacy-review' && selection.model === old.model) throw new Error(failure)
    return texts
  })
  const ask = { sessionId: 's', mode: 'btw', question: 'explain' }
  await expect(answer(ask, signal, () => true)).rejects.toThrow(failure)
  read.mockReturnValue(snapshot(next))
  await expect(answer({ ...ask, context: 'question-only' }, signal, () => true)).resolves.toEqual({ text: 'ok' })
  expect(sends).toEqual(failure === 'interrupted' ? [old.model, next.model] : [next.model])
  expect(history).toHaveBeenCalledTimes(1)
  expect(read).toHaveBeenCalledTimes(2)
  for (const [request] of read.mock.calls) {
    expect(request.namespace).toBe('session')
    expect(request.peer).toBe(peer)
    expect(request.signal).toBe(signal)
    expect(request.args).toEqual({ request: { sessionId: 's' } })
  }
})

it.each(['missing', 'migration', 'denied', 'aborted'])('blocks an aside when a cached choice is %s on refresh', async reason => {
  const abort = new AbortController()
  const { old: current, read, history, proxy, snapshot } = asideGateway()
  read.mockImplementation(() => {
    if (reason === 'denied') throw new Error('denied')
    if (reason === 'missing') return null
    if (reason === 'aborted') abort.abort()
    return reason === 'migration' ? { kind: 'migration-required', values: snapshot(current).values } : snapshot(current)
  })
  const cached = await proxy.sessions.models({ rpcId: 'menu', payload: { sessionId: 's' } })
  expect(cached.result).toMatchObject({ ok: true, value: { current, routable: true } })
  const getStream = vi.fn()
  const answer = createAsideAnswer(proxy, getStream, (_, texts) => texts)
  await expect(answer({ sessionId: 's', mode: 'btw', question: 'test', context: 'question-only' }, abort.signal, () => true))
    .rejects.toThrow('unavailable')
  expect(getStream).not.toHaveBeenCalled()
  expect(read).toHaveBeenCalledTimes(1)
  expect(history).toHaveBeenCalledTimes(1)
})

it.each(['denied', 'aborted', 'wrong endpoint'])('does not retry a %s catalog read on the legacy service', async reason => {
  const abort = new AbortController()
  const calls: string[] = []
  const proxy = createMobileGatewayProxy({
    async invoke(request) {
      calls.push(`${request.namespace}/${request.method}`)
      if (reason === 'aborted') abort.abort()
      throw Object.assign(new Error('not available'), {
        code: reason === 'denied' ? 'forbidden' : 'gateway/invocation-unavailable',
        endpoint: reason === 'wrong endpoint' ? 'session/follow' : 'models/catalog',
      })
    },
    async stream() { throw new Error('unexpected session snapshot') },
  }, {} as GatewayRequest['peer'])
  const result = await proxy.sessions.models({ rpcId: 'catalog', payload: { sessionId: 's1' }, signal: abort.signal })
  expect(result.result.ok).toBe(false)
  expect(calls).toEqual(['models/catalog'])
})
