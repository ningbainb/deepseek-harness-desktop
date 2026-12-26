/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { installRelayModelEntrances, RelayAccessDialog } from '../src/client/relay-model-entrances.tsx'
import { relayZh, type RelayLocaleKey } from '../src/client/locales.ts'
import { RELAY_CONNECT_CANCEL_PATH, RELAY_CONNECT_PATH, RELAY_CONNECT_STATUS_PATH, RELAY_STATUS_PATH, RELAY_REFRESH_PATH, RELAY_WALLET_URL } from '../src/relay-protocol.ts'

const translate = (key: RelayLocaleKey) => relayZh[key]
const status = { ok: true, configured: false, profileConfigured: false, credentialConfigured: false, writable: true, modelCount: 0, models: [], firstRun: true }
const connectionUrl = 'https://api.1521003.xyz/dsh-desktop-connect.html#port=12345&state=public-test-state'
const disposers: Array<() => void> = []
afterEach(() => {
  act(() => { disposers.splice(0).forEach(dispose => dispose()) })
  cleanup()
  document.body.replaceChildren()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function fixture(configured = false) {
  const open = vi.fn(async () => true)
  vi.stubGlobal('dshDesktop', { openExternalUrl: open })
  const requests = vi.fn(async (input: unknown) => {
    if (input === RELAY_STATUS_PATH) return new Response(JSON.stringify({ ...status, configured, firstRun: !configured }))
    if (input === RELAY_CONNECT_PATH || input === RELAY_CONNECT_STATUS_PATH) return new Response(JSON.stringify({ ok: true, connection: { phase: 'pending', url: connectionUrl } }))
    return new Response(JSON.stringify({ ok: true, modelCount: 1, models: [{ id: 'available-model', name: 'Available Model' }] }))
  })
  vi.stubGlobal('fetch', requests)
  return { open, requests }
}

function delayedResponse() {
  let resolve!: (value: Response) => void
  const promise = new Promise<Response>(release => { resolve = release })
  return { promise, resolve }
}

it('does not open the browser on passive installation and disposes its document entry', () => {
  const { open, requests } = fixture()
  act(() => { disposers.push(installRelayModelEntrances(document, translate)) })
  expect(open).not.toHaveBeenCalled()
  expect(requests).not.toHaveBeenCalled()
  expect(document.querySelector('[data-dsh-relay-access-root]')).toBeTruthy()
  act(() => { disposers.splice(0).forEach(dispose => dispose()) })
  expect(document.querySelector('[data-dsh-relay-access-root]')).toBeNull()
})

it.each([undefined, 'official', 'third-party'])('a fresh user entering a non-bai picker (%s) is not prompted or probed', async provider => {
  const { open, requests } = fixture()
  const button = document.createElement('button')
  button.dataset.dshRelayModelEntry = 'true'
  if (provider) button.dataset.dshRelayProvider = provider
  button.textContent = '选择模型'
  document.body.append(button)
  const native = vi.fn()
  button.addEventListener('click', native)
  act(() => { disposers.push(installRelayModelEntrances(document, translate)) })
  fireEvent.click(button)
  await act(async () => { await Promise.resolve() })
  expect(native).toHaveBeenCalledOnce()
  expect(requests).not.toHaveBeenCalled()
  expect(open).not.toHaveBeenCalled()
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('an unauthenticated user choosing bai sees featured models first and opens browser only on CTA click', async () => {
  const { open, requests } = fixture()
  const popup = vi.spyOn(window, 'open')
  document.body.innerHTML = '<button data-dsh-relay-model-entry="true" data-dsh-relay-provider="project-relay">选择模型</button>'
  act(() => { disposers.push(installRelayModelEntrances(document, translate)) })
  fireEvent.click(screen.getByText('选择模型'))
  const dialog = await screen.findByRole('dialog', { name: translate('accessTitle') })
  expect(dialog).toBeTruthy()
  expect(dialog.querySelector('[data-relay-featured-models="true"]')).toBeTruthy()
  expect(open).not.toHaveBeenCalled()
  const connectButton = screen.getByRole('button', { name: translate('connect') }) as HTMLButtonElement
  await waitFor(() => expect(connectButton.disabled).toBe(false))
  fireEvent.click(connectButton)
  await waitFor(() => expect(open).toHaveBeenCalledExactlyOnceWith(connectionUrl))
  expect(screen.getByText(translate('waitingBrowser'))).toBeTruthy()
  expect(screen.queryByRole('button', { name: translate('connect') })).toBeNull()
  expect(dialog.querySelector('[data-relay-featured-models]')).toBeNull()
  expect(screen.getByRole('button', { name: translate('continueBrowser') })).toBeTruthy()
  expect(requests.mock.calls.filter(([path]) => path === RELAY_STATUS_PATH)).toHaveLength(1)
  fireEvent.click(screen.getByText('选择模型'))
  expect(open).toHaveBeenCalledTimes(1)
  expect(popup).not.toHaveBeenCalled()
  expect(requests.mock.calls.filter(([path]) => path === RELAY_CONNECT_PATH)).toHaveLength(1)
})

it('preserves a returning user model interaction without intercepting it', async () => {
  const { open } = fixture(true)
  document.body.innerHTML = '<button data-dsh-relay-model-entry="true" data-dsh-relay-provider="third-party">Custom model</button>'
  const native = vi.fn()
  document.querySelector('button')!.addEventListener('click', native)
  act(() => { disposers.push(installRelayModelEntrances(document, translate)) })
  fireEvent.click(screen.getByText('Custom model'))
  await act(async () => { await Promise.resolve() })
  expect(native).toHaveBeenCalledOnce()
  expect(open).not.toHaveBeenCalled()
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('lets an unauthenticated bai user open the ordinary chooser to select another provider', async () => {
  const { open, requests } = fixture()
  document.body.innerHTML = '<button aria-haspopup="menu" data-dsh-relay-model-entry="true" data-dsh-relay-provider="project-relay">选择模型</button>'
  const native = vi.fn()
  document.querySelector('button')!.addEventListener('click', native)
  act(() => { disposers.push(installRelayModelEntrances(document, translate)) })
  fireEvent.click(screen.getByText('选择模型'))
  await act(async () => { await Promise.resolve() })
  expect(native).toHaveBeenCalledOnce()
  expect(requests).not.toHaveBeenCalled()
  expect(open).not.toHaveBeenCalled()
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('shows explicit bai access while configured, with top-up and refresh but no automatic payment or browser', async () => {
  const { open, requests } = fixture(true)
  document.body.innerHTML = '<button data-dsh-relay-connect="true">bai entry</button>'
  act(() => { disposers.push(installRelayModelEntrances(document, translate)) })
  fireEvent.click(screen.getByText('bai entry'))
  expect(await screen.findByText(translate('statusReady'))).toBeTruthy()
  expect(open).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: translate('openWallet') }))
  expect(open).toHaveBeenCalledExactlyOnceWith(RELAY_WALLET_URL)
  fireEvent.click(screen.getByRole('button', { name: translate('refreshModels') }))
  await waitFor(() => expect(requests.mock.calls.some(([path]) => path === RELAY_REFRESH_PATH)).toBe(true))
})

it('does not authorize a read-only surface and reports refusal to open the browser', async () => {
  const { open, requests } = fixture()
  requests.mockImplementation(async () => new Response(JSON.stringify({ ...status, writable: false })))
  render(<RelayAccessDialog t={translate} onClose={() => {}} autoConnect />)
  expect(await screen.findByText(translate('readonly'))).toBeTruthy()
  expect(open).not.toHaveBeenCalled()
  expect(requests.mock.calls.every(([path]) => path === RELAY_STATUS_PATH)).toBe(true)
})

it('runtime AUTH prompts login even when a rejected Key is still stored locally', async () => {
  const { open } = fixture(true)
  render(<RelayAccessDialog t={translate} onClose={() => {}} autoConnect forceAuth />)
  await waitFor(() => expect(open).toHaveBeenCalledExactlyOnceWith(connectionUrl))
  expect(screen.queryByText(translate('statusReady'))).toBeNull()
  expect(screen.getByText(translate('notSignedIn'))).toBeTruthy()
  expect(screen.queryByRole('button', { name: translate('refreshModels') })).toBeNull()
  expect(screen.getByRole('button', { name: translate('openWallet') })).toBeTruthy()
})

it('distinguishes a stale catalog from rejected access without opening a browser on refresh', async () => {
  const { requests, open } = fixture(true)
  let failure = 'relay-server'
  const account = { ...status, configured: true, profileConfigured: true, credentialConfigured: true,
    sync: { phase: 'ready' as const, updatedAt: Date.UTC(2026, 11, 25, 16, 30) },
    models: [{ id: 'one', name: 'One' }], modelCount: 1 }
  requests.mockImplementation(async path => path === RELAY_REFRESH_PATH
    ? Response.json({ ok: false, code: failure }, { status: 502 })
    : Response.json({ ...account, configured: failure !== 'relay-auth', sync: { phase: 'failed', error: failure } }))
  render(<RelayAccessDialog t={translate} onClose={() => {}} autoConnect={false} initialStatus={{ ...account, ok: true }} />)
  expect(screen.getByRole('status').querySelector('time')?.dateTime).toBe('2026-12-25T16:30:00.000Z')
  expect(screen.getByText(translate('modelCount').replace('{count}', '1'))).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: translate('refreshModels') }))
  await screen.findByText(translate('statusCachedModels'))
  expect(screen.queryByText(translate('statusReady'))).toBeNull()
  expect(screen.getByText(translate('errorRelayServer'))).toBeTruthy()
  expect(screen.getByText(translate('modelCount').replace('{count}', '1'))).toBeTruthy()
  expect(screen.getByRole('status').querySelector('time')?.dateTime).toBe('2026-12-25T16:30:00.000Z')
  failure = 'relay-auth'
  fireEvent.click(screen.getByRole('button', { name: translate('refreshModels') }))
  await screen.findByText(translate('statusSignInAgain'))
  expect(screen.getByRole('button', { name: translate('reconnect') })).toBeTruthy()
  expect(screen.queryByRole('button', { name: translate('refreshModels') })).toBeNull()
  expect(screen.queryByText(translate('statusCachedModels'))).toBeNull()
  expect(screen.getByRole('status').querySelector('time')).toBeNull()
  expect(open).not.toHaveBeenCalled()
})

it('recovers a failed local status read from the dialog without triggering authorization', async () => {
  const { requests, open } = fixture(true)
  requests.mockRejectedValueOnce(new Error('host is starting'))
  render(<RelayAccessDialog t={translate} onClose={() => {}} autoConnect={false} />)
  fireEvent.click(await screen.findByRole('button', { name: translate('retryStatus') }))
  await screen.findByText(translate('statusReady'))
  expect(screen.queryByRole('alert')).toBeNull()
  expect(open).not.toHaveBeenCalled()
})

it.each([false, true])('drops stale account details and allows explicit retry after a status conflict (refresh %s)', async refreshing => {
  const { requests, open } = fixture(true)
  const conflict = () => Response.json({ ok: false, code: 'configuration-changed' }, { status: 409 })
  if (refreshing) requests.mockResolvedValueOnce(conflict())
  requests.mockResolvedValueOnce(conflict())
  render(<RelayAccessDialog t={translate} onClose={() => {}} autoConnect
    initialStatus={refreshing ? { ...status, ok: true, configured: true } : undefined} />)
  if (refreshing) fireEvent.click(screen.getByRole('button', { name: translate('refreshModels') }))
  await screen.findByText(translate('errorRelayChanged'))
  expect(screen.queryByText(translate('statusReady'))).toBeNull()
  expect(screen.queryByRole('button', { name: translate('refreshModels') })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: translate('retryStatus') }))
  await screen.findByText(translate('statusReady'))
  expect(requests.mock.calls.filter(([path]) => path === RELAY_STATUS_PATH)).toHaveLength(2)
  expect(open).not.toHaveBeenCalled()
})

