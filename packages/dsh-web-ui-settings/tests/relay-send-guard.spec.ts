/** @vitest-environment jsdom */
import type { SessionFace } from '@deepseek-ai/dsh-api-session-controller/client'
import type { ConversationController } from '@deepseek-ai/dsh-client-ui-conversation/client'
import { afterEach, expect, it, vi } from 'vitest'
import { deferred } from './deferred.ts'
import { relayEn, relayZh } from '../src/client/locales.ts'
import { installRelaySendGuard, readRelaySelection, RELAY_SIGN_IN_REQUIRED_EVENT } from '../src/client/relay-send-guard.ts'
import type { RelayStatusResponse } from '../src/relay-protocol.ts'

type Sender = Pick<ConversationController, 'sendSession'>
const status: RelayStatusResponse = { ok: true, configured: false, profileConfigured: false, credentialConfigured: false, writable: true, modelCount: 0, models: [], firstRun: true }
const disposers: Array<() => void> = []
afterEach(() => { disposers.splice(0).forEach(dispose => dispose()); vi.restoreAllMocks(); vi.unstubAllGlobals() })

function fixture(blank = true, provider?: string, defaultProvider?: string) {
  const state = { blank, next: provider ? { provider, model: 'fixture-model' } : null, default: defaultProvider ? { provider: defaultProvider, model: 'default-model' } : null }
  const session = { getSnapshot: () => state, projections: { faceOf: () => ({ getSnapshot: () => state }) } } as unknown as SessionFace
  const original = vi.fn<Sender['sendSession']>(async () => ({ kind: 'success' }))
  const conversation: Sender = { sendSession: original }
  const readStatus = vi.fn(async () => status)
  const required = vi.fn()
  document.addEventListener(RELAY_SIGN_IN_REQUIRED_EVENT, required)
  disposers.push(() => document.removeEventListener(RELAY_SIGN_IN_REQUIRED_EVENT, required))
  const readSelection = vi.fn(async () => state.next ?? state.default)
  const dispose = installRelaySendGuard(conversation, document, key => key === 'notSignedIn' ? '暂未登录' : key, readStatus, readSelection)
  disposers.push(dispose)
  const send = (signal?: AbortSignal) => conversation.sendSession(session, 'fixture prompt', [], 'queue', signal)
  return { state, session, original, conversation, readStatus, readSelection, required, dispose, send }
}

function available(...ids: string[]): RelayStatusResponse {
  return {
    ...status, configured: true, credentialConfigured: true, profileConfigured: true, firstRun: false,
    modelCount: ids.length, models: ids.map(id => ({ id, name: id })),
  }
}

it.each([
  ['session', 'deepseek-flash'], ['default', 'deepseek-v4-flash'], ['session', 'deepseek-v4.1-flash-preview'],
])('keeps a draft and attachments when the %s model %s is retired', async (source, model) => {
  const test = fixture(false)
  const saved = { provider: 'project-relay', model }
  if (source === 'session') test.state.next = saved
  else test.state.default = saved
  const catalog = available('claude-opus-4-6', 'deepseek-v4.1-flash')
  catalog.models[0]!.name = model
  test.readStatus.mockResolvedValue(catalog)
  const accept = vi.fn()
  const attachments = ['local-file'] as unknown as Parameters<Sender['sendSession']>[2]
  const result = await test.conversation.sendSession(test.session, 'original draft', attachments, 'steer', undefined, accept)
  expect(result).toEqual({ kind: 'error', text: 'errorRelayModelUnavailable' })
  expect(attachments).toEqual(['local-file'])
  expect(test.state.next ?? test.state.default).toEqual({ provider: 'project-relay', model })
  expect(test.original).not.toHaveBeenCalled()
  expect(test.required).not.toHaveBeenCalled()
  expect(accept).not.toHaveBeenCalled()
  expect(test.readStatus).toHaveBeenCalledOnce()
  test.state.next = { provider: 'project-relay', model: 'claude-opus-4-6' }
  expect(await test.send()).toEqual({ kind: 'success' })
  expect(test.original).toHaveBeenCalledOnce()
})

