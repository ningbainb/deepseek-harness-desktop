/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { DockSettingsPage, dockSettingFromUrl } from '../src/client/DockSettingsPage.tsx'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  window.sessionStorage.clear()
  window.history.replaceState({}, '', '/')
})

it('keeps the native model form mounted if the relay slot fails to render', () => {
  window.history.replaceState({}, '', '/?desktop-dock-setting=models')
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
  let broken = true
  const slot = (_slot: string, _owner: unknown, opts: { only: string }) => {
    if (opts.only !== 'relay') return <input aria-label="native model" />
    if (broken) throw new Error('fixture failure')
    return <p>Relay back</p>
  }
  render(<DockSettingsPage renderSlot={slot as never} t={key => key} />)
  const input = screen.getByLabelText('native model') as HTMLInputElement
  fireEvent.change(input, { target: { value: 'pending' } })
  broken = false
  fireEvent.click(screen.getByRole('button', { name: 'retryPanel' }))
  expect(screen.getByText('Relay back')).toBeTruthy()
  expect(screen.getByLabelText('native model')).toBe(input)
  expect(input.value).toBe('pending')
})

it('keeps one model advanced page title and makes all explanatory text expandable without moving settings controls', () => {
  window.history.replaceState({}, '', '/?desktop-dock-setting=value-mode')
  render(<DockSettingsPage renderSlot={(() => <button>Original settings</button>) as never} t={key => key} />)
  expect(screen.getAllByRole('heading', { level: 1, name: '模型高级：性价比模式' })).toHaveLength(1)
  const details = document.querySelector<HTMLDetailsElement>('[data-dock-page-details]')
  expect(details).not.toBeNull()
  expect(details!.open).toBe(false)
  expect(details!.textContent).toContain('保留已保存的模型 ID 和配置')
  expect(details!.textContent).toContain('团队成员、任务与协作操作位于会话中')
  expect(details!.contains(screen.getByRole('button', { name: 'Original settings' }))).toBe(false)
  fireEvent.click(details!.querySelector('summary')!)
  expect(details!.open).toBe(true)
  expect(screen.queryByRole('switch', { name: 'Agent Team' })).toBeNull()
  act(() => window.dispatchEvent(new CustomEvent('dsh:dock-setting', { detail: 'agent-team' })))
  expect(screen.getByRole('switch', { name: 'Agent Team' })).toBeTruthy()
})

it('loads scoped growth sources after the user opens the local growth summary', async () => {
  window.history.replaceState({}, '', '/?desktop-dock-setting=personal-prompt')
  const recapTime = Date.UTC(2026, 11, 7, 3)
  const fetch = vi.fn(async (path: string, _options?: RequestInit) => {
    if (path === '/api/dsh-memory/review-stats') {
      return Response.json({ ok: true, review: { mode: 'active', revision: 7, confirmed: 3, dismissed: 2 } })
    }
    if (path === '/api/dsh-memory/growth-observations') {
      return Response.json({ ok: true, growth: { mode: 'off', revision: 0, corrections: 0, memoryRequests: 0 } })
    }
    if (path === '/api/dsh-task-board/v3/review-stats') {
      return Response.json({ mode: 'paused', revision: 9, accepted: 4, needsWork: 1,
        firstReviews: { accepted: 2, needsWork: 2 },
        acceptedDuration: { medianMs: 3_250, samples: 4 },
        lastRecap: { completedAt: recapTime, accepted: 2, needsWork: 1 } })
    }
    if (path === '/api/dsh-task-board/v3/skill-releases?growth=1') return new Response(null, { status: 400 })
    throw new Error('unexpected request')
  })
  vi.stubGlobal('fetch', fetch)
  render(<DockSettingsPage renderSlot={(() => <button>Original preferences</button>) as never} t={key => key} />)
  const summary = screen.getByText('dockGrowthTitle', { selector: 'summary' })
  const details = summary.closest('details')!
  expect(details.open).toBe(false)
  expect(fetch).not.toHaveBeenCalled()
  fireEvent.click(summary)
  const memory = within(await screen.findByRole('region', { name: 'dockGrowthMemory' }))
  expect(await memory.findByText('dockGrowthActive')).toBeTruthy()
  expect(memory.getByText('3')).toBeTruthy()
  const task = within(await screen.findByRole('region', { name: 'dockGrowthTasks' }))
  expect(await task.findByText('dockGrowthPaused')).toBeTruthy()
  expect(task.getByText('4')).toBeTruthy()
  expect(task.getByText('dockGrowthFirstPass').closest('div')?.querySelector('dd')?.textContent).toBe('2/4')
  expect(task.getByText('dockGrowthAcceptedDuration').closest('div')?.querySelector('dd')?.textContent).toBe('3.25 s')
  expect(task.getByText('dockGrowthLastRecap').closest('section')?.querySelector('time')?.dateTime).toBe(new Date(recapTime).toISOString())
  const conversation = within(await screen.findByRole('region', { name: 'dockGrowthConversation' }))
  const growthMode = await conversation.findByRole('combobox', { name: 'dockGrowthConversationMode' }) as HTMLSelectElement
  expect(growthMode.value).toBe('off')
  expect(fetch.mock.calls.map(([path]) => path).sort()).toEqual([
    '/api/dsh-memory/growth-observations', '/api/dsh-memory/review-stats',
    '/api/dsh-task-board/v3/review-stats', '/api/dsh-task-board/v3/skill-releases?growth=1',
  ])
  expect(fetch.mock.calls.every(([, options]) => options?.method === undefined && options?.cache === 'no-store')).toBe(true)
  expect(screen.queryByRole('region', { name: 'dockGrowthSkills' })).toBeNull()
  expect(screen.getByRole('button', { name: 'Original preferences' })).toBeTruthy()
})