it('retains a usable continue link after the system browser rejects the first open', async () => {
  const { open, requests } = fixture()
  open.mockResolvedValueOnce(false)
  render(<RelayAccessDialog t={translate} onClose={() => {}} autoConnect />)
  expect(await screen.findByText(translate('errorOpenBrowser'))).toBeTruthy()
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: translate('continueBrowser') })) })
  expect(screen.queryByText(translate('errorOpenBrowser'))).toBeNull()
  expect(open.mock.calls).toEqual([[connectionUrl], [connectionUrl]])
  expect(requests.mock.calls.filter(([path]) => path === RELAY_CONNECT_PATH)).toHaveLength(1)
  expect(document.body.textContent).not.toContain('private-api-key')
})

it('reconciles once on return and keeps the authorized state after a delayed profile response', async () => {
  const { open, requests } = fixture()
  let releaseStatus!: (response: Response) => void
  const delayedStatus = new Promise<Response>(resolve => { releaseStatus = resolve })
  let profileReads = 0
  requests.mockImplementation(async path => {
    if (path === RELAY_STATUS_PATH) return ++profileReads === 1 ? Response.json(status) : delayedStatus
    if (path === RELAY_CONNECT_STATUS_PATH) return Response.json({ ok: true, connection: { phase: 'connected' } })
    return Response.json({ ok: true, connection: { phase: 'pending', url: connectionUrl } })
  })
  document.body.innerHTML = '<button data-dsh-relay-connect="true">bai</button>'
  const entry = screen.getByRole('button', { name: 'bai' })
  entry.focus()
  act(() => { disposers.push(installRelayModelEntrances(document, translate)) })
  fireEvent.click(entry)
  await waitFor(() => expect(open).toHaveBeenCalledOnce())
  act(() => { window.dispatchEvent(new Event('focus')); window.dispatchEvent(new Event('focus')) })
  expect(requests.mock.calls.filter(([path]) => path === RELAY_CONNECT_STATUS_PATH)).toHaveLength(1)
  await waitFor(() => expect(profileReads).toBe(2))
  await act(async () => { releaseStatus(Response.json({ ...status, configured: true })) })
  expect(requests.mock.calls.filter(([path]) => path === RELAY_CONNECT_STATUS_PATH)).toHaveLength(1)
  expect(screen.getByText(translate('connected'))).toBeTruthy()
  expect(screen.queryByRole('button', { name: translate('connect') })).toBeNull()
  expect(screen.getByRole('button', { name: translate('refreshModels') })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: translate('returnToDsh') }))
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(document.activeElement).toBe(entry)
})