it('explains model unavailability and draft retention in both languages', () => {
  expect(relayZh.errorRelayModelUnavailable).toMatch(/模型.*草稿.*选择/)
  expect(relayEn.errorRelayModelUnavailable).toMatch(/model.*draft.*select/i)
})

it.each(['deepseek-flash', 'deepseek-v4-flash', 'deepseek-v4.1-flash', 'claude-opus-4-6'])(
  'keeps the exact explicitly selected model %s when the account still offers it', async model => {
    const test = fixture(false, 'project-relay')
    test.state.next!.model = model
    test.readStatus.mockResolvedValue(available('other', model))
    expect(await test.send()).toEqual({ kind: 'success' })
    expect(test.original).toHaveBeenCalledOnce()
    expect(test.state.next?.model).toBe(model)
  })

it.each([
  ['deepseek-flash', 'project-relay', 'deepseek-v4.1-flash', 'success'],
  ['deepseek-flash', 'official', 'unrelated', 'success'],
  ['deepseek-v4.1-flash', 'project-relay', 'deepseek-flash', 'error'],
])('checks a switch from %s to %s/%s during the status read', async (before, provider, model, result) => {
  const test = fixture(false, undefined, 'project-relay')
  test.state.default!.model = before
  test.readStatus.mockImplementation(async () => {
    test.state.next = { provider, model }
    return available('other', 'deepseek-v4.1-flash')
  })
  expect((await test.send()).kind).toBe(result)
  expect(test.original).toHaveBeenCalledTimes(result === 'success' ? 1 : 0)
  expect(test.required).not.toHaveBeenCalled()
})

it.each([
  available(), { ...available('other'), modelCount: 2 },
  { ...available('other'), models: [{ id: '', name: 'invalid' }] },
])('passes through incomplete or empty model metadata without assuming removal', async info => {
  const test = fixture(false, 'project-relay')
  test.readStatus.mockResolvedValue(info)
  expect(await test.send()).toEqual({ kind: 'success' })
  expect(test.original).toHaveBeenCalledOnce()
  expect(test.required).not.toHaveBeenCalled()
})

it('prioritizes a confirmed authentication failure over the missing model', async () => {
  const test = fixture(false, 'project-relay')
  test.readStatus.mockResolvedValue({ ...available('other'), sync: { phase: 'failed', error: 'relay-auth' } })
  expect(await test.send()).toEqual({ kind: 'error', text: '暂未登录' })
  expect(test.required).toHaveBeenCalledOnce()
  expect(test.original).not.toHaveBeenCalled()
})

it('does not promote bai or probe authorization on an untouched first send without a bai selection', async () => {
  const test = fixture()
  expect(await test.send()).toEqual({ kind: 'success' })
  expect(test.original).toHaveBeenCalledTimes(1)
  expect(test.readStatus).not.toHaveBeenCalled()
  expect(test.required).not.toHaveBeenCalled()
  expect(test.state.blank).toBe(true)
})

it('guides an unauthenticated default bai without explicit session selection and retains attachments', async () => {
  const test = fixture(true, undefined, 'project-relay')
  const attachments = ['retained-file'] as unknown as Parameters<Sender['sendSession']>[2]
  const accept = vi.fn()
  expect(await test.conversation.sendSession(test.session, 'retained draft', attachments, 'queue', undefined, accept)).toEqual({ kind: 'error', text: '暂未登录' })
  expect(accept).not.toHaveBeenCalled()
  expect(test.state.next).toBeNull()
  expect(attachments).toEqual(['retained-file'])
  expect(test.original).not.toHaveBeenCalled()
  expect(test.required).toHaveBeenCalledTimes(1)
})

