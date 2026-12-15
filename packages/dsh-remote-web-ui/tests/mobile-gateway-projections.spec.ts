import type { TypertGateway } from '@deepseek-ai/dsh-api-gateway'
import { expect, it } from 'vitest'
import { createMobileGatewayProxy } from '../src/mobile-gateway.ts'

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