it('includes the connection details disclosure in the modal keyboard loop', async () => {
  fixture(true)
  render(<RelayAccessDialog t={translate} onClose={() => {}} autoConnect={false} />)
  await screen.findByText(translate('statusReady'))
  const close = screen.getByRole('button', { name: translate('closeAccess') })
  const details = screen.getByText(translate('detailsSummary'))
  close.focus()
  fireEvent.keyDown(close, { key: 'Tab', shiftKey: true })
  expect(document.activeElement).toBe(details)
  fireEvent.keyDown(details, { key: 'Tab' })
  expect(document.activeElement).toBe(close)
})

it('opens the handoff once when the host supplies its URL after the initial connect response', async () => {
  const { open, requests } = fixture()
  requests.mockImplementation(async path => {
    if (path === RELAY_STATUS_PATH) return Response.json(status)
    const connection = path === RELAY_CONNECT_PATH ? { phase: 'starting' } : { phase: 'pending', url: connectionUrl }
    return Response.json({ ok: true, connection })
  })
  render(<RelayAccessDialog t={translate} onClose={() => {}} autoConnect />)
  await screen.findByText(translate('waitingBrowser'))
  expect(open).not.toHaveBeenCalled()
  fireEvent.focus(window)
  await waitFor(() => expect(open).toHaveBeenCalledExactlyOnceWith(connectionUrl))
  await act(async () => { fireEvent.focus(window) })
  expect(open).toHaveBeenCalledTimes(1)
  expect(requests.mock.calls.filter(([path]) => path === RELAY_CONNECT_PATH)).toHaveLength(1)
})