it('changes the shortcut from embedded preferences without expanding the growth summary', async () => {
  window.history.replaceState({}, '', '/?desktop-dock-setting=personal-prompt')
  let pinned = false
  let notify: (() => void) | undefined
  vi.stubGlobal('dshDockSettings', {
    getGrowthShortcutPinned: async () => pinned,
    setGrowthShortcutPinned: async (next: boolean) => { pinned = next; notify?.(); return pinned },
    onGrowthShortcutChanged: (callback: () => void) => { notify = callback; return () => { notify = undefined } },
  })
  const fetch = vi.spyOn(window, 'fetch')
  render(<DockSettingsPage renderSlot={(() => null) as never} t={key => key} />)
  const pin = await screen.findByRole<HTMLButtonElement>('button', { name: 'growthShortcutPin' })
  await waitFor(() => expect(pin.disabled).toBe(false))
  fireEvent.click(pin)
  const unpin = await screen.findByRole<HTMLButtonElement>('button', { name: 'growthShortcutUnpin' })
  expect(pinned).toBe(true)
  fireEvent.click(unpin)
  await screen.findByRole('button', { name: 'growthShortcutPin' })
  expect(pinned).toBe(false)
  expect(screen.getByText('dockGrowthTitle', { selector: 'summary' }).closest('details')?.open).toBe(false)
  expect(fetch).not.toHaveBeenCalled()
})

it('keeps disabled or unavailable review domains distinct and cancels hidden reads', async () => {
  window.history.replaceState({}, '', '/?desktop-dock-setting=memory')
  const signals: AbortSignal[] = []
  const fetch = vi.fn(async (path: string, options?: RequestInit) => {
    signals.push(options!.signal!)
    if (path === '/api/dsh-memory/review-stats') {
      return Response.json({ ok: true, review: { mode: 'off', revision: 2, confirmed: 9, dismissed: 9 } })
    }
    return new Response(null, { status: 404 })
  })
  vi.stubGlobal('fetch', fetch)
  render(<DockSettingsPage renderSlot={(() => null) as never} t={key => key} />)
  const summary = screen.getByText('dockGrowthTitle', { selector: 'summary' })
  fireEvent.click(summary)
  const memory = within(await screen.findByRole('region', { name: 'dockGrowthMemory' }))
  expect(await memory.findByText('dockGrowthOff')).toBeTruthy()
  expect(memory.queryByText('9')).toBeNull()
  const task = within(await screen.findByRole('region', { name: 'dockGrowthTasks' }))
  expect(await task.findByText('dockGrowthUnavailable')).toBeTruthy()
  fireEvent.click(summary)
  await waitFor(() => expect(signals.every(signal => signal.aborted)).toBe(true))
  act(() => window.dispatchEvent(new CustomEvent('dsh:dock-setting', { detail: 'models' })))
  expect(screen.queryByText('dockGrowthTitle', { selector: 'summary' })).toBeNull()
})

