/**
 * Route-layer tests for /git/*: the loopback fence must reject non-loopback
 * clients (JSON operations and the SSE stream alike) with the same 403 body
 * dsh-ssh uses, while loopback clients keep working exactly as before.
 * Exercises the handlers through a fake ctx.webServer registry.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createRouteRegistry, driveRoute } from '../../../shared/tests/host-route-fixture.ts'
import { EventEmitter } from 'node:events'
import type { IncomingMessage } from 'node:http'
import { GitService, subprocessRunner, type WorkspaceGate } from '../src/host/git-service.ts'
import { isLoopbackRequest, registerGitRoutes } from '../src/host/routes.ts'
import type { RepoStatus } from '../src/core/types.ts'

describe('local request origin', () => {
  it.each([
    [true, '127.0.0.1', '127.0.0.1:3000', undefined, undefined],
    [true, '::1', '[::1]:3000', 'same-origin', 'http://[::1]:3000'],
    [true, '::ffff:127.0.0.1', 'localhost:3000', 'same-site', 'http://localhost:3000'],
    [false, undefined, 'localhost:3000', undefined, undefined],
    [false, '192.0.2.1', 'localhost:3000', undefined, undefined],
    [false, '127.0.0.1', undefined, undefined, undefined],
    [false, '127.0.0.1', 'invalid host', undefined, undefined],
    [false, '127.0.0.1', 'example.test', undefined, undefined],
    [false, '127.0.0.1', 'localhost:3000', 'cross-site', 'http://localhost:3000'],
    [false, '127.0.0.1', 'localhost:3000', undefined, 'http://localhost:4000'],
    [false, '127.0.0.1', 'localhost:3000', undefined, 'invalid origin'],
  ] as const)('accept=%s for socket=%s host=%s site=%s origin=%s', (expected, remoteAddress, host, site, origin) => {
    const request = { socket: { remoteAddress }, headers: { host, origin, 'sec-fetch-site': site } }
    expect(isLoopbackRequest(request as IncomingMessage)).toBe(expected)
  })
})

interface RequestOptions {
  method?: string
  remoteAddress?: string
  host?: string
  body?: string
  on?: (event: string, handler: () => void) => void
}

/** One fake IncomingMessage: loopback socket + Host by default. */
function fakeRequest(url: string, options: RequestOptions = {}): Record<string, unknown> {
  const body = options.body
  const req: Record<PropertyKey, unknown> = {
    method: options.method ?? 'POST',
    url,
    headers: {
      host: options.host ?? '127.0.0.1:3000',
      'content-type': 'application/json',
    },
    socket: { remoteAddress: options.remoteAddress ?? '127.0.0.1' },
    on: options.on ?? vi.fn(),
  }
  if (body !== undefined) {
    req[Symbol.asyncIterator] = async function* iterate() {
      yield Buffer.from(body)
    }
  }
  return req
}