it.each(['official', 'project-relay'])('preserves the SDK acceptance callback and original arguments for %s', async provider => {
  const test = fixture(false, provider)
  test.readStatus.mockResolvedValue({ ...status, configured: true })
  test.original.mockImplementation(async (...args) => {
    args[5]?.()
    return { kind: 'success' }
  })
  const accept = vi.fn()
  const args: Parameters<Sender['sendSession']> = [
    test.session, 'user draft', ['local-file'] as unknown as Parameters<Sender['sendSession']>[2],
    'steer', new AbortController().signal, accept,
  ]
  expect(await test.conversation.sendSession(...args)).toEqual({ kind: 'success' })
  expect(test.original).toHaveBeenCalledExactlyOnceWith(...args)
  expect(test.original.mock.contexts[0]).toBe(test.conversation)
  expect(accept).toHaveBeenCalledOnce()
})

it.each(['official', 'custom-provider'])('does not probe or block default %s without explicit session selection', async provider => {
  const test = fixture(true, undefined, provider)
  expect(await test.send()).toEqual({ kind: 'success' })
  expect(test.readStatus).not.toHaveBeenCalled()
  expect(test.required).not.toHaveBeenCalled()
})

it('passes through an authenticated default bai without explicit session selection', async () => {
  const test = fixture(true, undefined, 'project-relay')
  test.readStatus.mockResolvedValue({ ...status, configured: true })
  expect(await test.send()).toEqual({ kind: 'success' })
  expect(test.original).toHaveBeenCalledTimes(1)
  expect(test.required).not.toHaveBeenCalled()
})

it('preserves sends when the official directory is unavailable', async () => {
  const test = fixture()
  test.readSelection.mockRejectedValue(new Error('directory unavailable'))
  expect(await test.send()).toEqual({ kind: 'success' })
  expect(test.readStatus).not.toHaveBeenCalled()
})

it.each(['project-relay', 'official'])('uses the explicit %s selection immediately while the directory reconnects', async provider => {
  const test = fixture(false, provider)
  const pending = deferred<void>()
  const load = vi.fn(() => pending.promise)
  const directory = { store: { getSnapshot: () => ({ current: null }) }, load }
  test.readSelection.mockImplementation(() => readRelaySelection(test.session, () => directory))
  const accept = vi.fn()
  try {
    const result = await test.conversation.sendSession(test.session, 'draft', [], 'queue', undefined, accept)
    expect(load).not.toHaveBeenCalled()
    expect(result.kind).toBe(provider === 'project-relay' ? 'error' : 'success')
    expect(test.original).toHaveBeenCalledTimes(provider === 'project-relay' ? 0 : 1)
    expect(test.readStatus).toHaveBeenCalledTimes(provider === 'project-relay' ? 1 : 0)
    expect(accept).not.toHaveBeenCalled()
  } finally { pending.resolve() }
})

it('honors a newer explicit provider when a stale default finishes loading for the same session', async () => {
  const test = fixture(true)
  const pending = deferred<void>()
  let current = test.state.default
  const directory = { store: { getSnapshot: () => ({ current }) }, load: () => pending.promise }
  test.readSelection.mockImplementation(() => readRelaySelection(test.session, () => directory))
  const send = test.send()
  test.state.next = { provider: 'official', model: 'chosen' }
  current = { provider: 'project-relay', model: 'previous-default' }
  pending.resolve()
  expect(await send).toEqual({ kind: 'success' })
  expect(test.readStatus).not.toHaveBeenCalled()
  expect(test.required).not.toHaveBeenCalled()
  expect(test.original).toHaveBeenCalledOnce()
})

it('keeps the rejected default draft when reconnect temporarily clears the directory selection', async () => {
  const test = fixture(false, undefined, 'project-relay')
  test.readSelection.mockResolvedValueOnce(test.state.default).mockResolvedValueOnce(null)
  const accept = vi.fn()
  const result = await test.conversation.sendSession(test.session, 'retain draft', [], 'queue', undefined, accept)
  expect(result).toEqual({ kind: 'error', text: '暂未登录' })
  expect(accept).not.toHaveBeenCalled()
  expect(test.original).not.toHaveBeenCalled()
  expect(test.required).toHaveBeenCalledOnce()
})