it('retains model connection guidance behind an accessible disclosure while provider controls stay directly available', () => {
  window.history.replaceState({}, '', '/?desktop-dock-setting=models')
  render(<DockSettingsPage renderSlot={((_slot: string, _owner: unknown, options: { only?: string }) => <button>{options.only}</button>) as never} t={key => key} />)
  const details = document.querySelector<HTMLDetailsElement>('[data-dock-connection-details]')
  expect(details).not.toBeNull()
  expect(details!.open).toBe(false)
  expect(details!.textContent).toContain('其他自定义供应商')
  expect(details!.textContent).toContain('获取可用模型')
  expect(details!.contains(screen.getByRole('button', { name: 'relay' }))).toBe(false)
  fireEvent.click(details!.querySelector('summary')!)
  expect(details!.open).toBe(true)
})

it('renders the original market settings section without replacing or losing the previous local form', () => {
  window.history.replaceState({}, '', '/?desktop-dock-setting=skill-market')
  const renderSlot = vi.fn((slot, _owner, options) => <textarea aria-label={`${slot}:${options.only}`} />)
  render(<DockSettingsPage renderSlot={renderSlot as never} t={key => key} />)
  expect(screen.getByRole('textbox').getAttribute('aria-label')).toBe('settings.section:agent-plugin-workspace')
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'market search draft' } })
  act(() => window.dispatchEvent(new CustomEvent('dsh:dock-setting', { detail: 'memory' })))
  expect(window.location.search).toBe('?desktop-dock-setting=skill-market')
  expect(screen.getByRole('textbox').getAttribute('aria-label')).toBe('web-ui.plugin.item:memory')
  act(() => window.dispatchEvent(new CustomEvent('dsh:dock-setting', { detail: 'skill-market' })))
  expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('market search draft')
})

it('switches tabs without history operations and restores a reloaded window without overriding a new deep link', () => {
  window.history.replaceState({ router: { index: 7 } }, '', '/?desktop-dock-setting=models&desktop-dock-theme=light')
  const link = window.location.href
  const initialLength = window.history.length
  const replace = vi.spyOn(window.history, 'replaceState')
  const push = vi.spyOn(window.history, 'pushState')
  const navigation = { type: 'navigate', timeOrigin: 1 }
  vi.stubGlobal('performance', {
    now: window.performance.now.bind(window.performance),
    get timeOrigin() { return navigation.timeOrigin },
    getEntriesByType: () => [{ type: navigation.type }],
  })
  const mount = () => render(<DockSettingsPage renderSlot={(() => null) as never} t={key => key} />)
  const initial = mount()
  act(() => {
    window.dispatchEvent(new CustomEvent('dsh:dock-setting', { detail: 'plugin-options' }))
    window.dispatchEvent(new CustomEvent('dsh:dock-plugin', { detail: '@example/plugin' }))
    window.dispatchEvent(new CustomEvent('dsh:dock-theme', { detail: 'dark' }))
  })
  expect(window.location.href).toBe(link)
  expect(window.history.length).toBe(initialLength)
  expect(window.history.state).toEqual({ router: { index: 7 } })
  expect(replace).not.toHaveBeenCalled()
  expect(push).not.toHaveBeenCalled()
  initial.unmount()
  navigation.type = 'reload'
  navigation.timeOrigin++
  const restored = mount()
  expect(screen.getByRole('main').dataset.dshDockSettings).toBe('plugin-options')
  expect(screen.getByRole('main').dataset.theme).toBe('dark')
  expect(screen.getByText('@example/plugin')).toBeTruthy()
  restored.unmount()
  // A new window can inherit a copy of its opener's sessionStorage even at the same URL.
  navigation.type = 'navigate'
  navigation.timeOrigin++
  const fresh = mount()
  expect(screen.getByRole('main').dataset.dshDockSettings).toBe('models')
  fresh.unmount()
  // A different deep link is authoritative even if its renderer then reloads.
  window.history.replaceState(null, '', '/?desktop-dock-setting=memory&desktop-dock-theme=light')
  navigation.type = 'reload'
  navigation.timeOrigin++
  const external = mount()
  expect(screen.getByRole('main').dataset.dshDockSettings).toBe('memory')
  expect(screen.getByRole('main').dataset.theme).toBe('light')
  expect(screen.queryByText('@example/plugin')).toBeNull()
  external.unmount()
})