describe('/git loopback fence', () => {
  it('serves loopback clients exactly as before', async () => {
    const status = vi.fn(async () => makeStatus())
    const { ctx, registrations } = createRouteRegistry(vi.fn())
    registerGitRoutes(ctx as never, { status } as never)
    const prefix = registrations.find((row) => row.kind === 'prefix')
    expect(prefix).toBeDefined()

    const result = await driveRoute(prefix!.handler, fakeRequest('/git/status', {
      body: JSON.stringify({ path: '/w' }),
    }))

    expect(result.status).toBe(200)
    expect(JSON.parse(result.body)).toEqual({ ok: true, value: makeStatus() })
    expect(status).toHaveBeenCalledWith('/w')
  })

  it('rejects a structurally invalid status view at the route boundary', async () => {
    // The service is typed RepoStatus | null, but a malformed value (missing
    // the untracked/conflict/operation fields) must never leak to the client:
    // the boundary guard replaces it with a stable internal error.
    const status = vi.fn(async () => ({ root: '/w', branch: 'main', head: 'abc1234', dirtyFiles: 0 }))
    const { ctx, registrations } = createRouteRegistry(vi.fn())
    registerGitRoutes(ctx as never, { status } as never)
    const prefix = registrations.find((row) => row.kind === 'prefix')

    const result = await driveRoute(prefix!.handler, fakeRequest('/git/status', {
      body: JSON.stringify({ path: '/w' }),
    }))

    expect(result.status).toBe(200)
    expect(JSON.parse(result.body)).toEqual({
      ok: false,
      error: { code: 'internal', message: 'malformed git response' },
    })
    expect(status).toHaveBeenCalledWith('/w')
  })

  it('rejects non-loopback JSON operations with 403 before touching the service', async () => {
    const status = vi.fn(async () => null)
    const { ctx, registrations } = createRouteRegistry(vi.fn())
    registerGitRoutes(ctx as never, { status } as never)
    const prefix = registrations.find((row) => row.kind === 'prefix')!

    const result = await driveRoute(prefix.handler, fakeRequest('/git/status', {
      remoteAddress: '192.168.1.20',
      host: '192.168.1.10:3000',
      body: JSON.stringify({ path: '/w' }),
    }))

    expect(result.status).toBe(403)
    expect(result.headers['content-type']).toBe('application/json; charset=utf-8')
    expect(JSON.parse(result.body)).toEqual({ error: 'forbidden: loopback-only' })
    expect(status).not.toHaveBeenCalled()
  })

  it('rejects non-loopback requests before method/content-type checks', async () => {
    const { ctx, registrations } = createRouteRegistry(vi.fn())
    registerGitRoutes(ctx as never, {} as never)
    const prefix = registrations.find((row) => row.kind === 'prefix')!

    const result = await driveRoute(prefix.handler, fakeRequest('/git/status', {
      method: 'GET',
      remoteAddress: '192.168.1.20',
      host: '192.168.1.10:3000',
    }))

    expect(result.status).toBe(403)
    expect(JSON.parse(result.body)).toEqual({ error: 'forbidden: loopback-only' })
  })

  it('rejects non-loopback SSE before opening the stream', async () => {
    const status = vi.fn(async () => null)
    const { ctx, registrations } = createRouteRegistry(vi.fn())
    registerGitRoutes(ctx as never, { status } as never)
    const sse = registrations.find((row) => row.kind === 'exact')!

    const result = await driveRoute(sse.handler, fakeRequest('/git/events?path=%2Fw', {
      method: 'GET',
      remoteAddress: '192.168.1.20',
      host: '192.168.1.10:3000',
    }))

    expect(result.status).toBe(403)
    expect(JSON.parse(result.body)).toEqual({ error: 'forbidden: loopback-only' })
    expect(result.writes.join('')).not.toContain('retry:')
    expect(status).not.toHaveBeenCalled()
  })

  it('still opens the SSE stream for loopback clients', async () => {
    const closeHandlers: Array<() => void> = []
    const { ctx, registrations } = createRouteRegistry(vi.fn())
    registerGitRoutes(ctx as never, { status: async () => null } as never)
    const sse = registrations.find((row) => row.kind === 'exact')!

    const result = await driveRoute(sse.handler, fakeRequest('/git/events?path=%2Fw', {
      method: 'GET',
      on: (event, handler) => {
        if (event === 'close') closeHandlers.push(handler)
      },
    }))

    expect(result.status).toBe(200)
    expect(result.headers['content-type']).toBe('text/event-stream; charset=utf-8')
    expect(result.writes.join('')).toContain('retry: 2000')
    for (const close of closeHandlers) close()
  })
})

/** Minimal SSE poll harness exposing the exact SSE handler and the fake service. */
function makePollEnv(): {
  sse: (req: unknown, res: unknown) => Promise<void>
  status: ReturnType<typeof vi.fn>
  warn: ReturnType<typeof vi.fn>
} {
  const warn = vi.fn()
  const { ctx, registrations } = createRouteRegistry(warn)
  const status = vi.fn()
  registerGitRoutes(ctx as never, { status } as never)
  const sse = registrations.find((row) => row.kind === 'exact')
  if (sse === undefined) throw new Error('SSE route not registered')
  return { sse: sse.handler, status, warn }
}

/** Open one SSE connection; collect the bytes the host writes and a close trigger. */
function connect(sse: (req: unknown, res: unknown) => Promise<void>): { writes: string[]; close: () => void } {
  const writes: string[] = []
  const closeHandlers: Array<() => void> = []
  const res = {
    writeHead: () => {},
    write: (chunk: unknown) => { writes.push(String(chunk)) },
    end: () => {},
  }
  const req = {
    url: '/git/events?path=%2Fw',
    headers: { host: '127.0.0.1:3000' },
    socket: { remoteAddress: '127.0.0.1' },
    on: (event: string, handler: () => void) => {
      if (event === 'close') closeHandlers.push(handler)
    },
  }
  sse(req as never, res as never)
  return {
    writes,
    close: () => { for (const handler of closeHandlers) handler() },
  }
}

/** A legal repository snapshot the fake service can return. */
function makeStatus(overrides: Partial<RepoStatus> = {}): RepoStatus {
  return {
    root: '/w', branch: 'main', head: 'abc1234', dirtyFiles: 0, untrackedFiles: 0,
    conflicts: 0, operationInProgress: false,
    ...overrides,
  }
}

/** Count the `event: change` SSE pushes in the collected writes. */
function changeEvents(writes: string[]): number {
  return writes.filter((write) => write.startsWith('event: change')).length
}

