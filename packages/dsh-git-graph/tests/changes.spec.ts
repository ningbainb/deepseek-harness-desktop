// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { subscribeChanges } from '../src/client/api.ts'

function navigation(name: string, nextHopProtocol: string, elapsed: number) {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  vi.stubGlobal('performance', {
    now: () => elapsed,
    getEntriesByType: (type: string) => type === 'navigation' ? [{ name, nextHopProtocol }] : [],
  })
  const streams: Array<EventTarget & { url: string; close: () => void }> = []
  vi.stubGlobal('EventSource', class extends EventTarget {
    close = vi.fn()
    constructor(readonly url: string) { super(); streams.push(this) }
  })
  return streams
}

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('keeps an HTTP/1.1 startup connection free and refreshes at the first Git poll', () => {
  const streams = navigation('http://127.0.0.1:1234/', 'http/1.1', 4000)
  const refresh = vi.fn()
  const stop = subscribeChanges('D:/work & notes', refresh)
  vi.advanceTimersByTime(25_999)
  expect(streams).toHaveLength(0)
  expect(refresh).not.toHaveBeenCalled()
  vi.advanceTimersByTime(1)
  expect(refresh).toHaveBeenCalledOnce()
  expect(streams.map(stream => stream.url)).toEqual(['/git/events?path=D%3A%2Fwork%20%26%20notes'])
  streams[0]!.dispatchEvent(new Event('change'))
  expect(refresh).toHaveBeenCalledTimes(2)
  stop()
  expect(streams[0]!.close).toHaveBeenCalledOnce()
})

it('does not start a deferred watch or refresh a workspace after switching away', () => {
  const streams = navigation('https://localhost/', 'http/1.1', 100)
  const refresh = vi.fn()
  const stop = subscribeChanges('/old', refresh)
  stop()
  vi.advanceTimersByTime(60_000)
  expect(streams).toHaveLength(0)
  expect(refresh).not.toHaveBeenCalled()
})

it.each([
  ['dsh-runtime://app/', 'http/1.1', 300],
  ['https://localhost/', 'h2', 300],
  ['http://localhost/', 'http/1.1', 30_000],
] as const)('subscribes immediately on %s with %s at %d ms', (url, protocol, elapsed) => {
  const streams = navigation(url, protocol, elapsed)
  const refresh = vi.fn()
  const stop = subscribeChanges('/project', refresh)
  expect(streams).toHaveLength(1)
  streams[0]!.dispatchEvent(new Event('change'))
  expect(refresh).toHaveBeenCalledOnce()
  stop()
  expect(streams[0]!.close).toHaveBeenCalledOnce()
})