it('keeps switching tabs when session storage is unavailable', () => {
  window.history.replaceState(null, '', '/?desktop-dock-setting=models')
  vi.spyOn(window, 'sessionStorage', 'get').mockImplementation(() => { throw new DOMException('Unavailable', 'SecurityError') })
  render(<DockSettingsPage renderSlot={(() => null) as never} t={key => key} />)
  act(() => window.dispatchEvent(new CustomEvent('dsh:dock-setting', { detail: 'memory' })))
  expect(screen.getByRole('main').dataset.dshDockSettings).toBe('memory')
  expect(window.location.search).toBe('?desktop-dock-setting=models')
})

it('retains the dedicated document theme after late native theme adoption and releases ownership on unmount', async () => {
  window.history.replaceState({}, '', '/?desktop-dock-setting=models&desktop-dock-theme=dark')
  const root = document.documentElement
  root.style.colorScheme = 'light'
  document.body.removeAttribute('data-ds-dark-theme')
  const { unmount } = render(<DockSettingsPage renderSlot={(() => null) as never} t={key => key} />)
  expect(document.body.hasAttribute('data-ds-dark-theme')).toBe(true)
  expect(root.style.colorScheme).toBe('dark')
  root.style.colorScheme = 'light'
  document.body.removeAttribute('data-ds-dark-theme')
  await waitFor(() => {
    expect(document.body.hasAttribute('data-ds-dark-theme')).toBe(true)
    expect(root.style.colorScheme).toBe('dark')
  })
  act(() => window.dispatchEvent(new CustomEvent('dsh:dock-theme', { detail: 'light' })))
  expect(document.body.hasAttribute('data-ds-dark-theme')).toBe(false)
  expect(root.style.colorScheme).toBe('light')
  document.body.setAttribute('data-ds-dark-theme', '')
  root.style.colorScheme = 'dark'
  await waitFor(() => {
    expect(document.body.hasAttribute('data-ds-dark-theme')).toBe(false)
    expect(root.style.colorScheme).toBe('light')
  })
  unmount()
  expect(root.style.colorScheme).toBe('light')
  expect(document.body.hasAttribute('data-ds-dark-theme')).toBe(false)
  root.style.colorScheme = 'dark'
  document.body.setAttribute('data-ds-dark-theme', '')
  await Promise.resolve()
  expect(root.style.colorScheme).toBe('dark')
  expect(document.body.hasAttribute('data-ds-dark-theme')).toBe(true)
  root.style.colorScheme = 'light'
  document.body.removeAttribute('data-ds-dark-theme')
})

it('accepts known setting ids and maps the retired relay URL to Models', () => {
  window.history.replaceState({}, '', '/?desktop-dock-setting=relay')
  expect(dockSettingFromUrl()).toBe('models')
  window.history.replaceState({}, '', '/?desktop-dock-setting=memory')
  expect(dockSettingFromUrl()).toBe('memory')
  window.history.replaceState({}, '', '/?desktop-dock-setting=https://example.com')
  expect(dockSettingFromUrl()).toBeUndefined()
})

it('loads one form at a time and preserves drafts when returning to an opened form', () => {
  const renderSlot = vi.fn((_slot, _owner, options) => <textarea aria-label={options.only} defaultValue="" />)
  render(<DockSettingsPage renderSlot={renderSlot as never} t={key => key} />)
  expect(screen.getAllByRole('textbox')).toHaveLength(1)
  fireEvent.change(screen.getByLabelText('value-mode'), { target: { value: 'unsaved draft' } })
  act(() => window.dispatchEvent(new CustomEvent('dsh:dock-setting', { detail: 'memory' })))
  expect(screen.getAllByRole('textbox')).toHaveLength(1)
  expect(screen.getByRole('textbox').getAttribute('aria-label')).toBe('memory')
  act(() => window.dispatchEvent(new CustomEvent('dsh:dock-setting', { detail: 'value-mode' })))
  expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('unsaved draft')
  act(() => window.dispatchEvent(new CustomEvent('dsh:dock-setting', { detail: 'untrusted' })))
  expect(screen.getByRole('textbox').getAttribute('aria-label')).toBe('value-mode')
})

