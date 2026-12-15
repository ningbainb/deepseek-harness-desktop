import type { Context, HostObservable } from '../sdk-adapter.ts'

export type SessionState = 'idle' | 'running' | 'waiting' | 'completed' | 'failed' | 'stopped'
type ReviewKind = 'question' | 'approval' | 'plan-review'
export type SessionTarget = { key: string; label: string; state: SessionState; current: boolean; review?: ReviewKind }
/** Workspace identity, labels and target keys belong to the trusted workbench, never the scene. */
export type SessionSignals = {
  state: SessionState
  running: number
  waiting: number
  workspaceId?: string
  targets: SessionTarget[]
}

type SessionId = Parameters<Context['sessions']['binding']>[0]
type Binding = NonNullable<ReturnType<Context['sessions']['binding']>>
type Outcome = Extract<SessionState, 'completed' | 'failed' | 'stopped'>
type WorkspaceList = HostObservable<{
  readonly phase: 'pending' | 'ready'
  readonly state: 'idle' | 'loading' | 'error'
  readonly items: readonly { workspaceId: string; sessionIds: readonly SessionId[] }[]
  readonly archivedSessionIds: readonly SessionId[]
}>
type Visit = {
  key: string
  running: boolean
  binding?: Binding
  outcome?: Outcome
  freshOutcome?: boolean
  pendingKey?: string
  review?: ReviewKind
  unsubscribe?: () => void
}

// Catalog counters work for any number of sessions. Only borrow already-live bindings,
// and keep the number of observed event feeds independent of workspace history size.
const maxFeeds = 8
const priority: Record<SessionState, number> = {
  waiting: 0, failed: 1, completed: 2, stopped: 3, running: 4, idle: 5,
}

// Navigation can retain the new main view before releasing the old one. Count even
// fallback rows here, but only a Host-listed row can be the selected conversation.
export function mainSessionId(catalog: ReturnType<Context['sessions']['list']['getSnapshot']>): SessionId | undefined {
  let current: SessionId | undefined
  for (const row of Object.values(catalog.byId)) {
    if ((row.retainedBy.mainView ?? 0) <= 0) continue
    if (current !== undefined) return
    current = row.id
  }
  return current && catalog.ids.includes(current) ? current : undefined
}

// A null result is a known ungrouped session. Undefined means ownership could
// not be verified. Never infer membership from a path, title or row order.
export function sessionWorkspace(id: SessionId, registry: ReturnType<WorkspaceList['getSnapshot']>) {
  // A captured input can validate the same binding during a catalogue refresh.
  // Cross-session operations require idle membership at their call sites.
  if (registry.phase !== 'ready' || registry.state === 'error') return
  const matches = registry.items.filter(row => row.sessionIds.includes(id))
  if (matches.length === 0) return null
  if (matches.length !== 1) return
  const owner = matches[0]!
  const key = owner.workspaceId
  return key?.trim() && key.length <= 256 && key !== 'shared' && key !== 'legacy' ? owner : undefined
}

function outcome(reason: string): Outcome | undefined {
  switch (reason) {
    case 'completed': return 'completed'
    case 'error':
    case 'blocked': return 'failed'
    case 'aborted':
    case 'max-tokens':
    case 'interrupted': return 'stopped'
  }
}

function observe(visit: Visit, binding: Binding, invalidate: () => void) {
  const { session, eventSource } = binding
  const initial = session.getSnapshot()
  let running = initial.running
  let failed = initial.lastAgentError != null
  const releaseState = session.subscribe(() => {
    const next = session.getSnapshot()
    const error = next.lastAgentError != null
    if (next.running === running && !next.removed && error === failed) return
    if (!failed && error) {
      visit.outcome = 'failed'
      visit.freshOutcome = true
    }
    failed = error
    running = next.running
    invalidate()
  })
  const releaseFeed = eventSource.subscribe(() => {
    // Only synchronous deltas. Accessing window.entries would materialize the whole
    // transcript. Never treat older pages, restored history or a manual unread as a win.
    const delta = eventSource.getSnapshot().change
    if (delta.kind !== 'append') return
    for (const { event } of delta.entries) {
      if (event.type === 'turn/start') visit.outcome = undefined
      else if (event.type === 'turn/end') {
        visit.outcome = outcome(event.data.reason.kind)
        visit.freshOutcome = true
      } else continue
      invalidate()
    }
  })
  return () => { releaseState(); releaseFeed() }
}

