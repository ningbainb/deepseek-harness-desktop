import { COST_EVENT_NAMES, isFailure, legacyCostEvent, validCostEvent } from './cost-mode-events.mjs'
import { PRODUCT_BATCH_MAX_BYTES as MAX_BATCH_BYTES, PRODUCT_BATCH_MAX_EVENTS as MAX_BATCH_EVENTS } from './product-telemetry-policy.mjs'
import { createProductEvent } from './telemetry-events.mjs'

const DEFAULT_FLUSH_INTERVAL_MS = 30_000
const DEFAULT_TIMEOUT_MS = 2_000
const MAX_QUEUED_EVENTS = 200
const BATCH_SUFFIX = ']}'

function batchPrefix(schema) {
  return `{"schema":${schema},"events":[`
}

function envelopeBytes(schema) {
  return batchPrefix(schema).length + BATCH_SUFFIX.length
}

export class ProductTelemetryClient {
  #queue = []
  #activeDrains = 0
  #deferredFlight

  constructor({
    endpoint,
    context,
    actorProvider,
    consent = () => true,
    fetchImpl = globalThis.fetch,
    schedule = globalThis.setTimeout,
    cancelSchedule = globalThis.clearTimeout,
    flushIntervalMs = DEFAULT_FLUSH_INTERVAL_MS,
    timeoutMs = DEFAULT_TIMEOUT_MS,
  }) {
    this.endpoint = typeof endpoint === 'string' && endpoint.length > 0 ? endpoint : undefined
    this.context = context
    this.actorProvider = actorProvider
    this.consent = consent
    this.fetchImpl = fetchImpl
    this.schedule = schedule
    this.cancelSchedule = cancelSchedule
    this.flushIntervalMs = flushIntervalMs
    this.timeoutMs = timeoutMs
    this.timer = undefined
    this.inFlight = undefined
    this.stopping = false
    this.droppedEvents = 0
  }

  get enabled() {
    try {
      return this.endpoint !== undefined && Boolean(this.consent())
    } catch {
      return false
    }
  }

  refreshConsent() {
    if (!this.enabled) this.#discardPending()
  }

