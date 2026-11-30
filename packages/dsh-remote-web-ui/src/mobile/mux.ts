/**
 * Mobile-surface live-event client: the plugin's `/m/api/events.mux` SSE
 * channel (Server-Sent Events — the host bridges the mux stream onto it, so
 * no WebSocket handshake or framing is needed on this side). The host
 * pushes mux frames (subscribed baselines, session events, approvals,
 * questions, queue snapshots, tasks, projections) as soon as the stream
 * opens — no subscription handshake is needed. Frames arrive as
 * server-request envelopes whose payload is the mux frame; unknown frame
 * types are dropped so a newer host never breaks this client.
 *
 * EventSource reconnects automatically — but only over a tunnel that
 * actually forwards frames. Public quick tunnels (Cloudflare quick tunnel /
 * Tailscale Serve) do not transparently pass Server-Sent Events: ordinary
 * HTTP works, yet the SSE connection stays open or reconnects with zero
 * bytes, so no live frame ever arrives. That is a transport-layer limit of
 * the tunnel, not something the host can fix. This client therefore
 * degrades gracefully: once the SSE channel has silently stalled (no frame
 * for {@link MuxClientOptions.stallThresholdMs}, or the EventSource reports
 * an error), it starts polling the open session's history over plain HTTP
 * (the `/m/api/session.history` RPC — unaffected by the SSE limitation),
 * and re-emits freshly appended events as `session/event` frames through
 * the same subscriber contract, so listeners (and the message fold) behave
 * exactly as if the frames had arrived over SSE. When the SSE channel
 * delivers again, fallback polling stops and the live stream takes over.
 */

import { isMobileMuxFrame, type MobileMuxFrame } from '../mobile-contract.ts'
import { history as fetchHistory, type HistoryPage } from './api.ts'

/** Injectable seams for tests. */
export interface MuxClientOptions {
  /** EventSource factory (defaults to the browser EventSource). */
  sourceFactory?: (url: string) => EventSourceLike
  /**
   * Fetch one history page (tail) for a session — the polling fallback's
   * data source. Defaults to the mobile `session.history` RPC, which rides
   * the ordinary HTTP channel (unaffected by SSE-impairing tunnels).
   */
  pollLatest?: (sessionId: string, signal: AbortSignal) => Promise<HistoryPage>
  /** Poll cadence while SSE is stalled (default 3000 ms). */
  pollIntervalMs?: number
  /** How long SSE must go without a frame before fallback kicks in (default 12000 ms). */
  stallThresholdMs?: number
  /** Clock seam for tests (defaults to Date.now). */
  now?: () => number
}

/** The EventSource subset this client uses (browser EventSource fits). */
export interface EventSourceLike {
  onmessage: ((event: { data: string }) => void) | null
  onerror: ((event: unknown) => void) | null
  close(): void
}

/** Browser default source factory. */
function browserSource(url: string): EventSourceLike {
  // The DOM EventSource is structurally compatible; the `this`-typed handler
  // signatures differ, so the narrow face takes it through an adapter cast.
  return new EventSource(url) as unknown as EventSourceLike
}

/** The `session/event` arm of the mux frame union. */
type SessionEventFrame = Extract<MobileMuxFrame, { type: 'session/event' }>

const DEFAULT_POLL_INTERVAL_MS = 3000
const DEFAULT_STALL_THRESHOLD_MS = 12000
const POLL_TIMEOUT_MS = 15_000
/**
 * Stall-check granularity: the single scheduler tick runs at least this
 * often so fallback arms within a second of the stall threshold passing,
 * while the poll cadence itself stays {@link MuxClientOptions.pollIntervalMs}.
 */
const STALL_CHECK_MS = 1000
/** Poll window: enough recent events to cover a few seconds of agent output. */
const DEFAULT_POLL_PAGE_SIZE = 50

/**
 * Keep one SSE subscription open, fanning validated frames out to
 * subscribers. EventSource owns reconnection (with its own backoff); this
 * class only manages the subscription lifecycle, plus a polling fallback
 * that keeps the open session live when the SSE channel cannot deliver.
 */
