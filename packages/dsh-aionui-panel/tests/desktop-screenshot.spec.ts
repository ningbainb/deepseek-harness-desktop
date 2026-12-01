import { describe, expect, it, vi } from 'vitest'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { bindScreenshotComposer, type ScreenshotEvent, type ScreenshotTarget } from '../src/client/desktop-screenshot.ts'

const id = 'session-1' as SessionId
const otherId = 'session-2' as SessionId
const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0])

function fixture() {
  const first = {
    sessionId: id, generation: {}, canAttach: vi.fn(() => true),
    attach: vi.fn(() => true), notify: vi.fn(),
  }
  const second = { ...first, sessionId: otherId, generation: {}, attach: vi.fn(() => true), notify: vi.fn() }
  let current: ScreenshotTarget | undefined = first
  let emit!: (event: ScreenshotEvent) => true | undefined
  let changed!: () => void
  const removeListener = vi.fn()
  const unsubscribe = vi.fn()
  const startScreenshotSelection = vi.fn(async () => true)
  const prepared = new File(['processed screenshot'], 'screenshot.png', { type: 'image/png' })
  const prepare = vi.fn(async (_file: File, _signal: AbortSignal) => prepared)
  const binding = bindScreenshotComposer({
    startScreenshotSelection,
    onScreenshotSelection(listener) { emit = listener; return removeListener },
  }, {
    current: () => current,
    subscribe(listener) { changed = listener; return unsubscribe },
    prepare,
    token: () => 'toolbar-token',
  })
  return {
    first, second, binding, emit, startScreenshotSelection, prepare, prepared, removeListener, unsubscribe,
    select(target?: ScreenshotTarget) { current = target; changed() },
  }
}

describe('desktop screenshot composer', () => {
  it('routes the selection back to the pinned input and inserts a draft image', async () => {
    const f = fixture()
    await f.binding.start(id)
    expect(f.startScreenshotSelection).toHaveBeenCalledExactlyOnceWith('toolbar-token')
    expect(f.emit({ phase: 'start', requestId: '42', bindingToken: 'toolbar-token' })).toBe(true)
    f.emit({ phase: 'capture', requestId: '42', bindingToken: 'toolbar-token', bytes: png })
    await vi.waitFor(() => expect(f.first.attach).toHaveBeenCalledExactlyOnceWith(f.prepared))
    expect(f.prepare.mock.calls[0]?.[0].type).toBe('image/png')
  })

  it('drops a capture after leaving the original conversation, even when the user returns', async () => {
    const f = fixture()
    expect(f.emit({ phase: 'start', requestId: '42' })).toBe(true)
    f.select(f.second)
    f.select(f.first)
    f.emit({ phase: 'capture', requestId: '42', bytes: png })
    expect(f.prepare).not.toHaveBeenCalled()
    expect(f.first.attach).not.toHaveBeenCalled()
    expect(f.second.attach).not.toHaveBeenCalled()
  })

  it('aborts preparation if the selected conversation generation changes', async () => {
    const f = fixture()
    let finish!: (value: File) => void
    f.prepare.mockImplementation(() => new Promise(resolve => { finish = resolve }))
    expect(f.emit({ phase: 'start', requestId: '42' })).toBe(true)
    f.emit({ phase: 'capture', requestId: '42', bytes: png })
    f.select({ ...f.first, generation: {} })
    expect(f.prepare.mock.calls[0]?.[1].aborted).toBe(true)
    finish(f.prepared)
    await Promise.resolve()
    expect(f.first.attach).not.toHaveBeenCalled()
  })

  it('refuses an unavailable input and rejects invalid images without admitting a draft', () => {
    const f = fixture()
    f.select(undefined)
    expect(f.emit({ phase: 'start', requestId: '42' })).toBeUndefined()
    f.select(f.first)
    expect(f.emit({ phase: 'start', requestId: '43' })).toBe(true)
    f.emit({ phase: 'capture', requestId: '43', bytes: new Uint8Array([1, 2, 3]) })
    expect(f.prepare).not.toHaveBeenCalled()
    expect(f.first.notify).toHaveBeenCalledWith('screenshot.failed')
    f.binding.dispose()
    expect(f.removeListener).toHaveBeenCalledOnce()
    expect(f.unsubscribe).toHaveBeenCalledOnce()
  })
})