it('uses the opening theme and updates it without losing the active form', () => {
  window.history.replaceState({}, '', '/?desktop-dock-setting=relay&desktop-dock-theme=light')
  render(<DockSettingsPage renderSlot={((_slot: string, _owner: unknown, options: { only: string }) => options.only === 'relay'
    ? <div data-testid="bai-provider" />
    : <input aria-label="draft" />) as never} t={key => key} />)
  fireEvent.change(screen.getByLabelText('draft'), { target: { value: 'keep' } })
  expect(screen.getByRole('main').dataset.theme).toBe('light')
  act(() => window.dispatchEvent(new CustomEvent('dsh:dock-theme', { detail: 'dark' })))
  expect(screen.getByRole('main').dataset.theme).toBe('dark')
  expect((screen.getByLabelText('draft') as HTMLInputElement).value).toBe('keep')
})

it('switches personal forms with the keyboard without losing either draft', () => {
  window.history.replaceState({}, '', '/?desktop-dock-setting=personal-prompt')
  const renderSlot = vi.fn((_slot, _owner, options) => <textarea aria-label={options.only} />)
  render(<DockSettingsPage renderSlot={renderSlot as never} t={key => key} />)
  fireEvent.change(screen.getByLabelText('personal-prompt'), { target: { value: 'prompt draft' } })
  fireEvent.keyDown(screen.getByRole('tab', { name: 'dockResponsePreferences' }), { key: 'ArrowRight' })
  expect(screen.getByRole('tab', { name: 'dockMemory' }).getAttribute('aria-selected')).toBe('true')
  fireEvent.change(screen.getByLabelText('memory'), { target: { value: 'memory draft' } })
  fireEvent.keyDown(screen.getByRole('tab', { name: 'dockMemory' }), { key: 'Home' })
  expect((screen.getByLabelText('personal-prompt') as HTMLTextAreaElement).value).toBe('prompt draft')
  fireEvent.click(screen.getByRole('tab', { name: 'dockMemory' }))
  expect((screen.getByLabelText('memory') as HTMLTextAreaElement).value).toBe('memory draft')
})

it('clears a stale skin palette when a theme-only update arrives without losing drafts', () => {
  window.history.replaceState({}, '', '/?desktop-dock-setting=personal-prompt')
  render(<DockSettingsPage renderSlot={(() => <input aria-label="draft" />) as never} t={key => key} />)
  fireEvent.change(screen.getByLabelText('draft'), { target: { value: 'retained' } })
  const page = screen.getByRole('main')
  act(() => window.dispatchEvent(new CustomEvent('dsh:dock-palette', {
    detail: { background: '#e8ecf5', foreground: '#242a34', accent: '#416bd4', border: '#dce1e8' },
  })))
  expect(page.style.getPropertyValue('--dsw-alias-bg-layer-1')).toBe('#e8ecf5')
  act(() => window.dispatchEvent(new CustomEvent('dsh:dock-theme', { detail: 'dark' })))
  expect(page.dataset.theme).toBe('dark')
  expect(document.body.hasAttribute('data-ds-dark-theme')).toBe(true)
  expect(document.documentElement.style.colorScheme).toBe('dark')
  expect(page.style.getPropertyValue('--dsw-alias-bg-layer-1')).toBe('')
  expect(page.style.getPropertyValue('--dsw-alias-label-primary')).toBe('')
  expect((screen.getByLabelText('draft') as HTMLInputElement).value).toBe('retained')
})

it('applies a fresh committed palette after its theme update', () => {
  render(<DockSettingsPage renderSlot={(() => <input aria-label="draft" />) as never} t={key => key} />)
  const page = screen.getByRole('main')
  act(() => {
    window.dispatchEvent(new CustomEvent('dsh:dock-theme', { detail: 'dark' }))
    window.dispatchEvent(new CustomEvent('dsh:dock-palette', {
      detail: { background: '#123456', foreground: '#ddeeff', accent: '#3366ff', border: '#445566' },
    }))
  })
  expect(page.dataset.theme).toBe('dark')
  expect(page.style.getPropertyValue('--dsw-alias-bg-layer-1')).toBe('#123456')
  expect(page.style.getPropertyValue('--dsw-alias-label-primary')).toBe('#ddeeff')
  expect(page.style.getPropertyValue('--dsw-alias-brand-primary')).toBe('#3366ff')
  expect(page.style.getPropertyValue('--dsw-alias-border-l2')).toBe('#445566')
})