  #discardPending() {
    this.#clearTimer()
    this.#queue.length = 0
    this.activeRequest?.abort()
  }

  get queued() {
    return this.#queue.length
  }

  record(name, dimensions) {
    if (!this.enabled || this.stopping) return false
    try {
      const actors = this.actorProvider?.()
      const event = COST_EVENT_NAMES.includes(name)
        ? { name, ...this.context, ...actors, params: { ...dimensions.params }, timestamp: dimensions.timestamp ?? new Date().toISOString(), eventId: dimensions.eventId ?? crypto.randomUUID() }
        : legacyCostEvent(createProductEvent(this.context, actors, name, dimensions))
      const cost = COST_EVENT_NAMES.includes(event.name)
      if (cost && !validCostEvent(event)) return false
      const schema = event.update ? 6 : cost ? 5 : 4
      const json = JSON.stringify(event)
      const bytes = Buffer.byteLength(json)
      if (bytes + envelopeBytes(schema) > MAX_BATCH_BYTES) return false
      const entry = { json, bytes, schema, failure: isFailure(event) }
      if (this.#queue.length >= MAX_QUEUED_EVENTS) {
        const replace = entry.failure ? this.#queue.findIndex(item => !item.failure) : -1
        this.droppedEvents++
        if (replace < 0) return false
        this.#queue.splice(replace, 1)
      }
      // Failure-first draining prevents a success burst starving diagnostics.
      if (entry.failure) this.#queue.unshift(entry)
      else this.#queue.push(entry)
      this.#resumeSending()
      return true
    } catch { return false }
  }

  #resumeSending(defer = false) {
    if (this.stopping || this.#activeDrains || this.inFlight) return
    if (!defer && this.#queue.length >= MAX_BATCH_EVENTS) {
      void this.flush().catch(() => {})
    } else {
      this.#armTimer()
    }
  }

  #armTimer() {
    if (this.timer !== undefined || this.#queue.length === 0 || this.stopping) return
    try {
      this.timer = this.schedule(() => {
        this.timer = undefined
        return this.flush().catch(() => false)
      }, this.flushIntervalMs)
    } catch { /* A failed timer cannot escape a business recorder. */ }
  }

  #clearTimer() {
    if (this.timer === undefined) return
    try { this.cancelSchedule(this.timer) } catch {}
    this.timer = undefined
  }

  #takeBatch() {
    const events = []
    let schema = 4
    let eventBytes = 0
    for (const entry of this.#queue) {
      if (events.length === MAX_BATCH_EVENTS) break
      const nextSchema = Math.max(schema, entry.schema)
      const nextBytes = eventBytes + entry.bytes + (events.length ? 1 : 0)
      if (nextBytes + envelopeBytes(nextSchema) > MAX_BATCH_BYTES) break
      schema = nextSchema
      eventBytes = nextBytes
      events.push(entry.json)
    }
    this.#queue.splice(0, events.length)
    return batchPrefix(schema) + events.join(',') + BATCH_SUFFIX
  }

  async #send(body, timeoutMs) {
    const controller = new AbortController()
    this.activeRequest = controller
    const { promise: aborted, resolve: settleAbort } = Promise.withResolvers()
    const onAbort = () => settleAbort(false)
    controller.signal.addEventListener('abort', onAbort, { once: true })
    let timeout
    try {
      timeout = this.schedule(() => controller.abort(), timeoutMs)
      const transport = Promise.resolve()
        .then(() => this.enabled && !controller.signal.aborted && this.fetchImpl(this.endpoint, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body,
          signal: controller.signal,
        }))
        .then(response => response?.ok === true && !controller.signal.aborted && this.enabled)
        .catch(() => false)
      return await Promise.race([transport, aborted])
    } catch {
      controller.abort()
      return false
    } finally {
      controller.signal.removeEventListener('abort', onAbort)
      if (this.activeRequest === controller) this.activeRequest = undefined
      if (timeout !== undefined) { try { this.cancelSchedule(timeout) } catch {} }
    }
  }

  flush({ timeoutMs = this.timeoutMs } = {}) {
    if (!this.enabled) { this.refreshConsent(); return Promise.resolve(false) }
    if (this.inFlight) return this.inFlight
    if (this.#queue.length === 0) return Promise.resolve(false)
    this.#clearTimer()
    const operation = this.#send(this.#takeBatch(), timeoutMs).catch(() => false)
      .finally(() => {
        if (this.inFlight === operation) this.inFlight = undefined
        const defer = this.#deferredFlight === operation
        if (defer) this.#deferredFlight = undefined
        this.#resumeSending(defer)
      })
    this.inFlight = operation
    return operation
  }

  async idle() {
    return await (this.inFlight ?? Promise.resolve(true))
  }

  async shutdown({ deadlineMs = 300 } = {}) {
    this.stopping = true
    try { return await this.drain({ deadlineMs }) }
    finally {
      this.#discardPending()
      await this.inFlight
    }
  }

  // Updating can still fail after preparation; keep accepting diagnostics until
  // the actual application shutdown disposes this client.
  async drain({ deadlineMs = 300 } = {}) {
    this.#activeDrains++
    this.#clearTimer()
    const boundedDeadline = Number.isFinite(deadlineMs) && deadlineMs > 0 ? deadlineMs : 300
    const expires = Date.now() + boundedDeadline
    let ended = false
    const withinDeadline = () => !ended && Date.now() < expires
    const operation = (async () => {
      let delivered = true
      while (withinDeadline() && (this.inFlight || this.#queue.length)) {
        const result = await (this.inFlight ?? this.flush({ timeoutMs: Math.min(this.timeoutMs, Math.max(1, expires - Date.now())) }))
        delivered = result && delivered
      }
      return delivered && withinDeadline() && !this.inFlight && this.#queue.length === 0
    })()
    let deadline
    try {
      return await Promise.race([
        operation,
        new Promise((resolve) => {
          deadline = this.schedule(() => {
            ended = true
            resolve(false)
          }, boundedDeadline)
        }),
      ])
    } catch {
      return false
    } finally {
      ended = true
      this.#activeDrains--
      if (deadline !== undefined) { try { this.cancelSchedule(deadline) } catch {} }
      if (!this.#activeDrains && !this.stopping) {
        // A borrowed send keeps its own timeout. Any batches it leaves behind
        // resume on the regular timer after the update deadline has passed.
        if (this.inFlight) this.#deferredFlight = this.inFlight
        else this.#armTimer()
      }
    }
  }
}

export const PRODUCT_TELEMETRY_MAX_BATCH_EVENTS = MAX_BATCH_EVENTS
export const PRODUCT_TELEMETRY_MAX_BATCH_BYTES = MAX_BATCH_BYTES
export const PRODUCT_TELEMETRY_MAX_QUEUED_EVENTS = MAX_QUEUED_EVENTS
