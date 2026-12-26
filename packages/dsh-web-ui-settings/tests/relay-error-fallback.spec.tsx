/** @vitest-environment jsdom */
import type { ISessions, SessionBinding, SessionEventLikeEntry, SessionEventSource } from '@deepseek-ai/dsh-api-session-controller/client'
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { relayZh, type RelayLocaleKey } from '../src/client/locales.ts'
import { installRelayAuthFailures } from '../src/client/relay-auth-failures.ts'
import { classifyFallbackError, installRelayErrorFallback } from '../src/client/relay-error-fallback.tsx'
import { RELAY_SIGN_IN_REQUIRED_EVENT } from '../src/client/relay-send-guard.ts'
import type { RelayStatusResponse } from '../src/relay-protocol.ts'
import { MutableSessionEventSource } from './settings-sdk-adapter.ts'
import { deferred } from './deferred.ts'

const translate = (key: RelayLocaleKey) => relayZh[key]
const disposers: Array<() => void> = []
const configuredStatus: RelayStatusResponse = {
  ok: true, configured: true, profileConfigured: true, credentialConfigured: true, writable: true,
  modelCount: 1, models: [{ id: 'deepseek-flash', name: 'DeepSeek Flash' }],
}

afterEach(() => {
  act(() => { disposers.splice(0).forEach(dispose => dispose()) })
  cleanup()
  document.body.replaceChildren()
  vi.restoreAllMocks()
})

function setupSessions(provider = 'deepseek-official', source?: SessionEventSource) {
  const entries: unknown[] = [{ type: 'event', event: { seq: 0, type: 'request/context', data: { provider, model: 'deepseek-chat' } } }]
  let listener: (() => void) | undefined
  const binding = {
    sessionId: 'session-1',
    eventSource: source ?? {
      getSnapshot: () => ({ entries, change: { kind: 'append', entries: entries.slice(-1) } }),
      subscribe: (next: () => void) => {
        listener = next
        return () => { listener = undefined }
      },
    } as unknown as SessionEventSource,
  } as unknown as SessionBinding
  const sessions = {
    list: { getSnapshot: () => ({ byId: { 'session-1': { id: 'session-1' } } }), subscribe: () => () => {} },
    binding: () => binding,
  } as unknown as ISessions
  const select = vi.fn(async () => ({ ok: true }))
  const modelDirectories = { directoryFor: () => ({ select }) }
  return {
    sessions,
    modelDirectories,
    select,
    emitError(seq: number, error: { code?: string; status?: number; message?: string }) {
      entries.push({ type: 'event', event: { seq, type: 'turn/end', data: { turn: seq, reason: { kind: 'error', error } } } })
      act(() => { listener?.() })
    },
  }
}

