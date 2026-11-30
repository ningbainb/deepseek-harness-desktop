// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { defaultSettings } from '../src/core/settings.ts'
import { WinControlCard } from '../src/client/WinControlCard.tsx'
import { en, zh } from '../src/client/locales.ts'

afterEach(() => { vi.unstubAllGlobals() })

it.each([en, zh])('keeps the committed settings and offers a retry after the profile fails', async dictionary => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const saved = defaultSettings()
  saved.bridge.screenshotScale = 0.5
  const submissions: unknown[] = []
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
    if (init.method === 'GET') return Response.json({
      platform: 'win32', installedVersions: [], bridgedToolCount: 0,
      settings: defaultSettings(), installer: { state: 'idle', logs: [], mirrors: [] }, mirrors: [],
    })
    submissions.push(JSON.parse(String(init.body)))
    return submissions.length === 1
      ? Response.json({ error: 'bridge-profile-sync-pending', settings: saved, problems: [] }, { status: 500 })
      : Response.json({ settings: saved, problems: [] })
  })
  const container = document.createElement('div')
  const root = createRoot(container)
  const button = () => container.querySelector<HTMLButtonElement>('footer button')!
  try {
    await act(async () => { root.render(<WinControlCard t={key => dictionary[key]} />) })
    await act(async () => { container.querySelector<HTMLButtonElement>('[data-win-scale="0.25"]')!.click() })
    await act(async () => { button().click() })
    expect(container.querySelector('[data-win-scale="0.5"]')?.getAttribute('aria-pressed')).toBe('true')
    expect(container.querySelector('footer')?.textContent).toContain(dictionary.bridgeSyncPending)
    expect(button().textContent).toBe(dictionary.retryBridgeSync)
    expect(button().disabled).toBe(false)
    await act(async () => { button().click() })
    expect(submissions).toEqual([expect.objectContaining({ bridge: expect.objectContaining({ screenshotScale: 0.25 }) }), saved])
    expect(container.querySelector('footer')?.textContent).toContain(dictionary.savedNotice)
    expect(button().textContent).toBe(dictionary.saveSettings)
  } finally { await act(async () => root.unmount()) }
})

it('keeps newer draft edits while an earlier settings request is in flight', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const pending = Promise.withResolvers<Response>()
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => init.method === 'GET'
    ? Response.json({ platform: 'win32', installedVersions: [], bridgedToolCount: 0, settings: defaultSettings(), installer: { state: 'idle', logs: [], mirrors: [] }, mirrors: [] })
    : pending.promise)
  const container = document.createElement('div')
  const root = createRoot(container)
  const scale = (value: string) => container.querySelector<HTMLButtonElement>(`[data-win-scale="${value}"]`)!
  try {
    await act(async () => { root.render(<WinControlCard t={key => en[key]} />) })
    await act(async () => { scale('0.5').click() })
    await act(async () => { container.querySelector<HTMLButtonElement>('footer button')!.click() })
    await act(async () => { scale('0.25').click() })
    const committed = defaultSettings()
    committed.bridge.screenshotScale = 0.5
    await act(async () => { pending.resolve(Response.json({ error: 'bridge-profile-sync-pending', settings: committed, problems: [] }, { status: 500 })) })
    expect(scale('0.25').getAttribute('aria-pressed')).toBe('true')
    expect(container.querySelector('footer button')?.textContent).toBe(en.saveSettings)
  } finally { await act(async () => root.unmount()) }
})