/** Run the real status path with one delayed child that can settle after cancellation. */
function statusRoutes(blockAt = 0, gate: WorkspaceGate = async path => ({ ok: true, canonical: path })) {
  const warn = vi.fn()
  const { ctx, registrations } = createRouteRegistry(warn)
  type StatusProbe = { argv: readonly string[]; signal?: AbortSignal }
  const calls: StatusProbe[] = []
  const blocked = Promise.withResolvers<{ exitCode: number }>()
  const subprocess = {
    spawn(spec: StatusProbe) {
      const index = calls.push(spec) - 1
      const text = spec.argv.includes('--show-toplevel') ? '/w\n' : ''
      return {
        done: index === blockAt ? blocked.promise : Promise.resolve({ exitCode: 0 }),
        collected: { stdout: { readFrom: () => ({ text }) } },
      }
    },
  }
  const service = new GitService(subprocessRunner({ subprocess } as never, 'win32'), gate)
  const dispose = registerGitRoutes(ctx as never, service)
  const sse = registrations.find(row => row.path === '/git/events')!.handler
  const post = registrations.find(row => row.path === '/git')!.handler
  return { sse, post, dispose, calls, blocked, warn }
}

describe('status request lifetime', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers() })

  it('cancels only the departing subscriber, even for two polls of the same workspace', async () => {
    const env = statusRoutes()
    const first = connect(env.sse)
    const second = connect(env.sse)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(changeEvents(second.writes)).toBe(1)
    first.close()
    env.blocked.resolve({ exitCode: 0 })
    await vi.advanceTimersByTimeAsync(0)
    expect(env.calls).toHaveLength(6)
    expect(env.calls[0].signal?.aborted).toBe(true)
    expect(env.calls.slice(1).every(call => call.signal?.aborted === false)).toBe(true)
    expect(changeEvents(first.writes)).toBe(0)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(env.calls).toHaveLength(11)
    expect(env.warn).not.toHaveBeenCalled()
    second.close()
    expect(vi.getTimerCount()).toBe(0)
  })

  it.each([true, false])('keeps real IPC failures visible and only probes fallback markers while active (disposed=%s)', async disposed => {
    const env = statusRoutes(4)
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const failure = Object.assign(new Error('write EPIPE'), { code: 'EPIPE', syscall: 'write' })
    const conn = connect(env.sse)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(env.calls[4].argv.filter(arg => arg === '--git-path')).toHaveLength(7)
    if (disposed) env.dispose()
    env.blocked.reject(failure)
    await vi.advanceTimersByTimeAsync(0)
    expect(log).toHaveBeenCalledWith('[dsh-git-graph] git run failed:', failure)
    expect(env.calls.slice(5)).toHaveLength(disposed ? 0 : 7)
    expect(changeEvents(conn.writes)).toBe(disposed ? 0 : 1)
    if (!disposed) env.dispose()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('cancels a timed-out read, then polls with a fresh signal', async () => {
    const env = statusRoutes()
    const conn = connect(env.sse)
    await vi.advanceTimersByTimeAsync(45_000)
    expect(env.warn).toHaveBeenCalledWith(expect.stringContaining('git status timed out'))
    env.blocked.resolve({ exitCode: 0 })
    await vi.advanceTimersByTimeAsync(0)
    expect(env.calls).toHaveLength(1)
    expect(env.calls[0].signal?.aborted).toBe(true)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(changeEvents(conn.writes)).toBe(1)
    expect(env.calls).toHaveLength(6)
    expect(env.warn).toHaveBeenCalledTimes(1)
    conn.close()
  })

  it.each(['response close', 'route disposal'])('stops a pending POST /git/status on %s', async reason => {
    const env = statusRoutes()
    const res = Object.assign(new EventEmitter(), { writeHead: vi.fn(), end: vi.fn() })
    const task = env.post(fakeRequest('/git/status', { body: JSON.stringify({ path: '/w' }) }), res)
    await vi.advanceTimersByTimeAsync(0)
    expect(env.calls).toHaveLength(1)
    if (reason === 'response close') res.emit('close')
    else env.dispose()
    env.blocked.resolve({ exitCode: 0 })
    await task
    expect(env.calls).toHaveLength(1)
    expect(env.calls[0].signal?.aborted).toBe(true)
    expect(res.writeHead).not.toHaveBeenCalled()
    expect(res.end).not.toHaveBeenCalled()
    expect(res.listenerCount('close')).toBe(0)
  })

  it('does not launch git after the last subscriber leaves during workspace validation', async () => {
    const gate = Promise.withResolvers<void>()
    const env = statusRoutes(-1, async path => {
      await gate.promise
      return { ok: true, canonical: path }
    })
    const conn = connect(env.sse)
    await vi.advanceTimersByTimeAsync(30_000)
    conn.close()
    await vi.advanceTimersByTimeAsync(0)
    const remainingTimers = vi.getTimerCount()
    gate.resolve()
    await vi.advanceTimersByTimeAsync(0)
    expect(env.calls).toHaveLength(0)
    expect(remainingTimers).toBe(0)
    expect(env.warn).not.toHaveBeenCalled()
  })
})