it('handles focus returning during the browser handoff before the first scheduled poll', async () => {
  const { open, requests } = fixture()
  requests.mockImplementation(async path => {
    if (path === RELAY_STATUS_PATH) return Response.json(status)
    if (path === RELAY_CONNECT_STATUS_PATH) return Response.json({ ok: true, connection: { phase: 'connected' } })
    return Response.json({ ok: true, connection: { phase: 'pending', url: connectionUrl } })
  })
  open.mockImplementation(async () => {
    window.dispatchEvent(new Event('focus'))
    return true
  })
  await act(async () => { render(<RelayAccessDialog t={translate} onClose={() => {}} autoConnect />) })
  expect(open).toHaveBeenCalledExactlyOnceWith(connectionUrl)
  expect(requests.mock.calls.filter(([path]) => path === RELAY_CONNECT_STATUS_PATH)).toHaveLength(1)
  expect(screen.getByText(translate('connected'))).toBeTruthy()
})

it('coalesces focus during a pending check without losing a delayed browser URL', async () => {
  const { open, requests } = fixture()
  const first = delayedResponse()
  let checks = 0
  requests.mockImplementation(async path => {
    if (path === RELAY_STATUS_PATH) return Response.json(status)
    if (path === RELAY_CONNECT_PATH) return Response.json({ ok: true, connection: { phase: 'starting' } })
    if (++checks === 1) return first.promise
    return Response.json({ ok: true, connection: { phase: 'pending', url: connectionUrl } })
  })
  await act(async () => { render(<RelayAccessDialog t={translate} onClose={() => {}} autoConnect />) })
  for (let i = 0; i < 3; i++) fireEvent.focus(window)
  expect(checks).toBe(1)
  expect(open).not.toHaveBeenCalled()
  await act(async () => { first.resolve(Response.json({ ok: true, connection: { phase: 'starting' } })) })
  expect(checks).toBe(2)
  expect(open).toHaveBeenCalledExactlyOnceWith(connectionUrl)
  expect(screen.getByRole('button', { name: translate('continueBrowser') })).toBeTruthy()
})

