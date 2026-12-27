/** @vitest-environment jsdom */
import type { ISessions, SessionBinding, SessionEventSource, SessionEventLikeEntry } from '@deepseek-ai/dsh-api-session-controller/client'
import { MutableSessionEventSource } from './settings-sdk-adapter.ts'
import { afterEach, expect, it, vi } from 'vitest'
import { installRelayAuthFailures, subscribeSessionTurnErrors, watchRelayAuthFailures } from '../src/client/relay-auth-failures.ts'
import { RELAY_SIGN_IN_REQUIRED_EVENT } from '../src/client/relay-send-guard.ts'

const disposers: Array<() => void> = []
afterEach(() => { disposers.splice(0).forEach(dispose => dispose()) })

function fixture(provider = 'project-relay', historicAuth = false) {
  const entries: unknown[] = [{ type: 'event', event: { seq: 0, type: 'request/context', data: { provider, model: 'deepseek-flash' } } }]
  const failure = (seq: number, code = 'AUTH', status?: number) => ({ type: 'event', event: { seq, type: 'turn/end', data: { turn: seq, reason: { kind: 'error', error: { code, status, message: 'private server details' } } } } })
  if (historicAuth) entries.push(failure(1))
  const feed = new MutableSessionEventSource()
  feed.replace(entries.slice() as SessionEventLikeEntry[], false)
  let published = entries.length
  let invalidated = () => {}
  const unsubscribe = vi.fn()
  const source: SessionEventSource = { getSnapshot: () => feed.getSnapshot(), subscribe: listener => {
    invalidated = listener
    unsubscribe.mockImplementation(feed.subscribe(listener))
    return unsubscribe
  } }
  const required = vi.fn()
  document.addEventListener(RELAY_SIGN_IN_REQUIRED_EVENT, required)
  disposers.push(() => document.removeEventListener(RELAY_SIGN_IN_REQUIRED_EVENT, required))
  disposers.push(watchRelayAuthFailures(source, document))
  return { entries, failure, feed, changed() {
    for (const entry of entries.slice(published)) feed.append(entry as SessionEventLikeEntry)
    published = entries.length
    invalidated()
  }, required, unsubscribe }
}

it('opens bai reauthorization for a newly returned AUTH and exposes no server message', () => {
  const test = fixture()
  test.entries.push(test.failure(1))
  test.changed()
  test.changed()
  expect(test.required).toHaveBeenCalledTimes(1)
  expect((test.required.mock.calls[0]![0] as CustomEvent).detail).toEqual({ reason: 'relay-auth' })
})

it.each([
  '403: {"message":"Insufficient user quota (request id: 20261227101812345678AbcDef)","code":"insufficient_user_quota"}',
  '403: {"code":"insufficient_token_quota"}',
  '用户额度不足',
  '令牌额度不足',
  '403: {"code":"access_denied"}',
  'Model access forbidden',
])('never asks a connected user to log in again for %s', message => {
  const test = fixture()
  const failure = test.failure(1, 'AUTH', 403)
  failure.event.data.reason.error.message = message
  test.entries.push(failure)
  test.changed()
  expect(test.required).not.toHaveBeenCalled()
})

it.each([401, 403])('still asks for a new key on HTTP %s with an invalid token', status => {
  const test = fixture()
  const failure = test.failure(1, 'AUTH', status)
  failure.event.data.reason.error.message = 'Invalid token'
  test.entries.push(failure)
  test.changed()
  expect(test.required).toHaveBeenCalledOnce()
})

it('keeps live authentication failures attributable when pagination omits a reused header', () => {
  const test = fixture()
  test.feed.replace([{
    type: 'event', event: { seq: 100, type: 'assistant/message', data: { message: { source: { kind: 'model', provider: 'project-relay' } } } },
  } as SessionEventLikeEntry], true)
  test.feed.append(test.failure(101) as SessionEventLikeEntry)
  expect(test.required).toHaveBeenCalledOnce()
  test.feed.append({ type: 'event', event: { seq: 102, type: 'request/context', data: { provider: 'other' } } } as SessionEventLikeEntry)
  test.feed.append(test.failure(103) as SessionEventLikeEntry)
  expect(test.required).toHaveBeenCalledOnce()
})

it('uses a settled model reply as route evidence without letting earlier settlements replace it', () => {
  const test = fixture('deepseek-official')
  const settle = (seq: number, provider: string) => test.feed.settleAssistant(String(seq) as never, {
    type: 'event', event: { seq, type: 'assistant/message', data: { message: { source: { kind: 'model', provider } } } },
  } as NonNullable<Parameters<typeof test.feed.settleAssistant>[1]>)
  settle(8, 'project-relay')
  settle(5, 'deepseek-official')
  test.feed.append(test.failure(9) as SessionEventLikeEntry)
  expect(test.required).toHaveBeenCalledOnce()
  settle(10, 'deepseek-official')
  test.feed.append(test.failure(11) as SessionEventLikeEntry)
  expect(test.required).toHaveBeenCalledOnce()
})