describe('SSE poll loop', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  it('polls status once after one tick and pushes a change', async () => {
    const env = makePollEnv()
    env.status.mockResolvedValue(makeStatus())
    const conn = connect(env.sse)

    await vi.advanceTimersByTimeAsync(30_000)

    expect(env.status).toHaveBeenCalledTimes(1)
    expect(env.status).toHaveBeenCalledWith('/w')
    expect(changeEvents(conn.writes)).toBe(1)
    conn.close()
  })

  it('does not re-push if the status is unchanged on the next tick', async () => {
    const env = makePollEnv()
    env.status.mockResolvedValue(makeStatus())
    const conn = connect(env.sse)

    await vi.advanceTimersByTimeAsync(30_000)
    await vi.advanceTimersByTimeAsync(30_000)

    expect(env.status).toHaveBeenCalledTimes(2)
    expect(changeEvents(conn.writes)).toBe(1)
    conn.close()
  })

  it('releases the guard when a slow status settles before the deadline, then resumes', async () => {
    // The route deadline is shorter than the poll interval, so a slow status
    // cannot straddle the next tick: once it settles (or the 15s deadline
    // fires), the finally clears the guard and the next tick polls again.
    // Here the status settles inside the deadline with no timeout warn.
    const env = makePollEnv()
    let releaseSlow!: (status: RepoStatus | null) => void
    env.status
      .mockImplementationOnce(() => new Promise<RepoStatus | null>((resolve) => { releaseSlow = resolve }))
      .mockResolvedValue(makeStatus())
    const conn = connect(env.sse)

    // tick1 at 30s starts the slow status; no second call is stacked on it.
    await vi.advanceTimersByTimeAsync(30_000)
    expect(env.status).toHaveBeenCalledTimes(1)
    expect(releaseSlow).toBeTypeOf('function')

    // The slow status settles before the 15s deadline; the guard releases.
    releaseSlow(makeStatus())
    await vi.advanceTimersByTimeAsync(15_000)
    expect(env.warn).not.toHaveBeenCalled()

    // Next tick at 60s polls again.
    await vi.advanceTimersByTimeAsync(30_000)
    expect(env.status).toHaveBeenCalledTimes(2)
    conn.close()
  })

  it('times out a hung status at 15s, warns, and recovers on the next tick', async () => {
    const env = makePollEnv()
    env.status
      .mockImplementationOnce(() => new Promise<RepoStatus | null>(() => {}))
      .mockResolvedValue(makeStatus())
    const conn = connect(env.sse)

    // tick1 at 30s starts a status that never resolves; without the route
    // deadline the overlap guard would wedge polling forever.
    await vi.advanceTimersByTimeAsync(30_000)
    expect(env.status).toHaveBeenCalledTimes(1)

    // The 15s deadline fires the race rejection; the catch warns and the
    // finally resets the guard.
    await vi.advanceTimersByTimeAsync(15_000)
    expect(env.warn).toHaveBeenCalledTimes(1)
    expect(env.warn).toHaveBeenCalledWith(expect.stringContaining('git status timed out'))

    // tick2 at 60s is no longer blocked by a stuck guard: poll runs again.
    await vi.advanceTimersByTimeAsync(30_000)
    expect(env.status).toHaveBeenCalledTimes(2)
    conn.close()
  })

  it('stops polling when the last subscriber closes', async () => {
    const env = makePollEnv()
    env.status.mockResolvedValue(makeStatus())
    const conn = connect(env.sse)

    await vi.advanceTimersByTimeAsync(30_000)
    expect(env.status).toHaveBeenCalledTimes(1)
    conn.close()

    // With zero subscribers the PollGuard is stopped; no further ticks fire.
    await vi.advanceTimersByTimeAsync(90_000)
    expect(env.status).toHaveBeenCalledTimes(1)
  })

  it('resumes polling when a subscriber reconnects after the loop stopped', async () => {
    const env = makePollEnv()
    env.status.mockResolvedValue(makeStatus())
    const first = connect(env.sse)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(env.status).toHaveBeenCalledTimes(1)
    first.close()
    await vi.advanceTimersByTimeAsync(90_000)
    expect(env.status).toHaveBeenCalledTimes(1)

    // A fresh connection creates and starts a new guard: polling resumes.
    const second = connect(env.sse)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(env.status).toHaveBeenCalledTimes(2)
    second.close()
  })
})
