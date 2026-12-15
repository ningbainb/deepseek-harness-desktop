import type { Context } from '../sdk-adapter.ts'
import { mainSessionId, sessionWorkspace } from './session-signals.ts'
import type { ComposerHistory, IslandReturn, ReturnPath } from './return-path.ts'

type Id = Parameters<Context['sessions']['binding']>[0]
type Target = { id: Id; title: string }
export type Review = Target & { key: string; kind: string }
export interface Options {
  from: Id
  workspaceId: string
  back?: Target
  requests: Review[]
}

/** Use only the SDK's published pending identities and titles, never logs or prompt text. */
function reviewContext(ctx: Context) {
  const sessions = ctx.get('sessions', false)
  const catalog = sessions?.list.getSnapshot()
  const registry = ctx.get('workspaces', false)?.list.getSnapshot()
  const pending = ctx.get('uiSession', false)?.pendingInteractions.getSnapshot()
  if (!sessions || !pending || !registry || registry.state !== 'idle' || catalog?.phase !== 'ready') return
  const from = mainSessionId(catalog)
  if (!from) return
  const workspace = sessionWorkspace(from, registry)
  if (!workspace) return

  const eligible = (id: Id) => {
    const row = catalog.byId[id]
    if (!row || row.id !== id || row.origin === 'subagent' || registry.archivedSessionIds.includes(id)) return
    if (id !== from && (!catalog.ids.includes(id) || sessionWorkspace(id, registry) !== workspace)) return
    // binding() only borrows an existing view. Never retain or load history for a badge.
    const snapshot = sessions.binding(id)?.session.getSnapshot()
    if (snapshot?.removed || snapshot?.subagent) return
    const title = row.title?.trim()
    return { id, title: title && title !== id ? title.slice(0, 120) : '' }
  }
  if (eligible(from)) return { from, workspace, pending, eligible }
}

type WaitWindow = {
  __dshDafeiyuWaitScope?: (session: string, kind: string) => { title: string } | null
  DafeiyuDesktopLifecycle?: { refreshWaitScope?(): void }
}

/** The companion may ask about one live request. Never hand it the list of sessions or the prompt. */
export function installWaitTitle(ctx: Context, target: WaitWindow = window as WaitWindow) {
  let disposed = false
  const resolve = (session: string, kind: string) => {
    if (disposed || !session || (kind !== 'question' && kind !== 'approval')) return null
    const scope = reviewContext(ctx)
    if (!scope || (scope.from !== session && scope.pending.has(scope.from))) return null
    const request = scope.pending.get(session as Id)
    if (!request?.key || request.sessionId !== session || request.kind !== kind) return null
    const title = scope.eligible(request.sessionId)?.title
    return title ? { title } : null
  }
  const refresh = () => {
    try { target.DafeiyuDesktopLifecycle?.refreshWaitScope?.() } catch { /* A detached widget must not block navigation. */ }
  }
  const pending = ctx.get('uiSession', false)?.pendingInteractions
  if (!pending) return () => {}
  target.__dshDafeiyuWaitScope = resolve
  let stopWatching: (() => void) | undefined
  const change = () => {
    if (pending.getSnapshot().size) {
      if (!stopWatching) {
        const offProjects = ctx.get('workspaces', false)?.list.subscribe(refresh)
        const offSessions = ctx.get('sessions', false)?.list.subscribe(refresh)
        stopWatching = () => { offProjects?.(); offSessions?.() }
      }
    } else {
      stopWatching?.()
      stopWatching = undefined
    }
    refresh()
  }
  const stop = pending.subscribe(change)
  change()
  return () => {
    disposed = true
    stop()
    stopWatching?.()
    if (target.__dshDafeiyuWaitScope === resolve) {
      delete target.__dshDafeiyuWaitScope
      refresh()
    }
  }
}

export function attentionOptions(ctx: Context, sessionId: string, link?: IslandReturn): Options | undefined {
  const scope = reviewContext(ctx)
  if (!scope || sessionId !== scope.from) return
  const { from, workspace, eligible, pending } = scope
  const { workspaceId } = workspace
  const saved = link?.sessionId === from ? link.chat : undefined
  const back = saved?.workspaceId === workspaceId && saved.id !== from
    ? eligible(saved.id as Id) : undefined
  const requests: Review[] = []
  // A live question always has priority in its own composer. Never replace it
  // with a one-click jump or automatically advance after an answer.
  if (!pending.has(from)) {
    for (const [id, request] of pending) {
      if (id !== request.sessionId || !request.key || !request.kind || !workspace.sessionIds.includes(id)) continue
      const target = eligible(id)
      if (target) requests.push({ ...target, key: request.key, kind: request.kind })
    }
  }
  return { from, workspaceId, back, requests }
}

/** Check ownership and the exact request again at the click boundary. Never submit or answer. */
export function navigateAttention(
  ctx: Context,
  path: ReturnPath,
  history: ComposerHistory,
  rendered: Options,
  link: IslandReturn | undefined,
  review?: Review,
): boolean {
  if (path.getSnapshot() !== link) return false
  const layout = ctx.get('layout', false)
  if (!layout || layout.panelInfo.getSnapshot().activePanelId != null) return false
  const navigation: { openSession(id: Id): void } | undefined = ctx.get('uiWorkspace', false)
  const now = attentionOptions(ctx, rendered.from, link)
  if (!navigation || !now || now.workspaceId !== rendered.workspaceId) return false
  const destination = review
    ? now.requests.find(item => item.id === review.id && item.key === review.key && item.kind === review.kind)
    : now.back
  if (!destination || (!review && destination.id !== rendered.back?.id)) return false

  // One return path for the whole detour, even after reviewing several chats.
  // A trip that began in the game keeps its original camera and position.
  const previous = link?.sessionId === now.from ? link : undefined
  const returning = previous?.chat && now.back?.id === destination.id ? previous.chat : undefined
  const next = returning ? undefined
    : previous && (!previous.chat || now.back)
      ? { ...previous, sessionId: destination.id }
      : { sessionId: destination.id, chat: {
          id: now.from, workspaceId: now.workspaceId, view: history.bookmark(now.from),
        } }
  try {
    navigation.openSession(destination.id)
  } catch { return false }
  path.set(next)
  if (returning && !review) {
    history.resume(returning.id, returning.workspaceId, returning.view, layout.beginNavigation())
  }
  return true
}