it('does not reuse access across sessions or dispatch a cancelled delayed selection', async () => {
  const test = fixture(true)
  const controller = new AbortController()
  const pending = deferred<typeof test.state.next>()
  test.readSelection.mockReturnValueOnce(pending.promise)
  const cancelled = test.send(controller.signal)
  controller.abort()
  await expect(cancelled).rejects.toThrow()
  test.state.next = { provider: 'project-relay', model: 'new' }
  test.readStatus.mockResolvedValueOnce({ ...status, configured: true }).mockResolvedValueOnce(status)
  const other = { ...test.session, sessionId: 'different-session' } as unknown as SessionFace
  expect(await test.conversation.sendSession(other, 'separate request', [], 'queue')).toEqual({ kind: 'success' })
  pending.resolve(test.state.next)
  expect(await test.send()).toEqual({ kind: 'error', text: '暂未登录' })
  expect(test.original).toHaveBeenCalledExactlyOnceWith(other, 'separate request', [], 'queue')
  expect(test.readStatus).toHaveBeenCalledTimes(2)
  expect(test.required).toHaveBeenCalledOnce()
})

it.each(['official', 'openai-codex', 'custom-provider'])('does not probe or block an explicit %s selection', async provider => {
  const test = fixture(true, provider)
  expect(await test.send()).toEqual({ kind: 'success' })
  expect(test.original).toHaveBeenCalledTimes(1)
  expect(test.readStatus).not.toHaveBeenCalled()
  expect(test.required).not.toHaveBeenCalled()
})

it('preserves an existing conversation without an explicit selection', async () => {
  const test = fixture(false)
  await test.send()
  expect(test.original).toHaveBeenCalledTimes(1)
  expect(test.readStatus).not.toHaveBeenCalled()
})

it('preserves existing configured users on blank conversations', async () => {
  const test = fixture()
  test.readStatus.mockResolvedValue({ ...status, firstRun: false })
  await test.send()
  expect(test.original).toHaveBeenCalledTimes(1)
  expect(test.required).not.toHaveBeenCalled()
})

it('preserves this, text, attachments, mode, signal and result for connected bai', async () => {
  const test = fixture(false, 'project-relay')
  test.readStatus.mockResolvedValue({ ...status, configured: true })
  const attachments = ['attachment-fixture'] as unknown as Parameters<Sender['sendSession']>[2]
  const signal = new AbortController().signal
  const outcome = { kind: 'success' as const, text: 'original result' }
  test.original.mockResolvedValue(outcome)
  expect(await test.conversation.sendSession(test.session, 'unchanged text', attachments, 'steer', signal)).toBe(outcome)
  expect(test.original.mock.contexts[0]).toBe(test.conversation)
  expect(test.original).toHaveBeenCalledExactlyOnceWith(test.session, 'unchanged text', attachments, 'steer', signal)
})

it.each([undefined, 'relay-auth'])('guides a selected bai route with missing access (%s)', async error => {
  const test = fixture(false, 'project-relay')
  test.readStatus.mockResolvedValue({ ...status, firstRun: false, sync: { phase: 'failed', error } })
  expect((await test.send()).kind).toBe('error')
  expect(test.required).toHaveBeenCalledTimes(1)
  expect(test.original).not.toHaveBeenCalled()
})

it('does not turn metadata failures into send failures', async () => {
  const test = fixture(false, 'project-relay')
  test.readStatus.mockRejectedValue(new Error('unavailable metadata'))
  await test.send()
  expect(test.original).toHaveBeenCalledTimes(1)
  expect(test.required).not.toHaveBeenCalled()
})

it.each([false, true])('keeps a draft during an account change unless the session explicitly left the relay (%s)', async switched => {
  const test = fixture(false, 'project-relay')
  test.dispose()
  const post = vi.fn(async () => {
    if (switched) test.state.next = { provider: 'official', model: 'chosen' }
    return Response.json({ ok: false, code: 'configuration-changed' }, { status: 409 })
  })
  vi.stubGlobal('fetch', post)
  disposers.push(installRelaySendGuard(test.conversation, document, (key?: string) => key ?? 'notSignedIn'))
  const accept = vi.fn()
  const attachments = ['keep-local'] as unknown as Parameters<Sender['sendSession']>[2]
  const result = await test.conversation.sendSession(test.session, 'draft for account A', attachments, 'queue', undefined, accept)
  expect(result).toEqual(switched ? { kind: 'success' } : { kind: 'error', text: 'errorRelayChanged' })
  expect(post).toHaveBeenCalledOnce()
  expect(test.original).toHaveBeenCalledTimes(switched ? 1 : 0)
  expect(test.required).not.toHaveBeenCalled()
  expect(accept).not.toHaveBeenCalled()
  expect(attachments).toEqual(['keep-local'])
})

