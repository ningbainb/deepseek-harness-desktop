/** mux: live-event client, SSE delivery + stall-driven polling fallback. */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { MuxClient, type EventSourceLike, type MuxClientOptions } from './mux.ts'
import type { HistoryPage } from './api.ts'

/** A recorded fake EventSource (delivery driven by the test). */
interface FakeSource extends EventSourceLike {
  url: string
  closed: boolean
  close: () => void
}

/** Create an EventSource factory that records every opened source. */
function makeSources(): { factory: (url: string) => EventSourceLike; sources: FakeSource[] } {
  const sources: FakeSource[] = []
  const factory = (url: string): EventSourceLike => {
    const source: FakeSource = {
      url,
      onmessage: null,
      onerror: null,
      closed: false,
      close: () => { source.closed = true },
    }
    sources.push(source)
    return source
  }
  return { factory, sources }
}

/** One history page whose events carry sequential ids. */
function pageOf(seqs: readonly number[]): HistoryPage {
  return {
    hasMore: false,
    events: seqs.map(seq => ({
      event: { type: 'user/message', seq, time: seq * 1_000, data: { text: String(seq) } },
    })),
  } as unknown as HistoryPage
}

/** A server-request envelope carrying one mux frame (the SSE wire shape). */
function envelopeWith(payload: unknown): string {
  return JSON.stringify({ type: 'server-request', rpcId: 'r1', method: 'events.mux', payload })
}

/** Options common to every test: tight clocks, injected data source. */
function baseOptions(pollLatest: NonNullable<MuxClientOptions['pollLatest']>, factory: (url: string) => EventSourceLike) {
  return { sourceFactory: factory, pollLatest, stallThresholdMs: 800, pollIntervalMs: 400 }
}

