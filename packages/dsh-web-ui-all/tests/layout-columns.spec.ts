// @vitest-environment jsdom
import type { Context } from '@deepseek-ai/cordis'
import { expect, it, vi } from 'vitest'
import { apply } from '../src/client/index.ts'

it('reuses the discovered shell columns for observation, including after a shell remount', async () => {
  function mount() {
    document.body.innerHTML = '<main><aside class="shell_sidebarCol"></aside><section class="shell_centerCol"></section><div class="shell_detailsCol" data-rightbar-col></div></main>'
    return document.body.firstElementChild!
  }
  const original = mount()
  let nextFrame: FrameRequestCallback | undefined
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { nextFrame = callback; return 1 })
  vi.stubGlobal('cancelAnimationFrame', () => {})
  const select = vi.spyOn(document, 'querySelector')
  let dispose: (() => void) | undefined
  try {
    apply({ effect(start: () => () => void) { dispose ??= start() } } as unknown as Context)
    const initialQueries = select.mock.calls.length
    expect(original.querySelector('[data-pane="conversation"]')).toBe(original.children[1])
    select.mockClear()
    const replacement = mount()
    await Promise.resolve()
    expect(nextFrame).toBeTypeOf('function')
    nextFrame!(0)
    expect(replacement.children[0]?.getAttribute('data-pane')).toBe('sidebar')
    expect(replacement.children[2]?.getAttribute('data-pane')).toBe('details')
    expect(replacement.hasAttribute('data-dsh-frame')).toBe(true)
    expect([initialQueries, select.mock.calls.length]).toEqual([5, 5])
  } finally {
    dispose?.()
    select.mockRestore()
    vi.unstubAllGlobals()
    document.body.replaceChildren()
  }
})