it('drops a queued return and delayed login URL when the dialog closes', async () => {
  const { open, requests } = fixture()
  const first = delayedResponse()
  requests.mockImplementation(async path => {
    if (path === RELAY_STATUS_PATH) return Response.json(status)
    if (path === RELAY_CONNECT_PATH) return Response.json({ ok: true, connection: { phase: 'starting' } })
    return first.promise
  })
  const view = render(<RelayAccessDialog t={translate} onClose={() => {}} autoConnect />)
  await screen.findByText(translate('waitingBrowser'))
  fireEvent.focus(window)
  fireEvent.focus(window)
  view.unmount()
  await act(async () => { first.resolve(Response.json({ ok: true, connection: { phase: 'pending', url: connectionUrl } })) })
  expect(requests.mock.calls.filter(([path]) => path === RELAY_CONNECT_STATUS_PATH)).toHaveLength(1)
  expect(open).not.toHaveBeenCalled()
})

it('deduplicates cancellation and ignores a delayed response after a new browser login begins', async () => {
  const { open, requests } = fixture()
  const settleRelayBrowser = vi.fn(async () => true)
  vi.stubGlobal('dshDesktop', { openExternalUrl: open, settleRelayBrowser })
  const oldCancel = delayedResponse()
  let starts = 0
  requests.mockImplementation(async path => {
    if (path === RELAY_STATUS_PATH) return Response.json(status)
    if (path === RELAY_CONNECT_CANCEL_PATH) return oldCancel.promise
    if (path === RELAY_CONNECT_STATUS_PATH) return Response.json({ ok: true, connection: { phase: 'cancelled' } })
    return Response.json({ ok: true, connection: { phase: 'pending', url: connectionUrl + ++starts } })
  })
  render(<RelayAccessDialog t={translate} onClose={() => {}} autoConnect />)
  const cancel = await screen.findByRole('button', { name: translate('cancelConnect') })
  fireEvent.click(cancel)
  fireEvent.click(cancel)
  expect(requests.mock.calls.filter(([path]) => path === RELAY_CONNECT_CANCEL_PATH)).toHaveLength(1)
  fireEvent.focus(window)
  fireEvent.click(await screen.findByRole('button', { name: translate('connect') }))
  await screen.findByRole('button', { name: translate('cancelConnect') })
  await act(async () => { oldCancel.resolve(Response.json({ ok: true, connection: { phase: 'cancelled' } })) })
  expect(screen.getByRole('button', { name: translate('cancelConnect') })).toBeTruthy()
  expect(settleRelayBrowser).not.toHaveBeenCalled()
  expect(open.mock.calls).toEqual([[connectionUrl + '1'], [connectionUrl + '2']])
})