describe('MuxClient polling fallback', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  it('does not poll while the SSE channel is fresh', async () => {
    const { factory } = makeSources()
    const pollLatest = vi.fn(async (_sessionId: string) => pageOf([0]))
    const client = new MuxClient('/m/api/events.mux', baseOptions(pollLatest, factory))
    const frames: unknown[] = []
    client.onFrame(frame => { frames.push(frame) })
    client.start()
    client.observe('s1')
    await vi.advanceTimersByTimeAsync(400) // well under the stall threshold
    expect(pollLatest).not.toHaveBeenCalled()
    expect(frames).toHaveLength(0)
    client.stop()
  })

  it('keeps the bounded history RPC running when the browser cannot construct EventSource', async ({ onTestFinished }) => {
    const factory = vi.fn(() => { throw new Error('EventSource unavailable') })
    const http = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      const { rpcId } = JSON.parse(String(init?.body))
      return Response.json({ type: 'server-response', rpcId, result: { ok: true, value: pageOf([1]) } })
    })
    onTestFinished(() => http.mockRestore())
    const client = new MuxClient('/m/api/events.mux', { sourceFactory: factory, pollIntervalMs: 400 })
    const frame = vi.fn()
    const unsubscribe = client.onFrame(frame)
    client.start()
    client.observe('s1')
    await vi.advanceTimersByTimeAsync(0)
    expect(frame).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 's1' }))
    expect(http.mock.calls[0]?.[0]).toBe('/m/api/session.history')
    const init = http.mock.calls[0]?.[1]
    expect(JSON.parse(String(init?.body)).payload).toEqual({ sessionId: 's1', maxMessages: 50 })
    expect(init?.signal).toBeInstanceOf(AbortSignal)
    await vi.advanceTimersByTimeAsync(400)
    expect(http).toHaveBeenCalledTimes(2)
    expect(factory).toHaveBeenCalledTimes(1)
    unsubscribe()
    client.stop()
    await vi.advanceTimersByTimeAsync(2000)
    expect(http).toHaveBeenCalledTimes(2)
  })

  it('keeps a single delayed history read and discards it after leaving and reopening the same session', async () => {
    const { factory, sources } = makeSources()
    const reads: { signal: AbortSignal; finish(page: HistoryPage): void }[] = []
    const pollLatest = vi.fn((_id: string, signal: AbortSignal) => new Promise<HistoryPage>(finish => {
      reads.push({ signal, finish })
    }))
    const client = new MuxClient('/m/api/events.mux', baseOptions(pollLatest, factory))
    const emitted = vi.fn()
    const unsubscribe = client.onFrame(emitted)
    client.start()
    client.observe('s1')
    sources[0]!.onerror!({})
    await vi.advanceTimersByTimeAsync(800)
    expect(reads).toHaveLength(1)

    client.observe('s2')
    client.observe('s1')
    sources[2]!.onerror!({})
    reads[0]!.finish(pageOf([40]))
    await vi.advanceTimersByTimeAsync(0)
    expect(emitted).not.toHaveBeenCalled()
    expect(reads[0]!.signal.aborted).toBe(true)
    expect(reads).toHaveLength(2)
    reads[1]!.finish(pageOf([2]))
    await vi.advanceTimersByTimeAsync(0)
    expect(emitted).toHaveBeenCalledTimes(1)
    expect(emitted).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 's1', event: expect.objectContaining({ seq: 2 }) }))
    await vi.advanceTimersByTimeAsync(400)
    unsubscribe()
    client.stop()
    expect(reads[2]!.signal.aborted).toBe(true)
    expect(sources.every(source => source.closed && !source.onmessage && !source.onerror)).toBe(true)
    reads[2]!.finish(pageOf([3]))
    await vi.advanceTimersByTimeAsync(800)
    expect(emitted).toHaveBeenCalledTimes(1)
    expect(reads).toHaveLength(3)
  })

  it('waits for start and releases an overdue fallback request on the existing scheduler', async () => {
    const { factory, sources } = makeSources()
    const reads: AbortSignal[] = []
    const poll = (_id: string, signal: AbortSignal) => {
      reads.push(signal)
      return new Promise<HistoryPage>(() => {})
    }
    const client = new MuxClient('/m/api/events.mux', baseOptions(poll, factory))
    client.observe('s1')
    expect(sources).toHaveLength(0)
    expect(reads).toHaveLength(0)
    client.start()
    sources[0]!.onerror!({})
    await vi.advanceTimersByTimeAsync(14_800)
    expect(reads).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(400)
    expect(reads).toHaveLength(2)
    expect(reads[0]!.aborted).toBe(true)
    client.observe(undefined)
    expect(reads[1]!.aborted).toBe(true)
    expect(sources[0]!.closed).toBe(true)
    await vi.advanceTimersByTimeAsync(1000)
    expect(reads).toHaveLength(2)
    client.stop()
  })

  it('ignores a closed stream callback and an in-flight fallback page after live SSE recovers', async () => {
    const { factory, sources } = makeSources()
    let finish!: (page: HistoryPage) => void
    const poll = vi.fn(() => new Promise<HistoryPage>(resolve => { finish = resolve }))
    const client = new MuxClient('/m/api/events.mux', baseOptions(poll, factory))
    const emitted = vi.fn()
    client.onFrame(emitted)
    client.start()
    client.observe('s1')
    const oldMessage = sources[0]!.onmessage!
    const oldError = sources[0]!.onerror!
    client.observe('s2')
    sources[1]!.onerror!({})
    sources[1]!.onmessage!({ data: envelopeWith({ type: 'session/subscribed', sessionId: 's2', lastSeq: 4 }) })
    oldMessage({ data: envelopeWith({ type: 'session/subscribed', sessionId: 's1', lastSeq: 90 }) })
    oldError({})
    finish(pageOf([2, 3]))
    await vi.advanceTimersByTimeAsync(1200)
    expect(emitted.mock.calls.map(([frame]) => [frame.type, frame.sessionId])).toEqual([['session/subscribed', 's2']])
    expect(poll).toHaveBeenCalledTimes(1)
    client.stop()
  })

  it('starts polling after silence and emits appended events as session/event frames', async () => {
    const { factory } = makeSources()
    const pages = [pageOf([0]), pageOf([0, 1])]
    const pollLatest = vi.fn(async (_sessionId: string) => pages.shift() ?? pageOf([]))
    const client = new MuxClient('/m/api/events.mux', baseOptions(pollLatest, factory))
    const frames: Array<{ type: string; sessionId: string; event?: { seq: number } }> = []
    client.onFrame(frame => { frames.push(frame as never) })
    client.start()
    client.observe('s1')

    // Nothing live within a poll interval until the stall window passes.
    await vi.advanceTimersByTimeAsync(400)
    expect(pollLatest).not.toHaveBeenCalled()

    // The single tick (400 ms) crosses the 800 ms stall threshold at 1200 ms:
    // the same tick then runs the first poll and emits seq 0.
    await vi.advanceTimersByTimeAsync(800) // 1200ms total -> first stall crossing tick
    expect(pollLatest).toHaveBeenCalledWith('s1', expect.any(AbortSignal))
    expect(frames).toHaveLength(1)
    expect(frames[0]).toMatchObject({ type: 'session/event', sessionId: 's1' })
    expect(frames[0]?.event).toMatchObject({ seq: 0 })

    // The next poll emits only the appended event (seq 1), not seq 0 again.
    await vi.advanceTimersByTimeAsync(400)
    expect(frames).toHaveLength(2)
    expect(frames[1]?.event).toMatchObject({ seq: 1 })
    client.stop()
  })

  it('keeps the watermark so a repeated page never re-emits old events', async () => {
    const { factory } = makeSources()
    // Two calls return the same page: the second must emit nothing.
    const pollLatest = vi.fn(async (_sessionId: string) => pageOf([0, 1, 2]))
    const client = new MuxClient('/m/api/events.mux', baseOptions(pollLatest, factory))
    const frames: Array<{ type: string; event?: { seq: number } }> = []
    client.onFrame(frame => { frames.push(frame as never) })
    client.start()
    client.observe('s1')

    await vi.advanceTimersByTimeAsync(1200) // first poll -> 3 events
    expect(frames).toHaveLength(3)

    await vi.advanceTimersByTimeAsync(400) // second poll -> same page, nothing new
    expect(frames).toHaveLength(3)
    client.stop()
  })

  it('stops polling when observe is cleared and keeps it stopped', async () => {
    const { factory } = makeSources()
    const pollLatest = vi.fn(async (_sessionId: string) => pageOf([0]))
    const client = new MuxClient('/m/api/events.mux', baseOptions(pollLatest, factory))
    client.start()
    client.observe('s1')

    await vi.advanceTimersByTimeAsync(1200)
    expect(pollLatest).toHaveBeenCalled()

    client.observe(undefined)
    const callsAfterClear = pollLatest.mock.calls.length
    await vi.advanceTimersByTimeAsync(2000)
    expect(pollLatest.mock.calls.length).toBe(callsAfterClear)
    client.stop()
  })

  it('stops polling on stop(), closing any live source', async () => {
    const { factory, sources } = makeSources()
    const pollLatest = vi.fn(async (_sessionId: string) => pageOf([0]))
    const client = new MuxClient('/m/api/events.mux', baseOptions(pollLatest, factory))
    client.start()
    client.observe('s1')

    await vi.advanceTimersByTimeAsync(1200)
    expect(pollLatest).toHaveBeenCalled()

    client.stop()
    const callsAfterStop = pollLatest.mock.calls.length
    await vi.advanceTimersByTimeAsync(2000)
    expect(pollLatest.mock.calls.length).toBe(callsAfterStop)
    expect(sources[0]?.closed).toBe(true)
  })

  it('returns to SSE when a frame arrives, dropping the fallback poller', async () => {
    const { factory, sources } = makeSources()
    const pollLatest = vi.fn(async (_sessionId: string) => pageOf([0]))
    const client = new MuxClient('/m/api/events.mux', baseOptions(pollLatest, factory))
    const frames: unknown[] = []
    client.onFrame(frame => { frames.push(frame) })
    client.start()
    client.observe('s1')

    // Stall into polling.
    await vi.advanceTimersByTimeAsync(1200)
    expect(pollLatest).toHaveBeenCalledTimes(1)

    // A live mux frame proves SSE delivers again -> fallback stops.
    sources[0]?.onmessage?.({ data: envelopeWith({ type: 'session/subscribed', sessionId: 's1', lastSeq: 4 }) })

    await vi.advanceTimersByTimeAsync(2000)
    expect(pollLatest.mock.calls.length).toBe(1) // polling stopped after the live frame
    const live = frames.filter(frame => (frame as { type?: string })?.type === 'session/subscribed')
    expect(live).toHaveLength(1)
    expect(live[0]).toMatchObject({ type: 'session/subscribed', sessionId: 's1' })
    client.stop()
  })

  it('drives the whole lifecycle on a single scheduler tick (one interval)', async () => {
    const { factory } = makeSources()
    const setIntervalSpy = vi.spyOn(globalThis, 'setInterval')
    try {
      const pages = [pageOf([0]), pageOf([0, 1])]
      const pollLatest = vi.fn(async (_sessionId: string) => pages.shift() ?? pageOf([]))
      const client = new MuxClient('/m/api/events.mux', {
        sourceFactory: factory,
        pollLatest,
        stallThresholdMs: 1500,
        pollIntervalMs: 2000,
      })
      client.start()
      client.observe('s1')

      // Exactly one interval is ever created: the single tick scheduler.
      expect(setIntervalSpy).toHaveBeenCalledTimes(1)

      // The tick fires below the stall threshold without polling.
      await vi.advanceTimersByTimeAsync(1000)
      expect(pollLatest).not.toHaveBeenCalled()

      // The same interval arms the fallback once silence passes the threshold
      // (tick at 2000 crosses 1500) and runs the first poll immediately.
      await vi.advanceTimersByTimeAsync(1100) // 2100ms total
      expect(pollLatest).toHaveBeenCalledTimes(1)
      expect(setIntervalSpy).toHaveBeenCalledTimes(1) // still one timer

      // Subsequent polls ride the same tick at the poll cadence (2000 ms).
      await vi.advanceTimersByTimeAsync(2000)
      expect(pollLatest).toHaveBeenCalledTimes(2)
      client.stop()
    } finally {
      setIntervalSpy.mockRestore()
    }
  })

  it('paces polls on the tick only after the stall phase ends', async () => {
    const { factory } = makeSources()
    const pages = [pageOf([0]), pageOf([0, 1]), pageOf([0, 1, 2]), pageOf([0, 1, 2, 3])]
    const pollLatest = vi.fn(async (_sessionId: string) => pages.shift() ?? pageOf([]))
    const client = new MuxClient('/m/api/events.mux', {
      sourceFactory: factory,
      pollLatest,
      stallThresholdMs: 800,
      pollIntervalMs: 400,
    })
    client.start()
    client.observe('s1')

    // At 1200 ms the stall threshold is crossed on this single 400 ms tick.
    await vi.advanceTimersByTimeAsync(1200)
    expect(pollLatest).toHaveBeenCalledTimes(1)

    // Each subsequent 400 ms tick is a poll, matching the poll cadence.
    await vi.advanceTimersByTimeAsync(400)
    await vi.advanceTimersByTimeAsync(400)
    await vi.advanceTimersByTimeAsync(400)
    expect(pollLatest).toHaveBeenCalledTimes(4)
    client.stop()
  })

  it('observe() already in the stall window starts the single-tick poller immediately', async () => {
    const { factory } = makeSources()
    const pollLatest = vi.fn(async (_sessionId: string) => pageOf([0]))
    const client = new MuxClient('/m/api/events.mux', baseOptions(pollLatest, factory))
    client.start()
    // Advance well past the stall threshold while nothing is observed.
    await vi.advanceTimersByTimeAsync(2000)
    expect(pollLatest).not.toHaveBeenCalled()

    // Observing a session now is already in the stall window: poll right away.
    client.observe('s1')
    expect(pollLatest).toHaveBeenCalledTimes(1)
    client.stop()
  })
})