export class MuxClient {
  private readonly sourceFactory: (url: string) => EventSourceLike
  private readonly pollLatest: NonNullable<MuxClientOptions['pollLatest']>
  private readonly pollIntervalMs: number
  private readonly stallThresholdMs: number
  private readonly now: () => number
  private readonly listeners = new Set<(frame: MobileMuxFrame) => void>()
  private source: EventSourceLike | undefined
  private started = false
  private readonly url: string

  /** The session to keep live via fallback polling (undefined = none). */
  private observeSessionId: string | undefined
  /** Last epoch ms the SSE channel produced a frame (or the stream opened). */
  private lastDataAt = 0
  /**
   * Whether the SSE channel has ever delivered a frame in this stream (a
   * delivered frame proves the tunnel forwards SSE; silence alone then means
   * the agent idle, not a dead channel — only an onerror re-arms fallback).
   */
  private sseAlive = false
  /** Per-session highest event seq already emitted, for poll dedup. */
  private readonly pollWatermark = new Map<string, number>()
  /** Single scheduler tick: both the stall check and the poll cadence ride this one interval. */
  private tickTimer: ReturnType<typeof setInterval> | undefined
  private polling = false
  private activePoll: { controller: AbortController; deadline: number } | undefined
  /** Epoch ms of the next due poll while polling (kept on the same tick timer). */
  private nextPollAt = 0

  /**
   * @param url - the mobile events endpoint (browser-relative).
   * @param options - seams.
   */
  constructor(url = '/m/api/events.mux', options: MuxClientOptions = {}) {
    this.url = url
    this.sourceFactory = options.sourceFactory ?? browserSource
    this.pollLatest = options.pollLatest ?? ((sessionId, signal) => fetchHistory(sessionId, undefined, DEFAULT_POLL_PAGE_SIZE, signal))
    this.pollIntervalMs = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS
    this.stallThresholdMs = options.stallThresholdMs ?? DEFAULT_STALL_THRESHOLD_MS
    this.now = options.now ?? (() => Date.now())
  }

  /** Open the stream (idempotent; EventSource reconnects until {@link stop}). */
  start(): void {
    if (this.started) return
    this.started = true
    this.lastDataAt = this.now()
    if (this.source === undefined && this.observeSessionId !== undefined) this.connect()
    this.startTick()
  }

  /** Close for good. */
  stop(): void {
    this.started = false
    this.stopTick()
    this.stopPolling()
    this.closeSource()
    this.observeSessionId = undefined
    this.nextPollAt = 0
  }

