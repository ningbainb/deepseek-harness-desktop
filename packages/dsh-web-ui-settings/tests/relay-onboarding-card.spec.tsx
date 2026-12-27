/** @vitest-environment jsdom */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { RelayOnboardingCard } from '../src/client/RelayOnboardingCard.tsx'
import { relayEn, type RelayLocaleKey } from '../src/client/locales.ts'
import { chatGptAuthClient } from '../src/client/chatgpt-auth-client.ts'
import { RELAY_DESKTOP_OVERVIEW_PATH, RELAY_HOME_URL, RELAY_KEYS_URL, RELAY_PENDING_MODEL_ID, RELAY_PROVIDER_ID, RELAY_SIGN_UP_URL, RELAY_STATUS_PATH, RELAY_WALLET_URL } from '../src/relay-protocol.ts'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const t = (key: string): string => relayEn[key as RelayLocaleKey] ?? key

describe('RelayOnboardingCard external links', () => {
  it('reads request diagnostics only on demand and copies no key, raw error or message', async () => {
    let notify!: (data: unknown) => void
    const closed = vi.fn()
    vi.stubGlobal('BroadcastChannel', class {
      onmessage?: (event: { data: unknown }) => void
      constructor(name: string) {
        if (name === 'dsh-model-selection-confirmed-v1') notify = data => this.onmessage?.({ data })
      }
      close = closed
    })
    const id = '2af40a56-59c4-48cf-80ec-8e0622525669'
    const firstId = '5fe2758d-7771-44ee-b4eb-b48d487295d7'
    const upstreamId = '20261227101812345678AbcDef'
    const writeText = vi.fn(async (_text: string) => {})
    vi.stubGlobal('navigator', { clipboard: { writeText } })
    const inspect = vi.fn(() => Response.json({ ok: true, traces: [
      { id, firstId, upstreamId, purpose: 'chat', attached: true, attempt: 2, startedAt: Date.now(), result: 'account-quota',
        durationMs: 271, status: 403, message: 'private body', session: 'private session', key: 'sk-private' },
      { id: 'sk-private', result: 'private result' },
    ] }))
    vi.stubGlobal('fetch', async (path: string) => {
      if (path.endsWith('/connect/status')) return Response.json({ ok: true, connection: { phase: 'idle' } })
      if (path.endsWith('/diagnostics')) return inspect()
      if (path === RELAY_DESKTOP_OVERVIEW_PATH) return Response.json({ ok: true, state: 'unavailable' })
      if (path === RELAY_STATUS_PATH) return Response.json({ ok: true, configured: true, writable: true, modelCount: 0, models: [] })
      throw new Error('unexpected network activity')
    })
    vi.stubGlobal('dshDesktop', { openExternalUrl: vi.fn() })
    render(<RelayOnboardingCard t={t} compact />)
    await screen.findByText(t('statusReady'))
    expect(inspect).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: t('expandRelay') }))
    fireEvent.click(screen.getByText(t('diagnosticsTitle')))
    await screen.findByText(id)
    expect(inspect).toHaveBeenCalledOnce()
    expect(document.body.textContent).not.toContain('private body')
    expect(document.body.textContent).not.toContain('sk-private')
    expect(writeText).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: t('diagnosticsCopy') }))
    await waitFor(() => expect(writeText).toHaveBeenCalledOnce())
    const copied = String(writeText.mock.calls[0]?.[0])
    for (const value of [id, firstId, upstreamId, '403', '271', 'account-quota']) expect(copied).toContain(value)
    expect(copied).not.toMatch(/private|sk-|prompt|message|credential/u)
    act(() => notify({ provider: 'other' }))
    expect(screen.getByText(id)).toBeTruthy()
    act(() => notify({ provider: 'project-relay' }))
    expect(screen.queryByText(id)).toBeNull()
    expect(inspect).toHaveBeenCalledOnce()
    fireEvent.click(screen.getByRole('button', { name: t('diagnosticsRefresh') }))
    await screen.findByText(id)
    fireEvent.click(screen.getByText(t('diagnosticsTitle')))
    await waitFor(() => expect(screen.queryByText(id)).toBeNull())
    expect(closed).toHaveBeenCalledTimes(2)
  })

  it.each([
    { balances: ['0'], stale: false, warn: true },
    { balances: ['0'], stale: true, warn: false },
    { balances: [], stale: false, warn: false },
    { balances: ['0', '1'], stale: false, warn: false },
  ])('offers a wallet shortcut only for a fresh all-zero balance ($balances, stale $stale)', async ({ balances, stale, warn }) => {
    const openExternalUrl = vi.fn(async () => true)
    vi.stubGlobal('dshDesktop', { openExternalUrl })
    const calls = vi.fn(async (path: string) => {
      if (path.endsWith('/connect/status')) return Response.json({ ok: true, connection: { phase: 'idle' } })
      if (path === RELAY_DESKTOP_OVERVIEW_PATH) return Response.json({ ok: true, state: 'available', stale,
        balances: balances.map((availableMinor, i) => ({ currency: ['USD', 'CNY'][i], availableMinor, formattedAvailable: availableMinor })) })
      return Response.json({ ok: true, configured: true, writable: true, modelCount: 0, models: [] })
    })
    vi.stubGlobal('fetch', calls)
    render(<RelayOnboardingCard t={t} compact />)
    await screen.findByText(t('statusReady'))
    expect(calls.mock.calls.filter(([path]) => path === RELAY_DESKTOP_OVERVIEW_PATH)).toHaveLength(1)
    expect(openExternalUrl).not.toHaveBeenCalled()
    const button = screen.queryByRole('button', { name: t('checkBalance') })
    expect(!!button).toBe(warn)
    if (warn) {
      expect(screen.getByText(t('zeroBalance'))).toBeTruthy()
      fireEvent.click(button!)
      expect(openExternalUrl).toHaveBeenCalledExactlyOnceWith(RELAY_WALLET_URL)
    }
  })

  it('offers sign-in again when the host invalidates a stored key but keeps its previous models', async () => {
    const status = { ok: true, configured: false, writable: true, credentialConfigured: true, profileConfigured: true,
      sync: { phase: 'failed', error: 'relay-auth' }, modelCount: 1, models: [{ id: 'one', name: 'One' }] }
    vi.stubGlobal('fetch', vi.fn(async path => Response.json(String(path).endsWith('connect/status')
      ? { ok: true, connection: { phase: 'idle' } } : status)))
    render(<RelayOnboardingCard t={t} compact />)
    await screen.findByText(t('statusSignInAgain'))
    expect(screen.queryByText(t('statusProfileOnly'))).toBeNull()
    expect(screen.getByRole('button', { name: t('reconnect') })).toBeTruthy()
    expect(screen.queryByRole('button', { name: t('chooseModel') })).toBeNull()
    expect(screen.queryByText(t('benefitSync'))).toBeNull()
  })

  it('keeps cached models accessible and presents a retry without expanding on a temporary sync failure', async () => {
    const status = { ok: true, configured: true, writable: true, credentialConfigured: true, profileConfigured: true,
      sync: { phase: 'failed', error: 'relay-server', updatedAt: Date.now() }, modelCount: 1, models: [{ id: 'one', name: 'One' }] }
    vi.stubGlobal('fetch', vi.fn(async path => {
      if (String(path).endsWith('/refresh')) {
        status.sync = { phase: 'ready', error: '', updatedAt: Date.now() }
        return Response.json({ ok: true, modelCount: 1, models: status.models })
      }
      return Response.json(path === RELAY_STATUS_PATH ? status : { ok: true, state: 'unavailable', connection: { phase: 'idle' } })
    }))
    render(<RelayOnboardingCard t={t} compact />)
    await screen.findByText(t('statusCachedModels'))
    expect(screen.getByRole('button', { name: t('chooseModel') })).toBeTruthy()
    expect(screen.getByRole('button', { name: t('expandRelay') }).getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(screen.getByRole('button', { name: t('refreshModels') }))
    await screen.findByText(t('statusReady'))
    expect(screen.queryByText(t('statusCachedModels'))).toBeNull()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('collapses only relay content and preserves the connection form draft', () => {
    render(<RelayOnboardingCard t={t} />)
    const field = screen.getByLabelText(t('keyLabel')) as HTMLInputElement
    const save = field.form?.querySelector<HTMLButtonElement>('button[data-dock-save="true"]')
    expect(save?.type).toBe('submit')
    expect(save?.textContent).toBe(t('save'))
    const collapse = screen.getByRole('button', { name: t('collapseRelay') })
    expect(collapse.parentElement?.firstElementChild).toBe(collapse)
    expect(collapse.getAttribute('aria-expanded')).toBe('true')
    expect(collapse.querySelector('path')?.getAttribute('d')).toBe('M4 10l4-4 4 4')
    fireEvent.change(field, { target: { value: 'local-draft-only' } })
    fireEvent.click(screen.getByRole('button', { name: t('collapseRelay') }))
    expect(document.getElementById('dsh-relay-content')?.hidden).toBe(true)
    expect(collapse.querySelector('path')?.getAttribute('d')).toBe('M4 6l4 4 4-4')
    expect(collapse.getAttribute('aria-expanded')).toBe('false')
    expect(screen.getByRole('heading', { name: t('title') })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: t('expandRelay') }))
    expect(document.getElementById('dsh-relay-content')?.hidden).toBe(false)
    expect(field.value).toBe('local-draft-only')
  })
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })
  it('triggers openExternalUrl when clicking the action links', () => {
    const fakePopup = { location: { href: '' } } as unknown as Window
    const windowOpen = vi.spyOn(window, 'open').mockReturnValue(fakePopup)

    const props = { t } as Parameters<typeof RelayOnboardingCard>[0]
    render(<RelayOnboardingCard {...props} />)

    fireEvent.click(screen.getByText(t('accountTools')))
    const keysLink = screen.getByRole('link', { name: t('openKeys') })
    expect(keysLink).toBeTruthy()
    expect(keysLink.getAttribute('href')).toBe(RELAY_KEYS_URL)

    fireEvent.click(keysLink)
    expect(windowOpen).toHaveBeenCalledWith('about:blank', '_blank')
    expect(fakePopup.location.href).toBe(RELAY_KEYS_URL)

    const walletLink = screen.getByRole('link', { name: t('openWallet') })
    fireEvent.click(walletLink)
    expect(fakePopup.location.href).toBe(RELAY_WALLET_URL)

    const signUpLink = screen.getByRole('link', { name: t('openRegister') })
    fireEvent.click(signUpLink)
    expect(fakePopup.location.href).toBe(RELAY_SIGN_UP_URL)
  })

  it('clears the browser error on retry and ignores a late failure from a previous click', async () => {
    let refuse!: () => void
    const open = vi.fn().mockResolvedValueOnce(false)
      .mockImplementationOnce(() => new Promise<boolean>(resolve => { refuse = () => resolve(false) }))
      .mockResolvedValue(true)
    vi.stubGlobal('dshDesktop', { openExternalUrl: open })
    vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})))
    render(<RelayOnboardingCard t={t} />)
    const link = screen.getByRole('link', { name: t('openRegister') })
    fireEvent.click(link)
    expect(await screen.findByText(t('errorOpenBrowser'))).toBeTruthy()
    fireEvent.click(link)
    fireEvent.click(link)
    await act(async () => { refuse() })
    expect(screen.queryByText(t('errorOpenBrowser'))).toBeNull()
    expect(open.mock.calls).toEqual([[RELAY_SIGN_UP_URL], [RELAY_SIGN_UP_URL], [RELAY_SIGN_UP_URL]])
  })

  it('uses the trusted Desktop bridge for bai action links without opening popups', () => {
    const open = vi.fn().mockResolvedValue(true)
    vi.stubGlobal('dshDesktop', { openExternalUrl: open })
    const popup = vi.spyOn(window, 'open')
    render(<RelayOnboardingCard t={t} />)
    for (const name of ['openKeys', 'openWallet', 'openRegister']) {
      fireEvent.click(screen.getByRole('link', { name: t(name) }))
    }
    expect(open.mock.calls).toEqual([[RELAY_KEYS_URL], [RELAY_WALLET_URL], [RELAY_SIGN_UP_URL]])
    expect(popup).not.toHaveBeenCalled()
  })

  it('reports a refused browser action while preserving the bai Key draft', async () => {
    const open = vi.fn().mockResolvedValue(false)
    vi.stubGlobal('dshDesktop', { openExternalUrl: open })
    render(<RelayOnboardingCard t={t} />)
    const field = screen.getByLabelText(t('keyLabel')) as HTMLInputElement
    fireEvent.change(field, { target: { value: 'draft-not-submitted' } })
    fireEvent.click(screen.getByRole('link', { name: t('openKeys') }))
    expect(await screen.findByText(t('errorOpenBrowser'))).toBeTruthy()
    expect(field.value).toBe('draft-not-submitted')
  })

  it('keeps a browser refusal visible when the initial status read completes later', async () => {
    let finishRead!: (response: Response) => void
    vi.stubGlobal('fetch', vi.fn(async (path: string) => {
      if (path === RELAY_STATUS_PATH) return new Promise<Response>(resolve => { finishRead = resolve })
      return Response.json({ ok: true, connection: { phase: 'idle' } })
    }))
    vi.stubGlobal('dshDesktop', { openExternalUrl: vi.fn().mockResolvedValue(false) })
    render(<RelayOnboardingCard t={t} />)
    fireEvent.click(screen.getByRole('link', { name: t('openKeys') }))
    expect(await screen.findByText(t('errorOpenBrowser'))).toBeTruthy()
    await act(async () => finishRead(Response.json({ ok: true, configured: false, writable: true, modelCount: 0, models: [] })))
    expect(screen.getByText(t('errorOpenBrowser'))).toBeTruthy()
    expect((screen.getByLabelText(t('keyLabel')) as HTMLInputElement).disabled).toBe(false)
  })

  it('keeps one primary first-run path and reports only fixed acquisition stages', async () => {
    const telemetry = vi.fn()
    vi.stubGlobal('dshDockSettings', { recordBaiAcquisitionEvent: telemetry })
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input)
      const value = path.includes('connect/status')
        ? { ok: true, connection: { phase: 'idle' } }
        : path.endsWith('/connect')
          ? { ok: true, connection: { phase: 'starting' } }
          : { ok: true, configured: false, profileConfigured: false, credentialConfigured: false, writable: true, modelCount: 0, models: [] }
      return new Response(JSON.stringify(value), { status: 200, headers: { 'content-type': 'application/json' } })
    }))

    render(<RelayOnboardingCard t={t} />)
    const primary = await screen.findByRole('button', { name: t('connect') })
    await waitFor(() => expect((primary as HTMLButtonElement).disabled).toBe(false))
    const wallet = screen.getByRole('link', { name: t('openWallet') })
    expect((wallet.closest('details') as HTMLDetailsElement | null)?.open).toBe(false)
    expect(screen.getByText(t('benefitSync'))).toBeTruthy()
    expect(document.querySelector('[data-relay-featured-models="true"]')).toBeTruthy()
    const stepsDetails = screen.getByText(t('detailsSummary')).closest('details') as HTMLDetailsElement | null
    expect(stepsDetails?.open).toBe(false)
    expect(telemetry).toHaveBeenCalledWith('viewed', 'entry')

    fireEvent.click(primary)
    await waitFor(() => expect(telemetry).toHaveBeenCalledWith('started', 'browser'))
  })

  it('collapses a completed onboarding while keeping model selection one click away', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const value = String(input).includes('connect/status')
        ? { ok: true, connection: { phase: 'idle' } }
        : { ok: true, configured: true, profileConfigured: true, credentialConfigured: true, writable: true, modelCount: 2, models: [{ id: 'one', name: 'One' }, { id: 'two', name: 'Two' }] }
      return new Response(JSON.stringify(value), { status: 200, headers: { 'content-type': 'application/json' } })
    }))

    render(<RelayOnboardingCard t={t} />)
    await screen.findByText(t('statusReady'))
    await waitFor(() => expect(document.getElementById('dsh-relay-content')?.hidden).toBe(true))
    fireEvent.click(screen.getByRole('button', { name: t('expandRelay') }))
    expect(screen.getByRole('button', { name: t('chooseModel') })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: t('chooseModel') }))
    const list = screen.getByRole('listbox', { name: t('models') })
    expect(document.activeElement).toBe(list)
    expect(screen.getByRole('option', { name: 'Two' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: t('applyDefaultModel') })).toBeNull()
    expect(screen.queryByText(t('benefitSync'))).toBeNull()
  })

  it('applies a synced model only on explicit confirmation with the selected revision', async () => {
    const status = { ok: true, configured: true, writable: true, modelCount: 2, models: [{ id: 'one', name: 'One' }, { id: 'two', name: 'Two' }] }
    vi.stubGlobal('fetch', vi.fn(async path => Response.json(String(path).endsWith('connect/status') ? { ok: true, connection: { phase: 'idle' } } : status)))
    let revision = 8
    const mutate = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true)
    const snapshot = { status: 'ready' as const, value: { provider: 'another', model: 'existing' }, writable: true, get revision() { return revision } }
    const form = { getSnapshot: () => snapshot, subscribe: () => () => {}, mutate }
    render(<RelayOnboardingCard t={t} compact defaultModelScope={form} />)
    await screen.findByText(t('statusReady'))
    fireEvent.click(screen.getByRole('button', { name: t('chooseModel') }))
    const list = screen.getByRole('listbox', { name: t('models') })
    const apply = screen.getByRole('button', { name: t('applyDefaultModel') }) as HTMLButtonElement
    expect(apply.disabled).toBe(true)
    fireEvent.change(list, { target: { value: 'two' } })
    expect(mutate).not.toHaveBeenCalled()
    revision = 9
    fireEvent.click(apply)
    expect((await screen.findByRole('alert')).textContent).toBe(t('defaultSaveFailed'))
    expect((list as HTMLSelectElement).value).toBe('two')
    expect(mutate.mock.calls[0]).toEqual([[
      { op: 'set', path: ['provider'], value: RELAY_PROVIDER_ID }, { op: 'set', path: ['model'], value: 'two' },
      { op: 'unset', path: ['reasoningEffort'] },
    ], 8])
    fireEvent.click(apply)
    await screen.findByText(t('defaultSaved'))
    expect(mutate.mock.calls[1][1]).toBe(9)
  })

  it('keeps the new browser authorization when the initial idle read resolves late', async () => {
    let finishRead!: (response: Response) => void
    const url = 'https://api.1521003.xyz/dsh-desktop-connect.html#test'
    vi.stubGlobal('dshDesktop', { openExternalUrl: vi.fn().mockResolvedValue(true) })
    vi.stubGlobal('fetch', vi.fn(async (path: string) => {
      if (path.endsWith('/connect/status')) return new Promise<Response>(resolve => { finishRead = resolve })
      if (path.endsWith('/connect')) return Response.json({ ok: true, connection: { phase: 'pending', url } })
      return Response.json({ ok: true, configured: false, writable: true, modelCount: 0, models: [] })
    }))
    render(<RelayOnboardingCard t={t} compact />)
    const button = screen.getByRole('button', { name: t('connect') }) as HTMLButtonElement
    await waitFor(() => expect(button.disabled).toBe(false))
    fireEvent.click(button)
    await screen.findByRole('button', { name: t('continueBrowser') })
    await act(async () => finishRead(Response.json({ ok: true, connection: { phase: 'idle' } })))
    expect(screen.getByRole('button', { name: t('cancelConnect') })).toBeTruthy()
  })

  it('handles an immediate connection without opening another browser or waiting for a poll', async () => {
    let completed = false
    const openExternalUrl = vi.fn(async () => true)
    vi.stubGlobal('dshDesktop', { openExternalUrl })
    const requests = vi.fn(async (path: string) => {
      if (path.endsWith('/connect/status')) return Response.json({ ok: true, connection: { phase: 'idle' } })
      if (path.endsWith('/connect')) {
        completed = true
        return Response.json({ ok: true, connection: { phase: 'connected' } })
      }
      if (path === RELAY_DESKTOP_OVERVIEW_PATH) return Response.json({ ok: true, state: 'unavailable' })
      return Response.json({ ok: true, configured: completed, writable: true, modelCount: 0, models: [] })
    })
    vi.stubGlobal('fetch', requests)
    render(<RelayOnboardingCard t={t} />)
    const button = await screen.findByRole('button', { name: t('connect') }) as HTMLButtonElement
    await waitFor(() => expect(button.disabled).toBe(false))
    fireEvent.click(button)
    await screen.findByText(t('connected'))
    expect(screen.getByText(t('statusReady'))).toBeTruthy()
    expect(requests.mock.calls.filter(([path]) => path.endsWith('/connect'))).toHaveLength(1)
    expect(openExternalUrl).not.toHaveBeenCalled()
  })

  it('opens a delayed URL once for a user-initiated connection and releases an outstanding poll on close', async () => {
    const openExternalUrl = vi.fn(async () => true)
    vi.stubGlobal('dshDesktop', { openExternalUrl })
    const url = RELAY_HOME_URL.replace(/\/$/u, '') + '/dsh-desktop-connect.html#state=example'
    let signal: AbortSignal | undefined
    const poll = vi.fn()
      .mockImplementationOnce(() => Response.json({ ok: true, connection: { phase: 'idle' } }))
      .mockImplementationOnce(() => Response.json({ ok: true, connection: { phase: 'pending', url } }))
      .mockImplementation((init: RequestInit) => { signal = init.signal ?? undefined; return new Promise(() => {}) })
    vi.stubGlobal('fetch', async (path: string, init: RequestInit) => {
      if (path.endsWith('/connect/status')) return poll(init)
      if (path.endsWith('/connect')) return Response.json({ ok: true, connection: { phase: 'pending' } })
      return Response.json({ ok: true, configured: false, writable: true, modelCount: 0, models: [] })
    })
    const view = render(<RelayOnboardingCard t={t} />)
    const button = await screen.findByRole('button', { name: t('connect') }) as HTMLButtonElement
    await waitFor(() => expect(button.disabled).toBe(false))
    fireEvent.click(button)
    await screen.findByRole('button', { name: t('cancelConnect') })
    fireEvent.focus(window)
    await screen.findByRole('button', { name: t('continueBrowser') })
    expect(openExternalUrl).toHaveBeenCalledExactlyOnceWith(url)
    fireEvent.focus(window)
    expect(signal?.aborted).toBe(false)
    view.unmount()
    expect(signal?.aborted).toBe(true)
  })

  it('refreshes account status when browser authorization finishes before cancellation', async () => {
    let completed = false
    const readAccount = vi.fn(() => Response.json({ ok: true, configured: completed, writable: true, modelCount: 0, models: [] }))
    const readOverview = vi.fn(() => Response.json({ ok: true, state: 'available' }))
    vi.stubGlobal('fetch', vi.fn(async (path: string) => {
      if (path.endsWith('/connect/status')) return Response.json({ ok: true, connection: { phase: 'pending' } })
      if (path.endsWith('/connect/cancel')) {
        completed = true
        return Response.json({ ok: true, connection: { phase: 'connected' } })
      }
      if (path === RELAY_DESKTOP_OVERVIEW_PATH) return readOverview()
      if (path === RELAY_STATUS_PATH) return readAccount()
      throw new Error('Unexpected relay request ' + path)
    }))
    render(<RelayOnboardingCard t={t} />)
    fireEvent.click(await screen.findByRole('button', { name: t('cancelConnect') }))
    await waitFor(() => expect(readAccount).toHaveBeenCalledTimes(2))
    expect(readOverview).toHaveBeenCalledTimes(1)
    expect(screen.getByText(t('connected'))).toBeTruthy()
  })

  it('rechecks a focus change missed during an outstanding poll exactly once', async () => {
    let finish!: (reply: Response) => void
    const status = vi.fn()
      .mockImplementationOnce(() => Response.json({ ok: true, connection: { phase: 'pending' } }))
      .mockImplementationOnce(() => new Promise<Response>(resolve => { finish = resolve }))
      .mockImplementation(() => Response.json({ ok: true, connection: { phase: 'cancelled' } }))
    vi.stubGlobal('fetch', async (path: string) => path.endsWith('/connect/status')
      ? status() : Response.json({ ok: true, configured: false, writable: true, modelCount: 0, models: [] }))
    render(<RelayOnboardingCard t={t} />)
    await screen.findByRole('button', { name: t('cancelConnect') })
    fireEvent.focus(window)
    fireEvent.focus(window)
    fireEvent.focus(window)
    expect(status).toHaveBeenCalledTimes(2)
    await act(async () => finish(Response.json({ ok: true, connection: { phase: 'pending' } })))
    expect(status).toHaveBeenCalledTimes(3)
    expect(screen.getByRole('button', { name: t('connect') })).toBeTruthy()
  })

  it('cannot revert to a pending browser handoff when an earlier poll settles during credential sync', async () => {
    let finish!: (response: Response) => void
    const read = vi.fn()
      .mockImplementationOnce(() => Response.json({ ok: true, connection: { phase: 'pending' } }))
      .mockImplementationOnce(() => new Promise<Response>(resolve => { finish = resolve }))
      .mockImplementation(() => Response.json({ ok: true, connection: { phase: 'connected' } }))
    vi.stubGlobal('fetch', async (path: string) => {
      if (path.endsWith('/connect/status')) return read()
      if (path.endsWith('/connect/cancel')) return Response.json({ ok: true, connection: { phase: 'connecting' } })
      return Response.json({ ok: true, configured: false, writable: true, modelCount: 0, models: [] })
    })
    render(<RelayOnboardingCard t={t} />)
    const cancel = await screen.findByRole('button', { name: t('cancelConnect') })
    fireEvent.focus(window)
    fireEvent.click(cancel)
    await screen.findByText(t('syncingModels'))
    await act(async () => finish(Response.json({ ok: true, connection: { phase: 'pending' } })))
    expect(screen.queryByRole('button', { name: t('cancelConnect') })).toBeNull()
    expect(screen.getByText(t('syncingModels'))).toBeTruthy()
    fireEvent.focus(window)
    await screen.findByText(t('connected'))
    expect(read).toHaveBeenCalledTimes(3)
  })

  it('ignores a delayed cancel response after polling sees cancellation and the user retries', async () => {
    const settleRelayBrowser = vi.fn(async () => true)
    vi.stubGlobal('dshDesktop', { settleRelayBrowser })
    let finishCancel!: (response: Response) => void
    let phase = 'pending'
    const cancel = vi.fn(() => new Promise<Response>(resolve => { phase = 'cancelled'; finishCancel = resolve }))
    vi.stubGlobal('fetch', vi.fn(async (path: string) => {
      if (path.endsWith('/connect/cancel')) return cancel()
      if (path.endsWith('/connect')) phase = 'pending'
      if (path.endsWith('/connect/status') || path.endsWith('/connect')) return Response.json({ ok: true, connection: { phase } })
      return Response.json({ ok: true, configured: false, writable: true, modelCount: 0, models: [] })
    }))
    render(<RelayOnboardingCard t={t} />)
    const button = await screen.findByRole('button', { name: t('cancelConnect') })
    fireEvent.click(button)
    fireEvent.click(button)
    expect(cancel).toHaveBeenCalledTimes(1)
    fireEvent.focus(window)
    fireEvent.click(await screen.findByRole('button', { name: t('connect') }))
    await screen.findByRole('button', { name: t('cancelConnect') })
    await act(async () => finishCancel(Response.json({ ok: true, connection: { phase: 'cancelled' } })))
    expect(screen.getByRole('button', { name: t('cancelConnect') })).toBeTruthy()
    expect(settleRelayBrowser).not.toHaveBeenCalled()
  })

  it('offers direct bai login in the compact Models row before revealing connection details', async () => {
    const requests = vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input)
      const value = path.endsWith('/connect/status')
        ? { ok: true, connection: { phase: 'idle' } }
        : path.endsWith('/connect')
          ? { ok: true, connection: { phase: 'pending' } }
          : { ok: true, configured: false, profileConfigured: false, credentialConfigured: false, writable: true, modelCount: 0, models: [] }
      return Response.json(value)
    })
    vi.stubGlobal('fetch', requests)

    render(<RelayOnboardingCard t={t} compact />)
    const connect = screen.getByRole('button', { name: t('connect') }) as HTMLButtonElement
    expect(screen.getByRole('button', { name: t('expandRelay') }).getAttribute('aria-expanded')).toBe('false')
    expect(document.getElementById('dsh-relay-content')?.hidden).toBe(true)
    await waitFor(() => expect(connect.disabled).toBe(false))
    fireEvent.click(connect)
    expect(await screen.findByRole('button', { name: t('cancelConnect') })).toBeTruthy()
    expect(document.getElementById('dsh-relay-content')?.hidden).toBe(false)
    expect(requests.mock.calls.filter(([url]) => String(url).endsWith('/connect'))).toHaveLength(1)
  })

  it('opens the public HTTPS homepage directly from a collapsed row without starting authorization', async () => {
    const open = vi.fn().mockResolvedValue(true)
    vi.stubGlobal('dshDesktop', { openExternalUrl: open })
    const requests = vi.fn(() => new Promise<Response>(() => {}))
    vi.stubGlobal('fetch', requests)
    render(<RelayOnboardingCard t={t} compact />)
    const site = screen.getByRole('link', { name: t('visitSite') })
    expect(site.closest('[hidden]')).toBeNull()
    expect(site.getAttribute('href')).toBe(RELAY_HOME_URL)
    fireEvent.click(site)
    expect(open.mock.calls).toEqual([[RELAY_HOME_URL]])
    expect(requests.mock.calls.flat().some(url => String(url).endsWith('/connect'))).toBe(false)
  })

  it('shows the local session default before opening bai details and follows saved changes', () => {
    vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})))
    let snapshot = { value: { provider: RELAY_PROVIDER_ID, model: RELAY_PENDING_MODEL_ID }, status: 'ready' as const }
    let listener = () => {}
    const defaultModelScope = {
      getSnapshot: () => snapshot,
      subscribe(next: () => void) { listener = next; return () => {} },
    }
    const { container } = render(<RelayOnboardingCard t={t} compact {...{ defaultModelScope }} />)
    const currentDefault = container.querySelector('[data-dsh-default-model]')
    expect(currentDefault?.textContent).toContain(t('defaultModelBaiSignIn'))
    expect(currentDefault?.textContent).not.toContain(RELAY_PENDING_MODEL_ID)
    act(() => {
      snapshot = { ...snapshot, value: { provider: 'deepseek-official', model: 'deepseek-v4-flash' } }
      listener()
    })
    expect(currentDefault?.textContent).toContain('DeepSeek')
    expect(currentDefault?.textContent).toContain('deepseek-v4-flash')
  })

  it('keeps a saved Codex model name out of the summary until sign-in is confirmed', async () => {
    vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})))
    const state = { configured: false, available: true, writable: true, inFlight: false, methods: [], phase: 'idle' as const }
    const read = vi.spyOn(chatGptAuthClient, 'state').mockResolvedValue(state)
    const snapshot = { status: 'ready' as const, value: { provider: 'openai-codex', model: 'saved-past-codex-model' } }
    let invalidate = () => {}
    render(<RelayOnboardingCard t={t} compact defaultModelScope={{ getSnapshot: () => snapshot, subscribe: () => () => {} }}
      subscribeCodexCredential={listener => { invalidate = listener; return () => {} }} />)
    expect(screen.queryByText(/saved-past-codex-model/)).toBeNull()
    expect(await screen.findByText('Available after signing in to ChatGPT')).toBeTruthy()
    read.mockResolvedValue({ ...state, configured: true, phase: 'authorized' })
    act(invalidate)
    expect(await screen.findByText('Codex · saved-past-codex-model')).toBeTruthy()
  })

  it.each([
    ['relay-unreachable', 'errorRelayUnavailable'],
    ['offline-mode', 'errorOfflineMode'],
    [undefined, 'errorConnect'],
  ] as const)('displays localized failure copy for %s on failed browser connection', async (errorCode, expectedKey) => {
    vi.stubGlobal('fetch', vi.fn(async (path: string) => {
      if (path.endsWith('/connect/status')) {
        return Response.json({ ok: true, connection: errorCode ? { phase: 'failed', errorCode } : { phase: 'failed' } })
      }
      return Response.json({ ok: true, configured: false, profileConfigured: false, credentialConfigured: false, writable: true, modelCount: 0, models: [] })
    }))
    render(<RelayOnboardingCard t={t} />)
    expect(await screen.findByText(t(expectedKey))).toBeTruthy()
  })
})
