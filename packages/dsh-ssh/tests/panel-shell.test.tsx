// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SshApi } from '../src/client/api.ts'
import type { PanelController } from '../src/client/panel/controller.ts'
import { HostsTab } from '../src/client/panel/HostsTab.tsx'
import { tt } from '../src/client/panel/helpers.ts'
import { SshPanel } from '../src/client/panel/SshPanel.tsx'

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

afterEach(() => {
  vi.restoreAllMocks()
  document.body.replaceChildren()
})

describe('SshPanel shell', () => {
  it('distinguishes a failed host read from an empty store and allows retry', async () => {
    const listHosts = vi.fn().mockRejectedValueOnce(new Error('fixture read failed')).mockResolvedValue([])
    const api = { listHosts } as unknown as SshApi
    const root = createRoot(document.body.appendChild(document.createElement('div')))
    await act(async () => { root.render(<HostsTab api={api} onConnect={() => {}} />) })
    expect(document.body.textContent).not.toContain(tt('hosts.empty'))
    expect(document.querySelector('[data-kind="error"]')).not.toBeNull()
    const retry = [...document.querySelectorAll('button')].find(button => button.textContent === tt('common.refresh'))
    expect(retry).toBeDefined()
    await act(async () => { retry!.click() })
    expect(listHosts).toHaveBeenCalledTimes(2)
    expect(document.body.textContent).toContain(tt('hosts.empty'))
    expect(document.querySelector('[data-kind="error"]')).toBeNull()
    await act(async () => { root.unmount() })
  })

  it('supports arrow-key tab navigation and keeps one tab in the tab order', async () => {
    const api = { listHosts: vi.fn(async () => []) } as unknown as SshApi
    const controller = { close: vi.fn() } as unknown as PanelController
    const root = createRoot(document.body.appendChild(document.createElement('div')))

    await act(async () => { root.render(<SshPanel api={api} controller={controller} />) })
    const tabs = Array.from(document.querySelectorAll<HTMLButtonElement>('[role="tab"]'))
    expect(tabs).toHaveLength(6)
    expect(tabs[0]?.getAttribute('tabindex')).toBe('0')
    expect(tabs[1]?.getAttribute('tabindex')).toBe('-1')

    await act(async () => {
      tabs[0]?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    })
    expect(tabs[1]?.getAttribute('aria-selected')).toBe('true')
    expect(tabs[1]?.getAttribute('tabindex')).toBe('0')
    expect(document.querySelector('[role="tabpanel"]')?.getAttribute('aria-labelledby')).toBe(tabs[1]?.id)

    await act(async () => { root.unmount() })
  })

  it('keeps terminal state mounted while another SSH tab is active', async () => {
    const api = {
      listHosts: vi.fn(async () => [{
        alias: 'production',
        host: 'server.example',
        port: 22,
        user: 'ops',
        auth: 'agent' as const,
        keyReady: false,
        proxyJump: [],
        tags: [],
        createdAt: 1,
        updatedAt: 1,
      }]),
    } as unknown as SshApi
    const controller = { close: vi.fn() } as unknown as PanelController
    const root = createRoot(document.body.appendChild(document.createElement('div')))

    await act(async () => { root.render(<SshPanel api={api} controller={controller} />) })
    await act(async () => { await Promise.resolve() })
    await act(async () => { document.querySelector<HTMLButtonElement>('#dsh-ssh-tab-terminal')?.click() })
    const hostSelect = document.querySelector<HTMLSelectElement>('select')
    expect(hostSelect).not.toBeNull()
    await act(async () => {
      if (hostSelect === null) return
      hostSelect.value = 'production'
      hostSelect.dispatchEvent(new Event('change', { bubbles: true }))
    })

    await act(async () => { document.querySelector<HTMLButtonElement>('#dsh-ssh-tab-hosts')?.click() })
    expect(hostSelect?.closest('div[hidden]')).not.toBeNull()
    await act(async () => { document.querySelector<HTMLButtonElement>('#dsh-ssh-tab-terminal')?.click() })
    expect(document.querySelector<HTMLSelectElement>('select')?.value).toBe('production')

    await act(async () => { root.unmount() })
  })

  it('exposes a proper multiplication-sign close control', async () => {
    const api = { listHosts: vi.fn(async () => []) } as unknown as SshApi
    const close = vi.fn()
    const controller = { close } as unknown as PanelController
    const root = createRoot(document.body.appendChild(document.createElement('div')))

    await act(async () => { root.render(<SshPanel api={api} controller={controller} />) })
    const button = Array.from(document.querySelectorAll('button')).find(candidate => candidate.textContent === '×')
    expect(button).toBeDefined()
    await act(async () => { button?.click() })
    expect(close).toHaveBeenCalledOnce()

    await act(async () => { root.unmount() })
  })
})
