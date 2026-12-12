// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { ScheduleTiming } from '../src/client/board/ScheduleTiming.tsx'

it('commits a complete time once, preserves Sunday and leaves complex schedules untouched', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  const save = vi.fn()
  const render = (cron: string) => act(async () => root.render(<ScheduleTiming cron={cron} onChange={save} />))
  try {
    await render('05 09 * * 7')
    const repeat = host.querySelector('select')!
    const clock = host.querySelector('input')!
    expect(repeat.value).toBe('0')
    expect(clock.value).toBe('09:05')
    const type = (value: string) => act(async () => {
      clock.focus()
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(clock, value)
      clock.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await type('09:25')
    await act(async () => { clock.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
    expect(document.activeElement).toBe(clock)
    expect(clock.value).toBe('09:05')
    await type('')
    await act(async () => clock.blur())
    expect(clock.value).toBe('09:05')
    await type('00:40')
    expect(save).not.toHaveBeenCalled()
    await act(async () => clock.blur())
    expect(save.mock.calls).toEqual([['40 0 * * 7']])
    await render('40 0 * * 7')
    await act(async () => {
      repeat.value = '1-5'
      repeat.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(save).toHaveBeenLastCalledWith('40 0 * * 1-5')
    for (const cron of ['*/10 9 * * *', '0 7,8 * * 1', '0 8 1 * *', '0 8 * 2 *', '0 8 * * 2,4', '0 24 * * *']) {
      await render(cron)
      expect(host.childElementCount).toBe(0)
    }
    expect(save).toHaveBeenCalledTimes(2)
  } finally {
    await act(async () => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  }
})
