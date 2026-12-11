import type { Context } from '@deepseek-ai/cordis'
import type { LlmFailure, LlmResolvedModelInfo } from '@deepseek-ai/dsh-llm'

type Route = { provider: string; model: string }
type Entry = {
  provider: string
  metadata?: LlmResolvedModelInfo
  pending?: Promise<LlmResolvedModelInfo | undefined>
  cancel?: () => void
  expires: number
  failures: number
  coolUntil: number
}
const MAX_ROUTES = 128
const TTL_MS = 5 * 60_000
const LOOKUP_MS = 2_500
const MAX_WAIT_MS = 5_000

/** One bounded cache per Desktop host. No probing with user content or speculative model calls. */
export function createModelCapabilities(ctx: Context) {
  const routes = new Map<string, Entry>()
  const waits = new Set<() => void>()
  const key = (route: Route) => JSON.stringify([route.provider, route.model])
  let delayedRequests = 0
  let restoredLookups = 0
  let disposed = false

  function invalidate(provider?: string) {
    for (const [id, entry] of routes) {
      if (provider !== undefined && entry.provider !== provider) continue
      routes.delete(id)
      entry.cancel?.()
    }
  }

  function resolve(provider: string, model: string): Promise<LlmResolvedModelInfo | undefined> {
    if (!provider || !model || disposed) return Promise.resolve(undefined)
    const id = key({ provider, model })
    const entry: Entry = routes.get(id) ?? { provider, expires: 0, failures: 0, coolUntil: 0 }
    routes.delete(id)
    routes.set(id, entry)
    if (routes.size > MAX_ROUTES) {
      const oldest = routes.keys().next().value!
      const victim = routes.get(oldest)
      routes.delete(oldest)
      victim?.cancel?.()
    }
    if (entry.pending) return entry.pending
    if (entry.expires > Date.now()) return Promise.resolve(entry.metadata)
    const llm = ctx.get('llm', false)
    if (typeof llm?.resolveModelInfo !== 'function') return Promise.resolve(undefined)

    // Some third-party resolvers never settle on abort. Release all readers independently.
    const controller = new AbortController()
    const deadline = new Promise<undefined>(done => {
      entry.cancel = () => { controller.abort(); done(undefined) }
    })
    const timer = setTimeout(entry.cancel!, LOOKUP_MS)
    timer.unref?.()
    const lookup = Promise.resolve().then(() => controller.signal.aborted
      ? undefined : llm.resolveModelInfo(provider, model, controller.signal)).catch(() => undefined)
    entry.pending = Promise.race([lookup, deadline]).then(metadata => {
      clearTimeout(timer)
      entry.pending = undefined
      entry.cancel = undefined
      if (routes.get(id) !== entry) return
      if (metadata?.provider === provider && metadata.id === model) {
        if (entry.failures) restoredLookups++
        entry.failures = 0
        entry.metadata = metadata
        entry.expires = Date.now() + TTL_MS
        return metadata
      }
      entry.metadata = undefined
      entry.expires = Date.now() + Math.min(60_000, 1_000 * 2 ** Math.min(entry.failures++, 6))
      return undefined
    })
    return entry.pending
  }

  function read(route: Route) {
    const entry = routes.get(key(route))
    return entry && entry.expires > Date.now() ? entry.metadata : undefined
  }

  function observeFailure(route: Route, failure: LlmFailure) {
    const entry = routes.get(key(route))
    if (!entry) return
    if (['UNSUPPORTED_CONTENT', 'UNKNOWN_MODEL', 'MODEL_UNSUPPORTED', 'UNSUPPORTED_REASONING_EFFORT'].includes(failure.code)) {
      routes.delete(key(route))
      entry.cancel?.()
      return
    }
    // Respect the provider's own short Retry-After interval across concurrent agents.
    // The SDK continues to own retry decisions, attempts, and billing.
    const wait = failure.providerRetryAfterMs
    if ((failure.status === 429 || failure.code === 'RATE_LIMIT' || failure.status === 503) &&
      wait !== undefined && Number.isFinite(wait) && wait > 0 && wait <= MAX_WAIT_MS) {
      entry.coolUntil = Math.max(entry.coolUntil, Date.now() + Math.ceil(wait))
    }
  }

  function waitForRoute(route: Route, signal?: AbortSignal) {
    if (!signal || signal.aborted) return
    const remaining = (routes.get(key(route))?.coolUntil ?? 0) - Date.now()
    if (remaining <= 0 || remaining > MAX_WAIT_MS) return
    delayedRequests++
    return new Promise<void>(done => {
      const finish = () => {
        clearTimeout(timer)
        waits.delete(finish)
        signal.removeEventListener('abort', finish)
        done()
      }
      const timer = setTimeout(finish, remaining)
      waits.add(finish)
      signal.addEventListener('abort', finish, { once: true })
    })
  }

  const unregister = [ctx.on('llm/adapters-updated', () => invalidate()), ctx.on('llm/models-updated', invalidate)]
  return {
    read, resolve, observeFailure, waitForRoute,
    stats() {
      let known = 0, vision = 0, failed = 0
      const now = Date.now()
      for (const entry of routes.values()) {
        if (entry.failures) failed++
        if (entry.metadata && entry.expires > now) {
          known++
          if (entry.metadata.inputModalities?.includes('image')) vision++
        }
      }
      return { known, vision, failed, restoredLookups, delayedRequests }
    },
    dispose() {
      disposed = true
      for (const finish of waits) finish()
      unregister.forEach(stop => stop())
      invalidate()
    },
  }
}