it('does not replay historical authentication failures on startup or history replacement', () => {
  const test = fixture('project-relay', true)
  test.changed()
  expect(test.required).not.toHaveBeenCalled()
  test.entries.push(test.failure(2))
  test.changed()
  expect(test.required).toHaveBeenCalledTimes(1)
})

it('ignores errors in delayed history and reconnect snapshots, but reports a newly appended 401 once', () => {
  const test = fixture()
  const context = (seq: number, provider: string) => ({ type: 'event', event: {
    seq, type: 'request/context', data: { provider },
  } }) as SessionEventLikeEntry
  const reject = (seq: number) => test.failure(seq, 'UNKNOWN', 401) as SessionEventLikeEntry
  test.feed.replace([], false)
  test.feed.replace([context(4, 'project-relay'), reject(5)], true)
  test.feed.prepend([context(1, 'deepseek-official'), reject(2)], false)
  expect(test.required).not.toHaveBeenCalled()
  test.feed.append(reject(6))
  test.feed.append(reject(6))
  expect(test.required).toHaveBeenCalledTimes(1)
  test.feed.replace([context(7, 'deepseek-official'), reject(8)], false)
  test.feed.append(reject(9))
  expect(test.required).toHaveBeenCalledTimes(1)
  test.feed.replace([context(8, 'project-relay'), reject(10)], false)
  test.feed.append(reject(11))
  expect(test.required).toHaveBeenCalledTimes(2)
})

it('uses prepended request context when the restored tail had no provider, without replaying older failures', () => {
  const test = fixture()
  test.feed.replace([test.failure(10) as SessionEventLikeEntry], true)
  test.feed.append(test.failure(11) as SessionEventLikeEntry)
  expect(test.required).not.toHaveBeenCalled()
  test.feed.prepend([test.entries[0], test.failure(1)] as SessionEventLikeEntry[], false)
  expect(test.required).not.toHaveBeenCalled()
  test.feed.append(test.failure(12) as SessionEventLikeEntry)
  expect(test.required).toHaveBeenCalledTimes(1)
})

it('uses the last request only when a page could have omitted its route', () => {
  const feed = new MutableSessionEventSource()
  const required = vi.fn()
  const lastUsed = vi.fn(() => 'project-relay')
  const failure = (seq: number) => ({ type: 'event', event: {
    seq, type: 'turn/end', data: { reason: { kind: 'error', error: { code: 'AUTH' } } },
  } }) as SessionEventLikeEntry
  document.addEventListener(RELAY_SIGN_IN_REQUIRED_EVENT, required)
  disposers.push(() => document.removeEventListener(RELAY_SIGN_IN_REQUIRED_EVENT, required))
  disposers.push(watchRelayAuthFailures(feed, document, lastUsed))
  feed.replace([failure(20)], true)
  feed.append(failure(21))
  expect(required).toHaveBeenCalledOnce()
  feed.replace([failure(22)], false)
  feed.append(failure(23))
  expect(lastUsed).toHaveBeenCalledOnce()
  expect(required).toHaveBeenCalledOnce()
})

it.each(['deepseek-official', 'custom-provider'])('does not promote bai on %s authentication failure', provider => {
  const test = fixture(provider)
  test.entries.push(test.failure(1))
  test.changed()
  expect(test.required).not.toHaveBeenCalled()
})

it.each(['RATE_LIMIT', 'SERVER', 'TIMEOUT', 'TRANSPORT', 'UNKNOWN'])('does not misclassify %s as a login failure', code => {
  const test = fixture()
  test.entries.push(test.failure(1, code))
  test.changed()
  expect(test.required).not.toHaveBeenCalled()
})

it('recognizes HTTP 401 and follows the actual request provider after a model change', () => {
  const test = fixture()
  test.entries.push({ type: 'event', event: { seq: 1, type: 'request/header', data: { header: { config: { provider: 'custom-provider', model: 'other' } } } } }, test.failure(2))
  test.changed()
  expect(test.required).not.toHaveBeenCalled()
  test.entries.push({ type: 'event', event: { seq: 3, type: 'request/context', data: { provider: 'project-relay', model: 'deepseek-flash' } } }, test.failure(4, 'UNKNOWN', 401))
  test.changed()
  expect(test.required).toHaveBeenCalledTimes(1)
})

it('unsubscribes on teardown', () => {
  const test = fixture()
  disposers.splice(0).forEach(dispose => dispose())
  expect(test.unsubscribe).toHaveBeenCalledTimes(1)
})