function unchanged(previous: SessionSignals | undefined, next: SessionSignals) {
  return previous?.workspaceId === next.workspaceId && previous?.running === next.running
    && previous.waiting === next.waiting && previous.targets.length === next.targets.length
    && previous.targets.every((a, i) => {
      const b = next.targets[i]!
      return a.key === b.key && a.label === b.label && a.state === b.state && a.current === b.current
    })
}

/** One watch per mounted island. Workbench navigation is only called from the parent picker. */
export function watchSessionSignals(ctx: Context, notify: (signals: SessionSignals) => void) {
  const sessions = ctx.get('sessions', false)
  const pending = ctx.get('uiSession', false)?.pendingInteractions
  const workspaces: WorkspaceList | undefined = ctx.get('workspaces', false)?.list
  const layout = ctx.get('layout', false)
  const panel = layout?.panelInfo.getSnapshot().activePanelId
  const visits = new Map<SessionId, Visit>()
  const links = new Map<string, SessionId>()
  let main: SessionId | undefined
  let previous: SessionSignals | undefined
  let queued = false
  let disposed = false
  function invalidate() {
    if (disposed || queued) return
    queued = true
    queueMicrotask(() => {
      queued = false
      if (!disposed) refresh()
    })
  }
  function clear() {
    for (const visit of visits.values()) visit.unsubscribe?.()
    visits.clear()
    links.clear()
  }
  function refresh() {
    const catalog = sessions?.list.getSnapshot()
    const current = catalog && mainSessionId(catalog)
    const registry = workspaces?.getSnapshot()
    const archived = new Set(registry?.archivedSessionIds)
    const anchor = current && sessions?.binding(current)?.session.getSnapshot()
    const valid = current && !archived.has(current) && catalog?.byId[current]?.origin !== 'subagent'
      && !anchor?.removed && !anchor?.subagent
    const workspace = valid && catalog?.phase === 'ready' && registry?.state === 'idle'
      ? sessionWorkspace(current, registry) : undefined
    const workspaceId = workspace?.workspaceId
    if (main !== current || previous?.workspaceId !== workspaceId) clear()
    main = current
    const targets: SessionTarget[] = []
    let running = 0, waiting = 0
    const live = new Set<SessionId>()
    const foreground: Visit[] = [], requests: Visit[] = [], tasks: Visit[] = [], tails: Visit[] = []
    const pendingById = pending?.getSnapshot()
    links.clear()
    if (valid && catalog && sessions) {
      const members = new Set(workspace?.sessionIds)
      // During a move, a session can briefly belong to two groups. Resolve the
      // entire set once, without scanning every workspace for each title.
      if (workspace && registry) for (const other of registry.items) {
        if (other !== workspace) for (const id of other.sessionIds) members.delete(id)
      }
      for (const id of workspace ? catalog.ids : [current]) {
        if (id !== current && !members.has(id)) continue
        const row: (typeof catalog.byId)[SessionId] = catalog.byId[id]
        if (!row || row.id !== id || row.origin === 'subagent' || archived.has(id)) continue
        const isCurrent = id === current
        const request = pendingById?.get(id)
        const attention = !!request
        let visit = visits.get(id)
        if (!isCurrent && !attention && !row.running && !visit) continue
        const binding = sessions.binding(id)
        const snapshot = binding?.session.getSnapshot()
        if (snapshot?.removed || snapshot?.subagent) continue
        const active = row.running || !!snapshot?.running
        if (!visit || visit.binding !== binding) {
          visit?.unsubscribe?.()
          // A released feed can leave a final result. A replacement generation cannot inherit it.
          visit = { key: crypto.randomUUID(), running: active, binding, outcome: binding ? undefined : visit?.outcome }
          visits.set(id, visit)
        }
        // A second question in the same Session is a new destination. A stale
        // picker button must not silently take the user to the replacement.
        const kind = request?.kind
        const review = kind === 'question' || kind === 'approval' || kind === 'plan-review' ? kind : undefined
        if (visit.pendingKey !== request?.key || visit.review !== review) {
          visit.pendingKey = request?.key
          visit.review = review
          visit.key = crypto.randomUUID()
        }
        // Host status and stream deltas can arrive in the same notification batch.
        if (!visit.running && active && !visit.freshOutcome) visit.outcome = undefined
        visit.freshOutcome = false
        visit.running = active
        const state = attention ? 'waiting' : active ? 'running' : visit.outcome ?? 'idle'
        if (binding) {
          if (isCurrent) foreground.push(visit)
          else if (attention) requests.push(visit)
          else if (active) tasks.push(visit)
          else if (state === 'idle' && visit.unsubscribe) tails.push(visit)
        }
        if (state === 'idle' && !isCurrent) continue
        live.add(id)
        if (state === 'waiting') ++waiting
        if (state === 'running') ++running
        // displayTitle can fall back to a path or raw id. Use only a real, bounded title.
        const title = row.title?.trim()
        const label = title && title !== id ? title.slice(0, 120) : ''
        targets.push({ key: visit.key, label, state, current: isCurrent, ...(review && { review }) })
        links.set(visit.key, id)
      }
    }
    // A status can go quiet just before its final event. Spare observers may wait
    // for that tail, but must never crowd out a current, waiting or working session.
    const selected = new Set([...foreground, ...requests, ...tasks, ...tails].slice(0, maxFeeds))
    for (const [id, visit] of visits) {
      if (visit.unsubscribe && !selected.has(visit)) {
        visit.unsubscribe()
        visit.unsubscribe = undefined
      }
      if (!live.has(id) && !selected.has(visit)) visits.delete(id)
    }
    for (const visit of selected) visit.unsubscribe ??= observe(visit, visit.binding!, invalidate)
    targets.sort((a, b) => priority[a.state] - priority[b.state] || Number(b.current) - Number(a.current))
    // Keep unread outcomes prominent in the picker without hiding other active turns.
    const state: SessionState = waiting > 0 ? 'waiting' : running > 0 ? 'running' : targets[0]?.state ?? 'idle'
    const signals = { state, running, waiting, workspaceId, targets }
    if (!unchanged(previous, signals)) {
      previous = signals
      notify(signals)
    }
  }
  async function open(key: string, onOpened?: (id: string) => void): Promise<boolean> {
    if (disposed || !links.has(key) || layout?.panelInfo.getSnapshot().activePanelId !== panel) return false
    try {
      // A pending request, binding or workspace may have changed since the button was painted.
      refresh()
      const id = links.get(key)
      if (!id || disposed) return false
      const navigation: { openSession(id: SessionId): void } | undefined = ctx.get('uiWorkspace')
      if (navigation) navigation.openSession(id) // SDK selects this session and reveals its conversation.
      else if (layout && id === main) layout.selectPanel(null)
      else return false
      onOpened?.(id)
      return true
    } catch { return false }
  }
  const offList = sessions?.list.subscribe(invalidate)
  const offPending = pending?.subscribe(invalidate)
  const offWorkspace = workspaces?.subscribe(invalidate)
  const offPanel = layout?.panelInfo.subscribe(() => {
    if (layout.panelInfo.getSnapshot().activePanelId !== panel) dispose()
  })
  function dispose() {
    if (disposed) return
    disposed = true
    offList?.()
    offPending?.()
    offWorkspace?.()
    offPanel?.()
    clear()
    previous = undefined
  }
  refresh()
  return { open, dispose }
}
