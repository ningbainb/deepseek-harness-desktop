/**
 * /git/* route layer: JSON envelope (ok/error with stable codes) for the
 * query/mutation operations and an SSE stream for external branch changes.
 * The service itself owns workspace gating and the git guards; this layer
 * owns HTTP shape and the SSE subscriber bookkeeping.
 * @module dsh-git-graph/host/routes
 */

import type { IncomingMessage, ServerResponse } from 'node:http'
import { isLoopbackRequest } from './loopback-request.ts'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-host-webserver'
import {
  GIT_STATUS_POLL_MS, isBranchesView, isGitError, isGraphView, isRepoStatus,
  type GitError,
} from '../core/types.ts'
import { PollGuard } from './poll-guard.ts'
import type { GitService } from './git-service.ts'

/** Envelope every /git JSON response carries. */
export type GitEnvelope<T> =
  | { ok: true; value: T }
  | { ok: false; error: GitError }

const OK = (value: unknown): GitEnvelope<unknown> => ({ ok: true, value })
const FAIL = (error: GitError): GitEnvelope<never> => ({ ok: false, error })

/** Git operation error for structurally invalid requests (never a workspace fault). */
const BAD_REQUEST: GitError = { code: 'internal', message: 'malformed request' }

/** One SSE subscriber: a workspace path and its last pushed state key. */
interface Subscriber {
  path: string
  last: string
  res: ServerResponse
  pending?: AbortController
}

/** SSE keep-alive comment interval (proxies drop idle connections). */
const HEARTBEAT_INTERVAL_MS = 15_000

/**
 * Route-layer deadline for one subscribed status poll. The subprocess graceMs
 * is a teardown grace, not an execution timeout, so a hung git child would
 * otherwise leave the overlap guard stuck forever (polling stays true and no
 * later tick fires). This deadline is owned by the poll loop: on expiry the
 * subscriber is treated as failed for this tick, Promise.all still settles,
 * the finally resets the guard, and the next tick retries.
 */
const STATUS_TIMEOUT_MS = 15_000

/**
 * PollGuard lifetime bound. The SSE loop must live exactly as long as the
 * subscriber set (start on first join, stop on empty), so there is no natural
 * server-side expiry: the deadline is set to a sentinel that never fires and
 * the loop is terminated by {@link PollGuard.stop} when the last subscriber
 * closes. The per-subscriber 15s {@link STATUS_TIMEOUT_MS} deadline is a run
 * bound, unrelated to this loop-lifetime value.
 */
const POLL_LIFETIME_MS = Number.MAX_SAFE_INTEGER

/** Git operation error for a structurally invalid service view (never a workspace fault). */
const MALFORMED_VIEW: GitError = { code: 'internal', message: 'malformed git response' }

/** Request body size cap; larger bodies are destroyed rather than drained. */
const BODY_CAP_BYTES = 1 << 20

export { isLoopbackRequest }

/** Write the shared non-loopback rejection (same body as dsh-ssh). */
function forbidden(res: ServerResponse): void {
  res.writeHead(403, { 'content-type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify({ error: 'forbidden: loopback-only' }))
}

/** Read a JSON request body into an unknown value; null when unparseable. */
async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = []
  let total = 0
  for await (const chunk of req) {
    const part = chunk as Buffer
    total += part.length
    if (total > BODY_CAP_BYTES) {
      // Stop reading (no drain) and tear the connection down; the oversized
      // body is never parsed.
      req.destroy()
      chunks.length = 0
      return null
    }
    chunks.push(part)
  }
  const text = Buffer.concat(chunks).toString('utf8')
  if (text === '') return null
  try {
    return JSON.parse(text) as unknown
  } catch {
    return null
  }
}

/** Extract the required string field from a JSON object payload. */
function pathOf(payload: unknown): string | null {
  if (typeof payload !== 'object' || payload === null) return null
  const path = (payload as Record<string, unknown>).path
  return typeof path === 'string' && path !== '' ? path : null
}

/** Write one JSON envelope response. */
function json(res: ServerResponse, envelope: GitEnvelope<unknown>, status = 200): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(envelope))
}

/**
 * Send a service view under the ok envelope, rejecting structurally invalid
 * values (a malformed RepoStatus / BranchesView / GraphView would otherwise
 * leak to the browser as a typed-but-wrong payload).
 * @param res - the server response.
 * @param value - the view the service produced.
 * @param guard - the runtime narrowing for the view.
 */