it('respects a model switch while checking access', async () => {
  const test = fixture(true, undefined, 'project-relay')
  test.readStatus.mockImplementation(async () => { test.state.next = { provider: 'custom-provider', model: 'changed' }; return status })
  await test.send()
  expect(test.original).toHaveBeenCalledTimes(1)
  expect(test.required).not.toHaveBeenCalled()
})

it('does not open login for an already cancelled send', async () => {
  const test = fixture()
  const controller = new AbortController()
  controller.abort()
  await expect(test.send(controller.signal)).rejects.toThrow()
  expect(test.readStatus).not.toHaveBeenCalled()
  expect(test.required).not.toHaveBeenCalled()
  expect(test.original).not.toHaveBeenCalled()
})

it('does not open login if cancelled during the status request', async () => {
  const test = fixture(false, 'project-relay')
  const controller = new AbortController()
  test.readStatus.mockImplementation(async () => { controller.abort(); return status })
  await expect(test.send(controller.signal)).rejects.toThrow()
  expect(test.required).not.toHaveBeenCalled()
  expect(test.original).not.toHaveBeenCalled()
})

it('retains a rejected draft without opening a global sign-in for a session left during preflight', async () => {
  const test = fixture(false, 'project-relay')
  test.dispose()
  const pending = deferred<RelayStatusResponse>()
  let visible = true
  const read = vi.fn(() => pending.promise)
  disposers.push(installRelaySendGuard(test.conversation, document, () => '暂未登录', read, test.readSelection,
    session => visible && session === test.session))
  const accept = vi.fn()
  const send = test.conversation.sendSession(test.session, 'retained prompt', [], 'queue', undefined, accept)
  await vi.waitFor(() => expect(read).toHaveBeenCalledOnce())
  visible = false
  pending.resolve(status)
  expect(await send).toEqual({ kind: 'error', text: '暂未登录' })
  expect(test.original).not.toHaveBeenCalled()
  expect(accept).not.toHaveBeenCalled()
  expect(test.required).not.toHaveBeenCalled()
  visible = true
  expect(await test.send()).toEqual({ kind: 'error', text: '暂未登录' })
  expect(test.required).toHaveBeenCalledOnce()
})

it('releases a cancelled send while authorization metadata is still pending', async () => {
  const test = fixture(false, 'project-relay')
  const controller = new AbortController()
  const pending = deferred<RelayStatusResponse>()
  test.readStatus.mockReturnValueOnce(pending.promise)
  const send = test.send(controller.signal)
  await vi.waitFor(() => expect(test.readStatus).toHaveBeenCalledOnce())
  controller.abort()
  try {
    await expect(Promise.race([send, new Promise(resolve => setTimeout(resolve, 150))])).rejects.toThrow()
  } finally { pending.resolve(status) }
  expect(test.required).not.toHaveBeenCalled()
  expect(test.original).not.toHaveBeenCalled()
})

it.each([false, true])('keeps a known rejected draft during a stalled recheck unless the session switched provider (%s)', async switched => {
  vi.useFakeTimers()
  const test = fixture(false, 'project-relay')
  const pending = deferred<typeof test.state.next>()
  test.readSelection.mockResolvedValueOnce(test.state.next).mockImplementationOnce(() => {
    if (switched) test.state.next = { provider: 'other', model: 'another' }
    return pending.promise
  })
  try {
    const send = test.send()
    await vi.advanceTimersByTimeAsync(3_000)
    expect((await send).kind).toBe(switched ? 'success' : 'error')
    expect(test.original).toHaveBeenCalledTimes(switched ? 1 : 0)
    expect(test.required).toHaveBeenCalledTimes(switched ? 0 : 1)
  } finally {
    pending.resolve(test.state.next)
    vi.useRealTimers()
  }
})