  /** Subscribe to validated frames; returns an unsubscribe function. */
  onFrame(listener: (frame: MobileMuxFrame) => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  /**
   * Point the fallback at one open session (or `undefined` to stop it).
   * While the SSE channel is stalled this client polls that session's
   * history and re-emits new events as `session/event` frames.
   */
  observe(sessionId: string | undefined): void {
    if (this.observeSessionId === sessionId) return
    this.stopPolling()
    this.observeSessionId = sessionId
    this.closeSource()
    if (sessionId === undefined || !this.started) return
    this.connect()
    // If SSE is already stalled for this session, start patching right away.
    if (!this.polling && !this.sseAlive && (this.now() - this.lastDataAt) > this.stallThresholdMs) {
      this.startPolling()
    }
  }

  private connect(): void {
    // A fresh stream starts unknown; only a delivered frame proves it works.
    this.sseAlive = false
    const separator = this.url.includes('?') ? '&' : '?'
    let source: EventSourceLike
    try {
      source = this.sourceFactory(`${this.url}${separator}sessionId=${encodeURIComponent(this.observeSessionId ?? '')}`)
    } catch {
      this.startPolling()
      return
    }
    this.source = source
    source.onmessage = (event) => {
      if (this.source === source) this.handleMessage(event.data)
    }
    source.onerror = () => {
      if (this.source !== source) return
      this.sseAlive = false
      if (this.observeSessionId !== undefined) this.startPolling()
    }
  }

  /**
   * The single scheduler tick is the only interval this client owns. One
   * timer (at the finer of the stall-check and poll cadences) both arms the
   * polling fallback once the stall threshold passes and drives each poll at
   * {@link MuxClientOptions.pollIntervalMs} — one timer instead of two.
   */
  private startTick(): void {
    if (this.tickTimer !== undefined) return
    const cadence = Math.min(this.pollIntervalMs, STALL_CHECK_MS)
    this.tickTimer = setInterval(() => { this.tick() }, cadence)
  }

  private stopTick(): void {
    if (this.tickTimer !== undefined) {
      clearInterval(this.tickTimer)
      this.tickTimer = undefined
    }
  }

  private tick(): void {
    if (!this.started) return
    if (this.observeSessionId === undefined) return
    if (this.polling) {
      // The stall phase has ended; the same tick now paces the polls.
      if (this.now() >= this.nextPollAt) {
        this.nextPollAt = this.now() + this.pollIntervalMs
        void this.pollTick()
      }
      return
    }
    // A live SSE channel only goes silent while the agent idles; never poll
    // against it. Fallback arms again only via onerror or a stream that has
    // never delivered.
    if (this.sseAlive) return
    if ((this.now() - this.lastDataAt) > this.stallThresholdMs) this.startPolling()
  }

  private startPolling(): void {
    if (this.polling || !this.started) return
    this.polling = true
    this.nextPollAt = this.now() + this.pollIntervalMs
    void this.pollTick()
  }

  private stopPolling(): void {
    this.polling = false
    this.activePoll?.controller.abort()
    this.activePoll = undefined
  }

  /**
   * Fetch the latest history page for the observed session and re-emit any
   * event above the per-session watermark as a `session/event` frame.
   * Idempotent by seq: listeners (and the fold) never see a duplicate.
   */
  private async pollTick(): Promise<void> {
    const sessionId = this.observeSessionId
    if (sessionId === undefined) return
    if (this.activePoll) {
      if (this.now() < this.activePoll.deadline) return
      this.activePoll.controller.abort()
    }
    const request = new AbortController()
    this.activePoll = { controller: request, deadline: this.now() + POLL_TIMEOUT_MS }
    const { signal } = request
    try {
      const page = await this.pollLatest(sessionId, signal)
      let maxSeq = this.pollWatermark.get(sessionId) ?? -1
      for (const entry of page.events) {
        if (signal.aborted) return
        const event = entry.event
        const seq = typeof event?.seq === 'number' ? event.seq : -1
        if (seq <= maxSeq) continue
        maxSeq = seq
        this.pollWatermark.set(sessionId, maxSeq)
        this.emit({ type: 'session/event', sessionId: sessionId as SessionEventFrame['sessionId'], event } as SessionEventFrame)
      }
    } catch {
      // Transient (network, pairing, history paging); the next tick retries.
    } finally {
      if (this.activePoll?.controller === request) this.activePoll = undefined
    }
  }

  private handleMessage(data: string): void {
    if (typeof data !== 'string' || data === '') return
    let parsed: unknown
    try {
      parsed = JSON.parse(data)
    } catch {
      return
    }
    // The SSE channel carries server-request envelopes whose payload is the
    // mux frame (same wire shape as the desktop mux channel).
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return
    const envelope = parsed as Record<string, unknown>
    if (envelope.type !== 'server-request' || typeof envelope.rpcId !== 'string') return
    if (!isMobileMuxFrame(envelope.payload)) return
    // A delivered frame proves the SSE channel is live (the tunnel forwards
    // it) and delivers again — drop any fallback polling so the live stream
    // takes over without double delivery.
    this.sseAlive = true
    this.lastDataAt = this.now()
    if (this.polling) this.stopPolling()
    this.emit(envelope.payload)
  }

  private emit(frame: MobileMuxFrame): void {
    for (const listener of this.listeners) {
      try {
        listener(frame)
      } catch {
        // A throwing subscriber must not break the emit loop.
      }
    }
  }

  private closeSource(): void {
    const source = this.source
    this.source = undefined
    if (source !== undefined) {
      source.onmessage = null
      source.onerror = null
      try {
        source.close()
      } catch {
        // Already closed.
      }
    }
  }
}