describe('relay error fallback', () => {
  it.each(['auth', 'fallback'])('shares one feed and one route lookup when %s is disposed first', first => {
    const feed = new MutableSessionEventSource()
    const sourceStop = vi.fn()
    const source = {
      subscribe: vi.fn((listener: () => void) => {
        const stop = feed.subscribe(listener)
        return () => { sourceStop(); stop() }
      }),
      getSnapshot: vi.fn(() => feed.getSnapshot()),
    }
    const setup = setupSessions('project-relay', source)
    const binding = setup.sessions.binding('session-1' as never)!
    const getSnapshot = vi.fn(() => ({ lastUsed: { provider: 'project-relay' }, next: { provider: 'other' } }))
    Object.assign(binding, { session: { projections: { faceOf: () => ({ getSnapshot }) } } })
    const listStop = vi.fn()
    const subscribeList = vi.spyOn(setup.sessions.list, 'subscribe').mockReturnValue(listStop)
    const signIn = vi.fn()
    document.addEventListener(RELAY_SIGN_IN_REQUIRED_EVENT, signIn)
    disposers.push(() => document.removeEventListener(RELAY_SIGN_IN_REQUIRED_EVENT, signIn))
    const failure = (seq: number, status: number) => ({ type: 'event', event: {
      seq, type: 'turn/end', data: { reason: { kind: 'error', error: { status } } },
    } }) as SessionEventLikeEntry
    feed.replace([failure(100, 401)], true)
    const installAuth = () => installRelayAuthFailures(setup.sessions, document)
    const installFallback = () => installRelayErrorFallback(setup.sessions, setup.modelDirectories, document, translate)
    const installers = first === 'auth' ? [installAuth, installFallback] : [installFallback, installAuth]
    act(() => { disposers.push(...installers.map(install => install())) })
    expect(subscribeList).toHaveBeenCalledOnce()
    expect(source.subscribe).toHaveBeenCalledOnce()
    expect(source.getSnapshot).toHaveBeenCalledOnce()
    expect(signIn).not.toHaveBeenCalled()
    act(() => { feed.append(failure(101, 401)) })
    expect(signIn).toHaveBeenCalledOnce()
    expect(getSnapshot).toHaveBeenCalledOnce()
    expect(source.getSnapshot).toHaveBeenCalledTimes(2)
    act(() => { disposers.splice(1, 1)[0]!() })
    expect(sourceStop).not.toHaveBeenCalled()
    expect(listStop).not.toHaveBeenCalled()
    act(() => {
      feed.replace([failure(101, 401)], true)
      feed.append(failure(101, 401))
      feed.append(failure(102, 401))
      feed.append({ type: 'event', event: { seq: 103, type: 'request/context', data: { provider: 'other' } } } as SessionEventLikeEntry)
      feed.append(failure(104, 429))
    })
    expect(signIn).toHaveBeenCalledTimes(first === 'auth' ? 1 : 2)
    expect(Boolean(screen.queryByText(translate('fallbackRateLimit')))).toBe(first === 'auth')
    act(() => { disposers.splice(1).forEach(dispose => dispose()) })
    expect(sourceStop).toHaveBeenCalledOnce()
    expect(listStop).toHaveBeenCalledOnce()
    act(() => { disposers.push(installAuth()) })
    expect(source.subscribe).toHaveBeenCalledTimes(2)
    expect(signIn).toHaveBeenCalledTimes(first === 'auth' ? 1 : 2)
  })

  it('invalidates pending switches and dismissals on a replacement binding with the same id', async () => {
    const setup = setupSessions()
    const initial = setup.sessions.binding('session-1' as never)!
    const binding = vi.spyOn(setup.sessions, 'binding').mockReturnValue(initial)
    const listeners = new Set<() => void>()
    vi.spyOn(setup.sessions.list, 'subscribe').mockImplementation(listener => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    })
    const pending = deferred<RelayStatusResponse>()
    act(() => {
      disposers.push(installRelayAuthFailures(setup.sessions, document))
      disposers.push(installRelayErrorFallback(setup.sessions, setup.modelDirectories, document, translate, () => pending.promise))
    })
    const replace = () => {
      const next = setupSessions()
      binding.mockReturnValue(next.sessions.binding(initial.sessionId))
      act(() => { for (const notify of listeners) notify() })
      return next
    }
    setup.emitError(1, { status: 429 })
    fireEvent.click(screen.getByRole('button', { name: translate('fallbackAction') }))
    const second = replace()
    await act(async () => { pending.resolve(configuredStatus) })
    expect(setup.select).not.toHaveBeenCalled()
    expect(document.querySelector('[data-dsh-relay-fallback]')).toBeNull()
    second.emitError(1, { status: 429 })
    fireEvent.click(screen.getByRole('button', { name: translate('fallbackDismiss') }))
    second.emitError(2, { status: 429 })
    expect(document.querySelector('[data-dsh-relay-fallback]')).toBeNull()
    const third = replace()
    second.emitError(3, { status: 503 })
    expect(document.querySelector('[data-dsh-relay-fallback]')).toBeNull()
    third.emitError(1, { status: 429 })
    expect(screen.getByText(translate('fallbackRateLimit'))).toBeTruthy()
  })

  it('checks the binding before a pending model change even if list notification is delayed', async () => {
    const setup = setupSessions()
    const pending = deferred<RelayStatusResponse>()
    act(() => { disposers.push(installRelayErrorFallback(setup.sessions, setup.modelDirectories, document, translate, () => pending.promise)) })
    setup.emitError(1, { status: 429 })
    fireEvent.click(screen.getByRole('button', { name: translate('fallbackAction') }))
    const replacement = setupSessions().sessions.binding('session-1' as never)
    vi.spyOn(setup.sessions, 'binding').mockReturnValue(replacement)
    await act(async () => { pending.resolve(configuredStatus) })
    expect(setup.select).not.toHaveBeenCalled()
    expect(document.querySelector('[data-dsh-relay-fallback]')).toBeNull()
  })

  it('reads only live deltas during a long stream and never promotes replayed errors after a reconnect', () => {
    const feed = new MutableSessionEventSource()
    const context = (seq: number, provider: string) => ({
      type: 'event', event: { seq, type: 'request/context', data: { provider } },
    }) as SessionEventLikeEntry
    const failure = (seq: number) => ({
      type: 'event', event: { seq, type: 'turn/end', data: { reason: { kind: 'error', error: { status: 429 } } } },
    }) as SessionEventLikeEntry
    feed.replace(Array.from({ length: 2_000 }, (_, seq) => context(seq, 'deepseek-official')), false)
    let fullWindowReads = 0
    const source: SessionEventSource = {
      subscribe: listener => feed.subscribe(listener),
      getSnapshot() {
        const snapshot = feed.getSnapshot()
        return {
          get entries() { fullWindowReads++; return snapshot.entries },
          change: snapshot.change, hasMore: snapshot.hasMore, revision: snapshot.revision,
        }
      },
    }
    const setup = setupSessions('deepseek-official', source)
    act(() => {
      disposers.push(installRelayAuthFailures(setup.sessions, document))
      disposers.push(installRelayErrorFallback(setup.sessions, setup.modelDirectories, document, translate))
      for (let i = 0; i < 100; i++) {
        feed.append({ type: 'transient', event: {
          type: 'assistant/live-chunk', seq: 1999.5, data: { attemptId: 'long-stream' },
        } } as SessionEventLikeEntry)
      }
      feed.settleAssistant('long-stream' as never)
    })
    expect(fullWindowReads).toBe(1)
    act(() => { feed.replace([context(2000, 'deepseek-official'), failure(2001)], true) })
    expect(document.querySelector('[data-dsh-relay-fallback]')).toBeNull()
    act(() => {
      feed.replace([failure(2002)], true)
      feed.prepend([context(2000, 'project-relay')], false)
      feed.append(failure(2003))
    })
    expect(document.querySelector('[data-dsh-relay-fallback]')).toBeNull()
    act(() => {
      feed.append(context(2004, 'deepseek-official'))
      feed.append(failure(2005))
    })
    expect(screen.getByText(translate('fallbackRateLimit'))).toBeTruthy()
    expect(fullWindowReads).toBe(1)
  })

  it.each([true, false])('cancels a dismissed switch while authorization is pending (configured %s)', async configured => {
    const setup = setupSessions()
    const pending = deferred<RelayStatusResponse>()
    const signIn = vi.fn()
    document.addEventListener(RELAY_SIGN_IN_REQUIRED_EVENT, signIn)
    disposers.push(() => document.removeEventListener(RELAY_SIGN_IN_REQUIRED_EVENT, signIn))
    act(() => { disposers.push(installRelayErrorFallback(setup.sessions, setup.modelDirectories, document, translate, () => pending.promise)) })
    setup.emitError(1, { status: 429 })
    fireEvent.click(screen.getByRole('button', { name: translate('fallbackAction') }))
    fireEvent.click(screen.getByRole('button', { name: translate('fallbackDismiss') }))
    await act(async () => { pending.resolve({ ...configuredStatus, configured }) })
    expect(setup.select).not.toHaveBeenCalled()
    expect(signIn).not.toHaveBeenCalled()
    expect(document.querySelector('[data-dsh-relay-fallback]')).toBeNull()
  })

  it('keeps the newer failure visible after an earlier model switch settles', async () => {
    const setup = setupSessions()
    const selection = deferred<{ ok: boolean }>()
    setup.select.mockReturnValueOnce(selection.promise)
    act(() => { disposers.push(installRelayErrorFallback(setup.sessions, setup.modelDirectories, document, translate, async () => configuredStatus)) })
    setup.emitError(1, { code: 'TIMEOUT' })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: translate('fallbackAction') })) })
    expect(setup.select).toHaveBeenCalledOnce()
    setup.emitError(2, { status: 429 })
    await act(async () => { selection.resolve({ ok: true }) })
    expect(screen.getByText(translate('fallbackRateLimit'))).toBeTruthy()
    expect(screen.queryByText(translate('fallbackSwitched'))).toBeNull()
  })

  it.each(['status', 'select', 'rejected'])('does not report a successful switch or auto-login on a %s failure', async failure => {
    const setup = setupSessions()
    const signIn = vi.fn()
    document.addEventListener(RELAY_SIGN_IN_REQUIRED_EVENT, signIn)
    disposers.push(() => document.removeEventListener(RELAY_SIGN_IN_REQUIRED_EVENT, signIn))
    if (failure === 'rejected') setup.select.mockResolvedValueOnce({ ok: false })
    if (failure === 'select') setup.select.mockRejectedValueOnce(new Error('connection closed'))
    const readStatus = async () => {
      if (failure === 'status') throw new Error('timeout')
      return configuredStatus
    }
    act(() => { disposers.push(installRelayErrorFallback(setup.sessions, setup.modelDirectories, document, translate, readStatus)) })
    setup.emitError(1, { status: 429 })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: translate('fallbackAction') })) })
    expect(signIn).not.toHaveBeenCalled()
    expect(screen.queryByText(translate('fallbackSwitched'))).toBeNull()
    expect(screen.getByText(translate(failure === 'status' ? 'errorLoad' : 'errorGeneric'))).toBeTruthy()
    expect((screen.getByRole('button', { name: translate('fallbackAction') }) as HTMLButtonElement).disabled).toBe(false)
  })

  it('classifies rate limit, quota, and timeout errors accurately', () => {
    expect(classifyFallbackError({ status: 429 })).toBe('rate-limit')
    expect(classifyFallbackError({ code: 'RATE_LIMIT' })).toBe('rate-limit')
    expect(classifyFallbackError({ status: 402 })).toBe('quota')
    expect(classifyFallbackError({ message: 'Insufficient balance in account' })).toBe('quota')
    expect(classifyFallbackError({ code: 'TIMEOUT' })).toBe('timeout')
    expect(classifyFallbackError({ status: 503 })).toBe('timeout')
    expect(classifyFallbackError({ code: 'AUTH', status: 401 })).toBeNull()
  })

  it('ignores non-matching or historical errors before mount', () => {
    const setup = setupSessions('deepseek-official')
    const entries = (setup.sessions.binding('session-1' as never) as SessionBinding).eventSource.getSnapshot().entries as unknown[]
    entries.push({ type: 'event', event: { seq: 1, type: 'turn/end', data: { turn: 1, reason: { kind: 'error', error: { status: 429 } } } } })
    act(() => {
      disposers.push(installRelayErrorFallback(setup.sessions, setup.modelDirectories, document, translate))
    })
    expect(document.querySelector('[data-dsh-relay-fallback]')).toBeNull()
    setup.emitError(2, { code: 'AUTH', status: 401 })
    expect(document.querySelector('[data-dsh-relay-fallback]')).toBeNull()
  })

  it('switches directly to bai when already configured and hides on dismiss', async () => {
    const setup = setupSessions('deepseek-official')
    const signInEvents = vi.fn()
    document.addEventListener(RELAY_SIGN_IN_REQUIRED_EVENT, signInEvents)
    disposers.push(() => document.removeEventListener(RELAY_SIGN_IN_REQUIRED_EVENT, signInEvents))

    const readStatus = vi.fn(async (): Promise<RelayStatusResponse> => ({
      ok: true,
      configured: true,
      profileConfigured: true,
      credentialConfigured: true,
      writable: true,
      modelCount: 1,
      models: [{ id: 'deepseek-flash', name: 'DeepSeek Flash' }],
    }))
    act(() => {
      disposers.push(installRelayErrorFallback(setup.sessions, setup.modelDirectories, document, translate, readStatus))
    })

    setup.emitError(1, { status: 429 })
    expect(await screen.findByText(translate('fallbackRateLimit'))).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: translate('fallbackAction') }))
    await waitFor(() => expect(setup.select).toHaveBeenCalledWith({ provider: 'project-relay', model: 'deepseek-flash' }))
    expect(await screen.findByText(translate('fallbackSwitched'))).toBeTruthy()
    expect(signInEvents).not.toHaveBeenCalled()

    // Dismissing silences subsequent errors in the same session.
    fireEvent.click(screen.getByRole('button', { name: translate('fallbackDismiss') }))
    expect(document.querySelector('[data-dsh-relay-fallback]')).toBeNull()
    setup.emitError(2, { code: 'TIMEOUT' })
    expect(document.querySelector('[data-dsh-relay-fallback]')).toBeNull()
  })

  it('dispatches sign-in prompt when unconfigured and ignores project-relay errors', async () => {
    const nonRelay = setupSessions('openai-codex')
    const signInEvents = vi.fn()
    document.addEventListener(RELAY_SIGN_IN_REQUIRED_EVENT, signInEvents)
    disposers.push(() => document.removeEventListener(RELAY_SIGN_IN_REQUIRED_EVENT, signInEvents))

    const readStatus = vi.fn(async (): Promise<RelayStatusResponse> => ({
      ok: true, configured: false, profileConfigured: false, credentialConfigured: false, writable: true, modelCount: 0, models: [],
    }))
    act(() => {
      disposers.push(installRelayErrorFallback(nonRelay.sessions, nonRelay.modelDirectories, document, translate, readStatus))
    })

    nonRelay.emitError(1, { message: 'insufficient quota' })
    expect(await screen.findByText(translate('fallbackQuota'))).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: translate('fallbackAction') }))
    await waitFor(() => expect(signInEvents).toHaveBeenCalledTimes(1))
    expect(document.querySelector('[data-dsh-relay-fallback]')).toBeNull()

    const relay = setupSessions('project-relay')
    act(() => {
      disposers.push(installRelayErrorFallback(relay.sessions, relay.modelDirectories, document, translate, readStatus))
    })
    relay.emitError(1, { status: 429 })
    expect(document.querySelector('[data-dsh-relay-fallback]')).toBeNull()
  })
})