it('keeps accepted authorization if the host finishes before cancellation', async () => {
  const { open, requests } = fixture()
  const settleRelayBrowser = vi.fn(async () => true)
  vi.stubGlobal('dshDesktop', { openExternalUrl: open, settleRelayBrowser })
  const oldCancel = delayedResponse()
  let configured = false
  requests.mockImplementation(async path => {
    if (path === RELAY_STATUS_PATH) return Response.json({ ...status, configured })
    if (path === RELAY_CONNECT_CANCEL_PATH) return oldCancel.promise
    if (path === RELAY_CONNECT_STATUS_PATH) {
      configured = true
      return Response.json({ ok: true, connection: { phase: 'connected', returnReceipt: 'new-receipt' } })
    }
    return Response.json({ ok: true, connection: { phase: 'pending', url: connectionUrl } })
  })
  render(<RelayAccessDialog t={translate} onClose={() => {}} autoConnect />)
  fireEvent.click(await screen.findByRole('button', { name: translate('cancelConnect') }))
  fireEvent.focus(window)
  await screen.findByText(translate('connected'))
  await act(async () => { oldCancel.resolve(Response.json({ ok: true, connection: { phase: 'connecting' } })) })
  expect(screen.getByText(translate('connected'))).toBeTruthy()
  expect(settleRelayBrowser).toHaveBeenCalledExactlyOnceWith('new-receipt')
})

it('does not reopen a closed dialog when an earlier model access probe arrives', async () => {
  const { open, requests } = fixture(true)
  const early = delayedResponse()
  requests.mockReturnValueOnce(early.promise)
  document.body.innerHTML = '<button data-dsh-relay-model-entry="true" data-dsh-relay-provider="project-relay">Model</button><button data-dsh-relay-connect="true">Access</button>'
  act(() => { disposers.push(installRelayModelEntrances(document, translate)) })
  fireEvent.click(screen.getByText('Model'))
  fireEvent.click(screen.getByText('Access'))
  await screen.findByText(translate('statusReady'))
  fireEvent.click(screen.getByRole('button', { name: translate('closeAccess') }))
  await act(async () => { early.resolve(Response.json(status)) })
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(open).not.toHaveBeenCalled()
})

it.each([
  ['relay-unreachable', 'errorRelayUnavailable'],
  ['offline-mode', 'errorOfflineMode'],
  [undefined, 'errorConnect'],
] as const)('displays localized failure message for %s in RelayAccessDialog', async (errorCode, expectedKey) => {
  const { requests } = fixture()
  requests.mockImplementation(async path => {
    if (path === RELAY_STATUS_PATH) return Response.json(status)
    if (path === RELAY_CONNECT_PATH) return Response.json({ ok: true, connection: { phase: 'pending', url: connectionUrl } })
    return Response.json({ ok: true, connection: errorCode ? { phase: 'failed', errorCode } : { phase: 'failed' } })
  })
  render(<RelayAccessDialog t={translate} onClose={() => {}} autoConnect />)
  await screen.findByText(translate('waitingBrowser'))
  fireEvent.focus(window)
  expect(await screen.findByText(translate(expectedKey))).toBeTruthy()
})
