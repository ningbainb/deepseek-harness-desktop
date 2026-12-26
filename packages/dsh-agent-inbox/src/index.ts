import { workspaceDirectory } from './host/workspace-directory.ts'
import { createActivity } from './host/activity.ts'
import { createApprovalClaims } from './host/approval-claims.ts'
import type { BoardActivitySource } from './workbench/types.ts'
import { createHash, randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-user-approval'
import type { ApprovalOutcome } from '@deepseek-ai/dsh-user-approval/types'
import type { SessionSeq } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-workspace'
import type { WebRoute } from '@deepseek-ai/dsh-host-webserver'
import { asSessionId, asWorkspaceId } from '@ningbainb/dsh-user-scope'
import type { ApprovalItem, WorkspaceChanges } from './core/types.ts'
import { changes, preview } from './host/git.ts'

declare module '@deepseek-ai/cordis' {
  interface Context { desktopAgentInbox?: true }
  interface Events { 'workbench/task-changed'(sessionId: string): void }
}

export const inject = ['approval', 'sessions', 'workspaceRegistry', 'userScope', 'webServer']
const route = '/api/dsh-agent-inbox'

export function argumentCount(raw: string): number | undefined {
  if (raw.length > 64 * 1024) return
  try {
    const args: unknown = JSON.parse(raw)
    if (args !== null && typeof args === 'object') return Object.keys(args).length
  } catch { /* Malformed arguments have no summary. */ }
}

export function apply(ctx: Context) {
  const desktopRoutes = ctx.get('desktopAgentInbox') === true
  if (!desktopRoutes && ctx.get('desktopWorkbench') !== true) return
  const getEnvironment = () => (ctx.get('desktopPrivacyShield') as { childEnvironment(): NodeJS.ProcessEnv } | undefined)?.childEnvironment()
  const claims = createApprovalClaims()
  const pending = new Map<string, { item: ApprovalItem; request: object; finish: (outcome: ApprovalOutcome) => void; args?: string; reviews: Map<string, { token: string; expires: number }> }>()
  const pendingListeners = new Set<(id: string | undefined) => void>()
  const pendingChanged = (id: string) => {
    activity.changed(id)
    for (const listener of pendingListeners) listener(id)
  }
  const access = () => {
    const scope = ctx.userScope.currentScope()
    return (id: string) => {
      const sessionId = asSessionId(id)
      return !!scope && !!sessionId && ctx.userScope.canAccess(scope, { kind: 'session', sessionId }).allowed
    }
  }
  const lookup = (id: string) => {
    const entry = pending.get(id)
    return entry && access()(entry.item.sessionId) ? entry : undefined
  }
  const settle = (id: string, decision: 'rejected' | 'allowed-once', requireDetails: boolean) => {
    const entry = lookup(id)
    if (!entry || (requireDetails && entry.args === undefined)) return false
    if (!claims.service.claim(entry.request, decision)) return false
    return claims.service.confirm(entry.request, decision)
  }
  const activity = createActivity({
    board: () => ctx.get('workbenchBoard') as BoardActivitySource | undefined,
    pending: () => Array.from(pending.values(), entry => entry.item),
    access,
    detail(id) {
      const entry = lookup(id)
      const device = ctx.userScope.currentScope()?.deviceId
      if (entry?.args === undefined || !device) return
      const reviewId = randomUUID()
      entry.reviews.set(device, { token: reviewId, expires: Date.now() + 300000 })
      return { sessionId: entry.item.sessionId, toolName: entry.item.toolName, arguments: entry.args, reviewId }
    },
    decide(id, decision, reviewId) {
      const device = ctx.userScope.currentScope()?.deviceId
      const review = device && lookup(id)?.reviews.get(device)
      return !!review && review.expires > Date.now() && review.token === reviewId && settle(id, decision, true)
    },
  })
  ctx.provide('agentWorkbench', { ...activity.service, approvals: claims.service })
  ctx.on('session/event', claims.journal)
  ctx.on('session/event', activity.observe)
  ctx.on('session/created', activity.restore)
  ctx.on('workbench/task-changed', activity.changed)
  // Optional SDK waterfall. This observer delegates to the registered answerer.
  type Question = { agent?: { session: { id: string } }; signal?: AbortSignal }
  const questions = ctx as { on(event: 'user-questions/request', fn: (q: Question, next: () => Promise<unknown>) => Promise<unknown>, options: { prepend: boolean }): unknown }
  questions.on('user-questions/request', async (request, next) => {
    if (!request.agent) return next()
    const finish = activity.question(request.agent.session.id, request.signal)
    try { return await next() } finally { finish() }
  }, { prepend: true })
  for (const session of ctx.sessions.list()) activity.restore(session)
  ctx.on('approval/request', async (request, next) => {
    const session = request.agent.session
    if (!ctx.sessions.list().includes(session) || pending.size >= 500 || !claims.service.canReview(request)) return next()
    // The public waterfall carries the agent and call ID but no audit ID.
    // Give each answerer invocation its own identity, including concurrent asks for one call.
    const id = randomUUID()
    const item: ApprovalItem = { id, sessionId: session.id, toolName: request.toolName, waitingSince: Date.now() }
    let args: string | undefined
    if (request.callId !== undefined) {
      const start = Math.max(0, session.seq - 500)
      for (let seq = session.seq - 1; seq >= start; seq--) {
        const candidate = session.eventAt(seq as SessionSeq)
        if (candidate?.type === 'tool/call' && candidate.data.callId === request.callId) {
          item.argumentCount = argumentCount(candidate.data.arguments)
          if (candidate.data.name === request.toolName && item.argumentCount !== undefined) args = candidate.data.arguments
          break
        }
      }
    }
    let answer!: (decision: ApprovalOutcome) => void
    const decision = new Promise<ApprovalOutcome>(resolve => { answer = resolve })
    const finish = claims.completion(request)
    pending.set(id, { item, request, finish, args, reviews: new Map() })
    const stop = claims.service.observe(request, outcome => {
      if (pending.delete(id)) pendingChanged(item.sessionId)
      answer(outcome)
    })
    if (!pending.has(id)) { stop(); return decision }
    pendingChanged(item.sessionId)
    const cancel = () => finish('cancelled')
    request.signal?.addEventListener('abort', cancel, { once: true })
    if (request.signal?.aborted) cancel()
    try {
      return await Promise.race([decision, next().then(result => { finish(result); return result })])
    }
    finally {
      stop()
      request.signal?.removeEventListener('abort', cancel)
      if (pending.delete(id)) pendingChanged(item.sessionId)
    }
  }, { prepend: true })

  ctx.effect(() => () => {
    for (const { finish } of pending.values()) finish('unavailable')
    pending.clear()
    activity.dispose()
    for (const listener of pendingListeners) listener(undefined)
    pendingListeners.clear()
  })

  if (!desktopRoutes) return
  let gitBusy = false
  const handler: WebRoute['handler'] = async (request, response, peer) => {
    const send = (status: number, body: unknown) => {
      response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
      response.end(JSON.stringify(body))
    }
    const scope = ctx.userScope.desktopScope()
    const current = ctx.userScope.currentScope()
    const address = request.socket?.remoteAddress
    if (!scope || current?.source !== 'desktop' || current.principalId !== scope.principalId
      || (address !== undefined && !['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(address))
      || peer?.principal.kind !== 'owner' || request.headers['x-dsh-agent-inbox'] !== '1'
      || request.headers['sec-fetch-site'] === 'cross-site') {
      send(403, { error: 'forbidden' })
      return
    }
    const allowedSession = (id: string) => {
      const sessionId = asSessionId(id)
      return sessionId !== undefined && ctx.userScope.canAccess(scope, { kind: 'session', sessionId }).allowed
    }
    try {
      const url = new URL(request.url ?? '/', 'http://localhost')
      if (url.pathname === route + '/activity' && request.method === 'GET') {
        const cursor = url.searchParams.get('cursor')
        const controller = new AbortController()
        const close = () => controller.abort()
        response.once('close', close)
        try {
          const result = cursor ? await activity.service.wait(cursor, controller.signal) : await activity.service.snapshot()
          if (!controller.signal.aborted) send(200, result)
        } finally { response.off('close', close) }
      } else if (url.pathname === route + '/pending-changes' && request.method === 'GET') {
        const visible = () => {
          const items = Array.from(pending.values(), entry => entry.item).filter(item => allowedSession(item.sessionId))
          const cursor = createHash('sha256').update(JSON.stringify(items.map(item => item.id))).digest('base64url')
          return { items, cursor }
        }
        const initial = visible()
        if (initial.cursor !== url.searchParams.get('cursor')) { send(200, initial); return }
        if (pendingListeners.size >= 32) { send(429, { error: 'too-many-subscribers' }); return }
        let finish!: () => void
        const updated = new Promise<void>(resolve => { finish = resolve })
        const onPending = (id: string | undefined) => { if (id === undefined || allowedSession(id)) finish() }
        pendingListeners.add(onPending)
        response.once('close', finish)
        const timer = setTimeout(finish, 25000).unref()
        try {
          await updated
          if (!response.destroyed) {
            const next = visible()
            send(200, next.cursor === initial.cursor ? null : next)
          }
        } finally { response.off('close', finish); clearTimeout(timer); pendingListeners.delete(onPending) }
      } else if (url.pathname === route + '/pending' && request.method === 'GET') {
        send(200, Array.from(pending.values(), ({ item }) => item).filter(item => allowedSession(item.sessionId)))
      } else if (url.pathname === route + '/decision' && request.method === 'POST') {
        const id = request.headers['x-dsh-approval-id']
        const decision = request.headers['x-dsh-approval-decision']
        if (typeof id !== 'string' || (decision !== 'allowed-once' && decision !== 'rejected')) {
          send(400, { error: 'invalid-decision' })
          return
        }
        if (!await settle(id, decision, false)) {
          send(409, { error: 'approval-unavailable' })
          return
        }
        send(200, { accepted: true })
      } else if (request.method === 'GET' && [route + '/changes', route + '/diff'].includes(url.pathname)) {
        if (gitBusy) { send(429, { error: 'git-busy' }); return }
        gitBusy = true
        try {
          const workspaces = ctx.workspaceRegistry.list().filter(workspace => {
            const workspaceId = asWorkspaceId(workspace.id)
            return workspaceId !== undefined && ctx.userScope.canAccess(scope, { kind: 'workspace', workspaceId }).allowed
          })
          if (url.pathname.endsWith('/diff')) {
            const workspace = workspaces.find(item => item.id === url.searchParams.get('workspaceId'))
            const root = workspaceDirectory(ctx.workspaceRegistry, workspace)
            const result = root && await preview(root, url.searchParams.get('path') ?? '', getEnvironment())
            send(result ? 200 : 404, result ?? { error: 'diff-unavailable' })
            return
          }
          const offset = Number(url.searchParams.get('offset') ?? 0)
          if (!Number.isSafeInteger(offset) || offset < 0) { send(400, { error: 'invalid-offset' }); return }
          const result: WorkspaceChanges[] = []
          for (const workspace of workspaces.slice(offset, offset + 20)) {
            const root = workspaceDirectory(ctx.workspaceRegistry, workspace)
            const state = root ? await changes(root, getEnvironment()).catch(() => undefined) : undefined
            result.push({ id: workspace.id, title: workspace.title, ...(state ?? { files: [], unavailable: true }) })
          }
          send(200, { workspaces: result, nextOffset: offset + 20 < workspaces.length ? offset + 20 : undefined })
        } finally { gitBusy = false }
      } else send(404, { error: 'not-found' })
    } catch { send(500, { error: 'request-failed' }) }
  }
  ctx.effect(() => ctx.webServer.register({ path: route, kind: 'prefix', handler }))
}