it('hands the request to the host exactly once if the advisory status read stalls', async () => {
  vi.useFakeTimers()
  const test = fixture(false, 'project-relay')
  const pending = deferred<RelayStatusResponse>()
  test.readStatus.mockReturnValueOnce(pending.promise)
  try {
    const send = test.send()
    await vi.advanceTimersByTimeAsync(3_000)
    expect(test.original).toHaveBeenCalledOnce()
    pending.resolve(status)
    expect(await send).toEqual({ kind: 'success' })
    expect(test.original).toHaveBeenCalledOnce()
    expect(test.required).not.toHaveBeenCalled()
  } finally { pending.resolve(status); vi.useRealTimers() }
})

it('unloads while awaiting metadata without capturing another plugin hook', async () => {
  const test = fixture(false, 'project-relay')
  const guarded = test.conversation.sendSession
  const later = vi.fn<Sender['sendSession']>(function (this: Sender, ...args) { return guarded.apply(this, args) })
  test.conversation.sendSession = later
  test.readStatus.mockImplementation(async () => { test.dispose(); return status })
  await test.send()
  expect(test.conversation.sendSession).toBe(later)
  expect(test.original).toHaveBeenCalledTimes(1)
  expect(test.required).not.toHaveBeenCalled()
  await test.send()
  expect(test.readStatus).toHaveBeenCalledTimes(1)
  expect(test.original).toHaveBeenCalledTimes(2)
})

it('restores the original hook when still the current owner', () => {
  const test = fixture()
  test.dispose()
  expect(test.conversation.sendSession).toBe(test.original)
})

it('reads the browser projection face directly when no selection resolver is supplied', async () => {
  const test = fixture(false, 'project-relay')
  test.dispose()
  disposers.push(installRelaySendGuard(test.conversation, document, () => '暂未登录', test.readStatus))
  expect(await test.send()).toEqual({ kind: 'error', text: '暂未登录' })
  expect(test.original).not.toHaveBeenCalled()
  expect(test.required).toHaveBeenCalledOnce()
  test.state.next = { provider: 'official', model: 'switched' }
  expect(await test.send()).toEqual({ kind: 'success' })
  expect(test.original).toHaveBeenCalledOnce()
  expect(test.readStatus).toHaveBeenCalledOnce()
})

it.each([
  // These are Agent wire views: next is pending ?? lastUsed, not host pending.
  ['pending relay overrides last-used official', { next: { provider: 'project-relay', model: 'new' }, lastUsed: { provider: 'official', model: 'old' } }, true],
  ['pending official overrides last-used relay', { next: { provider: 'official', model: 'new' }, lastUsed: { provider: 'project-relay', model: 'old' } }, false],
  ['no pending selection retains last-used relay', { next: { provider: 'project-relay', model: 'old' }, lastUsed: { provider: 'project-relay', model: 'old' } }, true],
  ['blank session has no recorded selection', { next: null, lastUsed: null }, false],
] as const)('honors the actual SDK wire view: %s', async (_name, projection, blocked) => {
  const test = fixture()
  test.dispose()
  const session = { projections: { faceOf: (key: string) => {
    expect(key).toBe('modelSelection')
    return { getSnapshot: () => projection }
  } } } as unknown as SessionFace
  disposers.push(installRelaySendGuard(test.conversation, document, () => '暂未登录', test.readStatus))
  expect((await test.conversation.sendSession(session, 'retained prompt', [], 'queue')).kind).toBe(blocked ? 'error' : 'success')
  expect(test.readStatus).toHaveBeenCalledTimes(blocked ? 1 : 0)
  expect(test.required).toHaveBeenCalledTimes(blocked ? 1 : 0)
  expect(test.original).toHaveBeenCalledTimes(blocked ? 0 : 1)
})
