import { expect, it, vi } from 'vitest'
import { apply } from '../src/client/index.ts'
import type { TaskBoardSettingsCardFace } from '../src/client/TaskBoardSettingsCard.tsx'

it('keeps the dock settings card usable without a second board scheduler or session watcher', async () => {
  const cleanup: Array<() => void> = []
  const value = { enabled: true, announceToAgent: false }
  const scope = {
    getSnapshot: () => ({ status: 'ready', writable: true, value, user: value }),
    subscribe: vi.fn(() => () => {}),
    set: vi.fn(async (field: keyof typeof value, enabled: boolean) => { value[field] = enabled }),
  }
  const register = vi.fn()
  const fetch = vi.fn()
  const get = vi.fn(() => ({ bind: () => scope }))
  vi.stubGlobal('location', { search: '?desktop-dock-setting=personal-prompt&desktop-dock-theme=dark' })
  vi.stubGlobal('fetch', fetch)
  try {
    apply({
      effect: (start: () => () => void) => { cleanup.push(start()) },
      locale: { register: () => () => {} },
      slots: { inject: (_slot: string, setup: () => void) => setup(), register }, get,
    } as unknown as Parameters<typeof apply>[0])
    expect(register).toHaveBeenCalledOnce()
    const card = register.mock.calls[0]![0] as { name: string; id: string; inject(): TaskBoardSettingsCardFace }
    expect(card).toMatchObject({ name: 'web-ui.plugin.item', id: 'task-board' })
    const form = card.inject()
    expect(form.hooks.taskBoardSettingsCard.getSnapshot().enabled.text).toBe('true')
    form.edit('announceToAgent', 'true')
    form.save()
    await vi.waitFor(() => expect(form.hooks.taskBoardSettingsCard.getSnapshot().dirty).toBe(false))
    expect(scope.set).toHaveBeenCalledWith('announceToAgent', true)
    expect(value.announceToAgent).toBe(true)
    expect(scope.subscribe).toHaveBeenCalledOnce()
    expect(get.mock.calls).toEqual([['webUiSettings']])
    expect(fetch).not.toHaveBeenCalled()
  } finally {
    for (const dispose of cleanup.reverse()) dispose()
    vi.unstubAllGlobals()
  }
})
