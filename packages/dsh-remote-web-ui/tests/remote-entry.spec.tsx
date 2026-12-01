// @vitest-environment jsdom
/** The sidebar entry + panel: issue flow, status stream, and the three actions. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { WorkspaceSnapshot } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { ConfigFormSnapshot } from '@deepseek-ai/dsh-client-ui-settings/client'
import type { GlobalStandardProps } from '@deepseek-ai/dsh-client-ui-slots'
import type { RemoteSettings } from '../src/client/RemoteSettingsCard.tsx'
// The npm SDK's client half is a closure-factory bundle for the GUI's
// __ModuleLoader__ (not importable under vitest); provide the one value
// member the apply chain needs.
vi.mock('@deepseek-ai/dsh-client-store', () => ({
  createSnapshotStore: (init: unknown) => ({
    get: () => init,
    set: () => {},
    subscribe: () => () => {},
  }),
}))
import { RemoteEntry, type RemoteEntryProps } from '../src/client/RemoteEntry.tsx'
import { FooterRemoteEntry } from '../src/client/FooterRemoteEntry.tsx'
import { en } from '../src/client/locales.ts'
import { apply } from '../src/client/index.ts'

// English dictionary translate stub with {param} interpolation.
const messages: Readonly<Record<string, string>> = en
const t: RemoteEntryProps['t'] = (key, params) => {
  let text = messages[key] ?? key
  for (const [name, value] of Object.entries(params ?? {})) {
    text = text.replaceAll(`{${name}}`, String(value))
  }
  return text
}

const neverHook = (): never => { throw new Error('shell must not read this hook') }
const unusedStandardHooks: Omit<GlobalStandardProps, 'useWorkspaces'> = {
  useContextMenu: neverHook,
  useSessions: neverHook,
  useRemoteAccess: neverHook,
  usePanelInfo: neverHook,
  useSessionStatus: neverHook,
  useSessionRetainInfo: neverHook,
  useSessionAccess: neverHook,
  useWorkspaceAccess: neverHook,
}

/** Full rc4 snapshot plus the legacy current-workspace field consumed by the entry. */
function workspaceHook(recentWorkspaceId: string): NonNullable<RemoteEntryProps['useWorkspaces']> {
  const snapshot: WorkspaceSnapshot & { recentWorkspaceId: string } = {
    items: [], archivedSessionIds: [], pinnedSessionIds: [],
    state: 'idle', phase: 'ready', error: null, recentWorkspaceId,
  }
  return function useWorkspaces<T>(selector: (state: typeof snapshot) => T): T {
    return selector(snapshot)
  }
}

/** Minimal EventSource stub: instances record messages for manual dispatch. */
class FakeEventSource {
  static instances: FakeEventSource[] = []
  onmessage: ((event: MessageEvent<string>) => void) | null = null
  closed = false
  constructor(public readonly url: string) {
    FakeEventSource.instances.push(this)
  }
  close(): void {
    this.closed = true
  }
  emit(frame: unknown): void {
    this.onmessage?.({ data: JSON.stringify(frame) } as MessageEvent<string>)
  }
}

/** fetch stub answering the pair endpoints. */
function mockFetch(issue: { ok: boolean; status?: number; code?: string; url?: string; token?: string; expiresAt?: number; lanAddresses?: string[] }) {
  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    const status = init?.method === 'POST' && url === '/api/pair/issue' && !issue.ok ? (issue.status ?? 409) : 200
    const body = url === '/api/pair/issue' && issue.ok
      ? { ok: true, url: issue.url, token: issue.token, expiresAt: issue.expiresAt, lanAddresses: issue.lanAddresses ?? ['192.168.1.5'] }
      : url === '/api/pair/issue'
        ? { ok: false, code: issue.code }
        : { ok: true }
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
  })
}