it('borrows retained bindings, replaces generations and disposes removed sessions without retaining history', () => {
  const required = vi.fn()
  document.addEventListener(RELAY_SIGN_IN_REQUIRED_EVENT, required)
  disposers.push(() => document.removeEventListener(RELAY_SIGN_IN_REQUIRED_EVENT, required))
  const makeBinding = () => {
    const entries: unknown[] = [{ type: 'event', event: { seq: 0, type: 'request/context', data: { provider: 'project-relay' } } }]
    let listener: (() => void) | undefined
    const unsubscribe = vi.fn(() => { listener = undefined })
    const binding = {
      sessionId: 'session-a',
      eventSource: { getSnapshot: () => ({ entries, change: { kind: 'append', entries: entries.slice(-1) } }), subscribe: (next: () => void) => { listener = next; return unsubscribe } },
    } as unknown as SessionBinding
    return { binding, unsubscribe, fail: () => {
      entries.push({ type: 'event', event: { seq: 1, type: 'turn/end', data: { reason: { kind: 'error', error: { code: 'AUTH' } } } } })
      listener?.()
    } }
  }
  const first = makeBinding()
  const second = makeBinding()
  let current: SessionBinding | undefined
  let present = true
  let changed = () => {}
  const unsubscribe = vi.fn()
  const retain = vi.fn()
  const sessions = {
    list: { getSnapshot: () => ({ byId: present ? { 'session-a': { id: 'session-a' } } : {} }), subscribe: (next: () => void) => { changed = next; return unsubscribe } },
    binding: () => current,
    retain,
  } as unknown as ISessions
  const dispose = installRelayAuthFailures(sessions, document)
  disposers.push(dispose)
  first.fail()
  expect(required).not.toHaveBeenCalled()
  current = first.binding
  changed()
  first.fail()
  expect(required).not.toHaveBeenCalled()
  current = second.binding
  changed()
  expect(first.unsubscribe).toHaveBeenCalledOnce()
  second.fail()
  expect(required).toHaveBeenCalledOnce()
  present = false
  changed()
  expect(second.unsubscribe).toHaveBeenCalledOnce()
  second.fail()
  expect(required).toHaveBeenCalledOnce()
  expect(retain).not.toHaveBeenCalled()
  dispose()
  expect(unsubscribe).toHaveBeenCalledOnce()
  disposers.pop()
})

it('keeps sibling observers running after sync and async failures and disposes every source', async () => {
  const feed = new MutableSessionEventSource()
  const test = fixture()
  feed.replace(test.entries as SessionEventLikeEntry[], false)
  const fault = () => { throw new Error('private listener error') }
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  disposers.push(() => warn.mockRestore())
  const stop = vi.fn()
  const binding = { sessionId: 'one', eventSource: {
    getSnapshot: () => feed.getSnapshot(),
    subscribe: (listener: () => void) => {
      const off = feed.subscribe(listener)
      return () => { off(); stop() }
    },
  } }
  const sessions = {
    binding: () => binding,
    list: { getSnapshot: () => ({ byId: { one: { id: 'one' } } }), subscribe: () => fault },
  } as unknown as ISessions
  const detach = subscribeSessionTurnErrors(sessions, { onError: fault, onRelease: async () => fault() })
  const healthy = { onError: vi.fn(), onRelease: vi.fn() }
  const close = subscribeSessionTurnErrors(sessions, healthy)
  feed.append(test.failure(1) as SessionEventLikeEntry)
  feed.replace(test.entries as SessionEventLikeEntry[], false)
  await Promise.resolve()
  expect(healthy.onError).toHaveBeenCalledOnce()
  expect(healthy.onRelease).toHaveBeenCalledOnce()
  detach()
  feed.append(test.failure(2) as SessionEventLikeEntry)
  expect(healthy.onError).toHaveBeenCalledTimes(2)
  close()
  expect(stop).toHaveBeenCalledOnce()
  expect(warn.mock.calls.flat().map(String).join(' ')).not.toContain('private listener error')
})

it('unsubscribes active session bindings when the client is unloaded', () => {
  const unsubscribeSource = vi.fn()
  const unsubscribeList = vi.fn()
  const binding = { sessionId: 'session-a', eventSource: { getSnapshot: () => ({ entries: [] }), subscribe: () => unsubscribeSource } } as unknown as SessionBinding
  const sessions = {
    binding: () => binding,
    list: { getSnapshot: () => ({ byId: { 'session-a': { id: 'session-a' } } }), subscribe: () => unsubscribeList },
  } as unknown as ISessions
  installRelayAuthFailures(sessions, document)()
  expect(unsubscribeSource).toHaveBeenCalledOnce()
  expect(unsubscribeList).toHaveBeenCalledOnce()
})

it('ignores notifications already copied by the SDK when the last consumer unsubscribes', () => {
  const feed = new MutableSessionEventSource()
  let pendingList = () => {}
  let pendingFeed = () => {}
  const source = {
    getSnapshot: vi.fn(() => feed.getSnapshot()),
    subscribe: vi.fn((listener: () => void) => {
      pendingFeed = listener
      return () => {}
    }),
  }
  const binding = { sessionId: 'session-a', eventSource: source }
  const sessions = {
    binding: () => binding,
    list: {
      getSnapshot: () => ({ byId: { 'session-a': { id: 'session-a' } } }),
      subscribe: (listener: () => void) => { pendingList = listener; return () => {} },
    },
  } as unknown as ISessions
  const stop = installRelayAuthFailures(sessions, document)
  stop()
  pendingList()
  pendingFeed()
  expect(source.subscribe).toHaveBeenCalledOnce()
  expect(source.getSnapshot).toHaveBeenCalledOnce()
})