function okView(res: ServerResponse, value: unknown, guard: (view: unknown) => boolean): void {
  if (value !== null && !guard(value)) {
    json(res, FAIL(MALFORMED_VIEW))
    return
  }
  json(res, OK(value))
}

type RouteService = Pick<GitService, 'status' | 'branches' | 'graph' | 'switchBranch' | 'createBranch'>
  & Partial<Pick<GitService, 'statusWithSignal'>>

/**
 * Register the /git routes (prefix for the JSON operations, exact for the
 * SSE stream — longest-prefix-wins keeps them disjoint).
 * @param ctx - context carrying the webServer service.
 * @param service - the workspace-gated git service.
 * @returns the route disposers.
 */
export function registerGitRoutes(ctx: Context, service: RouteService): () => void {
  const subscribers = new Set<Subscriber>()
  const reads = new Set<AbortController>()
  let disposed = false
  // The poll loop's lifetime is bound to the subscriber set: created/started
  // when the first subscriber joins, stopped when the last one closes.
  let guard: PollGuard | undefined
  let heartbeatTimer: NodeJS.Timeout | undefined

  // Release the route promptly even if an older service or a busy workspace
  // gate cannot observe cancellation. The subprocess also receives the signal.
  const readStatus = async (path: string, controller: AbortController) => {
    const { signal } = controller
    const cancelled = Promise.withResolvers<never>()
    const cancel = (): void => { cancelled.reject(signal.reason) }
    reads.add(controller)
    signal.addEventListener('abort', cancel, { once: true })
    try {
      const read = service.statusWithSignal?.(path, signal) ?? service.status(path)
      return await Promise.race([read, cancelled.promise])
    } finally {
      signal.removeEventListener('abort', cancel)
      reads.delete(controller)
    }
  }

  const unsubscribe = (subscriber: Subscriber): void => {
    if (!subscribers.delete(subscriber)) return
    subscriber.pending?.abort()
    if (subscribers.size > 0) return
    guard?.stop()
    guard = undefined
    if (heartbeatTimer !== undefined) clearInterval(heartbeatTimer)
    heartbeatTimer = undefined
  }

  const push = (subscriber: Subscriber, payload: unknown): void => {
    if (!subscribers.has(subscriber) || subscriber.res.writableEnded || subscriber.res.destroyed) return
    try {
      subscriber.res.write(`event: change\ndata: ${JSON.stringify(payload)}\n\n`)
    } catch {
      unsubscribe(subscriber)
    }
  }

  // One PollGuard owns the whole poll lifecycle: at most one status round
  // runs at a time (a tick arriving mid-run is dropped), consecutive failures
  // back off up to the base interval (cadence stays exactly 30s), and the
  // loop stops when the last subscriber closes. The per-subscriber 15s
  // STATUS_TIMEOUT_MS race below bounds one round so a hung git child cannot
  // wedge the loop forever.
  const runPoll = async (): Promise<void> => {
    await Promise.all([...subscribers].map(async (subscriber) => {
      if (subscriber.res.destroyed || subscriber.res.writableEnded) {
        unsubscribe(subscriber)
        return
      }
      const controller = new AbortController()
      subscriber.pending = controller
      const timer = setTimeout(() => controller.abort(new Error('git status timed out')), STATUS_TIMEOUT_MS)
      try {
        const status = await readStatus(subscriber.path, controller)
        const key = status === null ? 'no-repo' : `${status.root}|${status.branch}|${status.head}`
        if (key === subscriber.last) return
        subscriber.last = key
        push(subscriber, { path: subscriber.path, status })
      } catch (error: unknown) {
        if (!subscribers.has(subscriber) && controller.signal.aborted && error === controller.signal.reason) return
        ctx.logger.warn(`dsh-git-graph: status poll failed for ${subscriber.path}: ${String(error)}`)
      } finally {
        clearTimeout(timer)
        subscriber.pending = undefined
      }
    }))
  }

  const handler = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    // Loopback fence first: never let a LAN client reach any /git operation,
    // regardless of method or content-type.
    if (!isLoopbackRequest(req)) {
      forbidden(res)
      return
    }
    if (req.method !== 'POST') {
      res.writeHead(405)
      res.end()
      return
    }
    // CSRF hardening: the /git mutations (switch/create-branch) act on the
    // real repository with no origin/referer check, so require a JSON
    // content-type — cross-site forms cannot set application/json without a
    // CORS preflight, which the same-origin client always sends.
    const contentType = req.headers['content-type'] ?? ''
    if (!contentType.toLowerCase().startsWith('application/json')) {
      res.writeHead(415)
      res.end()
      return
    }
    const pathname = new URL(req.url ?? '/', 'http://x').pathname
    const payload = await readJsonBody(req)
    const path = pathOf(payload)
    if (path === null) {
      json(res, FAIL(BAD_REQUEST))
      return
    }
    switch (pathname) {
      case '/git/status': {
        if (disposed || res.destroyed || res.writableEnded) return
        const controller = new AbortController()
        const close = (): void => controller.abort()
        // IncomingMessage can close as soon as the JSON body is consumed.
        // The response owns this read until it finishes or the peer leaves.
        res.once?.('close', close)
        try {
          const status = await readStatus(path, controller)
          if (!controller.signal.aborted && !res.destroyed && !res.writableEnded) okView(res, status, isRepoStatus)
        } catch (error) {
          if (!controller.signal.aborted || error !== controller.signal.reason) throw error
        } finally {
          res.off?.('close', close)
        }
        return
      }
      case '/git/branches':
        okView(res, await service.branches(path), isBranchesView)
        return
      case '/git/graph': {
        const rawLimit = typeof payload === 'object' && payload !== null
          ? (payload as Record<string, unknown>).limit
          : undefined
        const limit = typeof rawLimit === 'number' && rawLimit > 0 && rawLimit <= 1000 ? rawLimit : undefined
        okView(res, await service.graph(path, limit), isGraphView)
        return
      }
      case '/git/switch': {
        const branch = typeof payload === 'object' && payload !== null
          ? (payload as Record<string, unknown>).branch
          : undefined
        if (typeof branch !== 'string' || branch === '') {
          json(res, FAIL(BAD_REQUEST))
          return
        }
        const result = await service.switchBranch(path, branch)
        json(res, result.ok ? OK({ branch: result.branch }) : FAIL(isGitError(result.error) ? result.error : MALFORMED_VIEW))
        return
      }
      case '/git/create-branch': {
        const name = typeof payload === 'object' && payload !== null
          ? (payload as Record<string, unknown>).name
          : undefined
        if (typeof name !== 'string' || name === '') {
          json(res, FAIL(BAD_REQUEST))
          return
        }
        const result = await service.createBranch(path, name)
        json(res, result.ok ? OK({ branch: result.branch }) : FAIL(isGitError(result.error) ? result.error : MALFORMED_VIEW))
        return
      }
      default:
        res.writeHead(404)
        res.end()
    }
  }

  const sse = (req: IncomingMessage, res: ServerResponse): void => {
    if (disposed || res.destroyed || res.writableEnded) return
    // Reject non-loopback clients before the stream opens: subscribing must
    // never work for a LAN-exposed deployment.
    if (!isLoopbackRequest(req)) {
      forbidden(res)
      return
    }
    const url = new URL(req.url ?? '/', 'http://x')
    const path = url.searchParams.get('path')
    if (path === null || path === '') {
      res.writeHead(400)
      res.end()
      return
    }
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache',
      connection: 'keep-alive',
    })
    res.write('retry: 2000\n\n')
    const subscriber: Subscriber = { path, last: '', res }
    subscribers.add(subscriber)
    if (guard === undefined) {
      guard = new PollGuard({
        intervalMs: GIT_STATUS_POLL_MS,
        deadlineMs: POLL_LIFETIME_MS,
        maxBackoffMs: GIT_STATUS_POLL_MS,
        onRun: runPoll,
      })
    }
    guard.start()
    if (heartbeatTimer === undefined) {
      heartbeatTimer = setInterval(() => {
        for (const current of [...subscribers]) {
          if (current.res.writableEnded || current.res.destroyed) {
            unsubscribe(current)
            continue
          }
          try {
            current.res.write(': ping\n\n')
          } catch {
            unsubscribe(current)
          }
        }
      }, HEARTBEAT_INTERVAL_MS)
    }
    const close = (): void => unsubscribe(subscriber)
    req.on('close', close)
    res.once?.('close', close)
  }

  const disposers = [
    ctx.webServer.register({ kind: 'prefix', path: '/git', handler }),
    ctx.webServer.register({ kind: 'exact', path: '/git/events', handler: sse }),
  ]
  return () => {
    disposed = true
    for (const dispose of disposers) dispose()
    for (const controller of reads) controller.abort()
    for (const subscriber of subscribers) {
      unsubscribe(subscriber)
      subscriber.res.end()
    }
  }
}