function mount(issue: { ok: boolean; status?: number; code?: string; url?: string; token?: string; expiresAt?: number; lanAddresses?: string[] } = { ok: true, url: 'http://192.168.1.5:3080/?pair=tok-1', token: 'tok-1', expiresAt: Date.now() + 60_000, lanAddresses: ['192.168.1.5'] }) {
  const fetch = mockFetch(issue)
  vi.stubGlobal('fetch', fetch)
  vi.stubGlobal('EventSource', FakeEventSource)
  const view = render(
    <RemoteEntry
      wide={true}
      {...unusedStandardHooks}
      useWorkspaces={workspaceHook('ws-1')}
      t={t}
    />,
  )
  return { fetch, view }
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  FakeEventSource.instances = []
  vi.useRealTimers()
})

describe('RemoteEntry', () => {
  it('does not open a status stream when Escape dismisses a pending pairing request', async () => {
    const { fetch } = mount()
    const pending = Promise.withResolvers<Response>()
    fetch.mockImplementationOnce(() => pending.promise)
    const trigger = screen.getByRole('button', { name: 'Mobile remote control' })
    trigger.focus()
    fireEvent.click(trigger)
    expect(trigger.getAttribute('aria-expanded')).toBe('true')
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    await act(async () => pending.resolve(Response.json({
      ok: true, token: 'one', url: 'http://localhost/?pair=one', expiresAt: Date.now() + 60000, lanAddresses: ['127.0.0.1'],
    })))
    expect(FakeEventSource.instances).toHaveLength(0)
    expect(document.activeElement).toBe(trigger)
  })

  it('keeps keyboard focus in the pairing dialog and dismisses nested host settings first', async () => {
    mount()
    const trigger = screen.getByRole('button', { name: 'Mobile remote control' })
    trigger.focus()
    fireEvent.click(trigger)
    const close = screen.getByRole('button', { name: 'Close mobile remote control panel' })
    expect(document.activeElement).toBe(close)
    const hosts = screen.getByRole('button', { name: 'DSH hosts' })
    const last = await screen.findByRole('button', { name: 'Copy link' })
    last.focus()
    fireEvent.keyDown(last, { key: 'Tab' })
    expect(document.activeElement).toBe(hosts)
    fireEvent.keyDown(hosts, { key: 'Tab', shiftKey: true })
    expect(document.activeElement).toBe(last)
    hosts.focus()
    fireEvent.click(hosts)
    expect(screen.getAllByRole('dialog')).toHaveLength(2)
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.getAllByRole('dialog')).toHaveLength(1)
    expect(document.activeElement).toBe(hosts)
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(trigger)
    expect(FakeEventSource.instances[0]?.closed).toBe(true)
  })

  it('opens the panel on trigger click: title, subtitle, QR card, hint, actions', async () => {
    const { fetch } = mount()
    fireEvent.click(screen.getByRole('button', { name: 'Mobile remote control' }))
    expect(fetch).toHaveBeenCalledWith('/api/pair/issue', expect.objectContaining({ method: 'POST' }))
    await waitFor(() => expect(screen.getByText('Mobile remote control')).toBeTruthy())
    expect(screen.getByText('Scan the QR code or open the link on your phone to control this workspace remotely')).toBeTruthy()
    expect(screen.getByText('Scan to connect')).toBeTruthy()
    expect(screen.getByText('Waiting for a phone')).toBeTruthy()
    // The QR svg renders from the issued URL (the trigger's phone icon is a
    // separate svg; the QR carries its own test id).
    expect(document.querySelector('[data-testid="remote-qr"]')).not.toBeNull()
    expect(screen.getByText('Cannot scan? Open the link on your phone')).toBeTruthy()
    expect(screen.getByText('http://192.168.1.5:3080/?pair=tok-1')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Stop' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Refresh QR' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Copy link' })).toBeTruthy()
    // The issue payload carries the current workspace for the deep link.
    const init = fetch.mock.calls[0]?.[1] as RequestInit
    expect(JSON.parse(String(init.body))).toEqual({ workspaceId: 'ws-1' })
  })

  it('footer entry forwards the renderer workspace hook into pairing', async () => {
    const fetch = mockFetch({ ok: true, url: 'http://192.168.1.5:3080/?pair=tok-footer', token: 'tok-footer', expiresAt: Date.now() + 60_000 })
    vi.stubGlobal('fetch', fetch)
    vi.stubGlobal('EventSource', FakeEventSource)
    render(
      <FooterRemoteEntry
        wide={true}
        {...unusedStandardHooks}
        useWorkspaces={workspaceHook('ws-footer')}
        t={t}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Mobile remote control' }))
    await waitFor(() => expect(screen.getByText('Waiting for a phone')).toBeTruthy())
    const issueCalls = fetch.mock.calls.filter(call => call[0] === '/api/pair/issue')
    expect(issueCalls).toHaveLength(1)
    expect(JSON.parse(String((issueCalls[0]?.[1] as RequestInit).body))).toEqual({ workspaceId: 'ws-footer' })
  })

  it('shows the lan-required banner instead of a QR when the bind is loopback-only', async () => {
    mount({ ok: false, code: 'lan-required' })
    fireEvent.click(screen.getByRole('button', { name: 'Mobile remote control' }))
    await waitFor(() => expect(screen.getByText('No reachable phone address is configured')).toBeTruthy())
    expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull()
    expect(document.querySelector('[data-testid="remote-qr"]')).toBeNull()
  })

  it('shows the loopback-required banner when the loopback-only fence rejects the mint', async () => {
    // A LAN-origin desktop page (e.g. the GUI opened at 192.168.1.x) hits
    // the issue endpoint's loopback fence and gets 403 — the server may be
    // bound fine, so the banner must say "use 127.0.0.1", not "restart with
    // --host 0.0.0.0".
    mount({ ok: false, status: 403, code: 'forbidden' })
    fireEvent.click(screen.getByRole('button', { name: 'Mobile remote control' }))
    await waitFor(() => expect(screen.getByText('The pairing panel works on this machine only')).toBeTruthy())
    expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull()
    expect(document.querySelector('[data-testid="remote-qr"]')).toBeNull()
    // No status stream on a failure banner: the events endpoint sits behind
    // the same loopback fence, so opening it would only start a doomed
    // reconnect loop.
    expect(FakeEventSource.instances).toHaveLength(0)
  })

  it('shows the unreachable banner when the issue fetch fails', async () => {
    const { fetch } = mount()
    fetch.mockRejectedValueOnce(new Error('network down'))
    fireEvent.click(screen.getByRole('button', { name: 'Mobile remote control' }))
    await waitFor(() => expect(screen.getByText('Cannot reach the pairing service')).toBeTruthy())
    expect(document.querySelector('[data-testid="remote-qr"]')).toBeNull()
  })

  it('renders the address picker on multi-homed hosts and re-mints on switch', async () => {
    const { fetch } = mount({ ok: true, url: 'http://192.168.1.5:3080/?pair=tok-1', token: 'tok-1', expiresAt: Date.now() + 60_000, lanAddresses: ['192.168.1.5', '10.0.0.3'] })
    fireEvent.click(screen.getByRole('button', { name: 'Mobile remote control' }))
    await waitFor(() => expect(screen.getByText('Network the QR code points to')).toBeTruthy())
    expect(screen.getByLabelText('192.168.1.5')).toBeTruthy()
    expect(screen.getByLabelText('10.0.0.3')).toBeTruthy()
    // Switching re-mints with the chosen literal; the first interface stays
    // the default selection.
    fireEvent.click(screen.getByLabelText('10.0.0.3'))
    await waitFor(() => {
      const calls = fetch.mock.calls.filter(call => call[0] === '/api/pair/issue')
      expect(calls).toHaveLength(2)
      const body = JSON.parse(String((calls[1]?.[1] as RequestInit).body))
      expect(body).toEqual({ workspaceId: 'ws-1', address: '10.0.0.3' })
    })
  })

  it('hides the address picker with a single constructible literal', async () => {
    mount()
    fireEvent.click(screen.getByRole('button', { name: 'Mobile remote control' }))
    await waitFor(() => expect(screen.getByText('Waiting for a phone')).toBeTruthy())
    expect(screen.queryByText('Network the QR code points to')).toBeNull()
  })

  it('reflects live status frames: connected and back to offline', async () => {
    mount()
    fireEvent.click(screen.getByRole('button', { name: 'Mobile remote control' }))
    await waitFor(() => expect(screen.getByText('Waiting for a phone')).toBeTruthy())
    const source = FakeEventSource.instances[0]
    expect(source?.url).toBe('/api/pair/events')
    source?.emit({ type: 'state', phase: 'connected', lanAvailable: true, tokenId: 'tok-1', tokenExpiresAt: Date.now() + 60_000, deviceCount: 1, onlineCount: 1 })
    await waitFor(() => expect(screen.getByText('1 device(s) connected')).toBeTruthy())
    source?.emit({ type: 'state', phase: 'disconnected', lanAvailable: true, tokenId: 'tok-1', tokenExpiresAt: Date.now() + 60_000, deviceCount: 1, onlineCount: 0 })
    await waitFor(() => expect(screen.getByText('Paired devices offline')).toBeTruthy())
  })

  it('stop posts the revocation; refresh mints a new QR; copy gives feedback', async () => {
    const { fetch } = mount()
    fireEvent.click(screen.getByRole('button', { name: 'Mobile remote control' }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Stop' })).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }))
    expect(fetch).toHaveBeenCalledWith('/api/pair/stop', expect.objectContaining({ method: 'POST' }))
    fireEvent.click(screen.getByRole('button', { name: 'Refresh QR' }))
    expect(fetch.mock.calls.filter(call => call[0] === '/api/pair/issue').length).toBe(2)
    // Clipboard: stub navigator.clipboard.
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    fireEvent.click(screen.getByRole('button', { name: 'Copy link' }))
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('http://192.168.1.5:3080/?pair=tok-1'))
    await waitFor(() => expect(screen.getByText('Copied')).toBeTruthy())
  })
})

describe('apply registration', () => {
  it('registers the sidebar entry and the plugin settings card', async () => {
    const injected: string[] = []
    const ctx = {
      effect: (fn: () => unknown) => fn(),
      locale: { register: () => () => {}, bind: () => (key: string) => key },
      slots: {
        inject: (key: string) => { injected.push(key); return () => {} },
        register: () => () => {},
      },
      configForms: {
        get: () => ({
          getSnapshot: () => ({ status: 'unavailable' as const, writable: false }),
          subscribe: () => () => {},
          set: async () => {},
          unset: async () => {},
        }),
      },
      get: (name: string) => {
        if (name === 'connection') return { isLoopback: true }
        return undefined
      },
    }
    apply(ctx as never)
    expect(injected).toEqual(['conversation.session.header.actions', 'sidebar.remote', 'sidebar.footer.action', 'web-ui.plugin.item'])
  })

  it('waits for the settings snapshot before mounting the sidebar entry and runtime', async () => {
    const injected: string[] = []
    const registered: string[] = []
    let snapshot: ConfigFormSnapshot<RemoteSettings> = {
      status: 'loading', writable: false, value: undefined,
      base: { enabled: true }, user: undefined, revision: undefined,
    }
    const listeners = new Set<() => void>()
    const notify = (): void => { for (const fn of [...listeners]) fn() }
    const ctx = {
      effect: (fn: () => unknown) => fn(),
      locale: { register: () => () => {}, bind: () => (key: string) => key },
      slots: {
        inject: (key: string, factory?: () => unknown) => {
          injected.push(key)
          factory?.()
          return () => {}
        },
        register: (entry: { name: string }) => {
          registered.push(entry.name)
          return () => {}
        },
      },
      configForms: {
        get: () => ({
          getSnapshot: () => snapshot,
          subscribe: (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn) } },
          set: async () => {},
          unset: async () => {},
        }),
      },
      get: (name: string) => {
        if (name === 'connection') return { isLoopback: true }
        return undefined
      },
    }
    apply(ctx as never)
    expect(registered).toEqual(['web-ui.plugin.item'])

    snapshot = { ...snapshot, status: 'ready', writable: true, value: { enabled: false }, user: { enabled: false }, revision: 1 }
    notify()
    expect(registered).toEqual(['web-ui.plugin.item'])

    snapshot = { ...snapshot, status: 'ready', writable: true, value: { enabled: true }, user: { enabled: true }, revision: 2 }
    notify()
    expect(registered).toEqual(['web-ui.plugin.item', 'conversation.session.header.actions', 'sidebar.remote', 'sidebar.footer.action'])
  })
})
