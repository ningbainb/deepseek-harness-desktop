/**
 * Execution service: runs a task through dsh's real session machinery.
 *
 * The board's "run" button must make dsh actually work, not fake a status:
 * the service connects a real session (workspace blank-session reuse or
 * `session.create` on the host via the workspaces service), renames it to
 * the task title, sends the task prompt with `session.prompt`, and then
 * watches the session's conversation snapshot until its turn settles. The
 * task board controller consumes {@link ExecutionEvent}s to move the card
 * running → done/failed and to keep the execution record.
 *
 * Deliberately framework-free: the runtime faces are declared structurally
 * (a narrow slice of the real `ctx.sessions` / `ctx.workspaces` contracts)
 * so tests drive it with plain fakes.
 */
import type { ExecutionRecord, TaskRecord } from './tasks.ts'

/** The narrow sessions face the service needs. */
export interface SessionsExecutionFace {
  list: {
    getSnapshot(): {
      /** Baseline arrival lifecycle — 'pending' until the host list has loaded. */
      phase: 'pending' | 'ready'
      byId: Record<string, { running: boolean; completed?: boolean; updatedAt?: number }>
    }
    subscribe(fn: () => void): () => void
  }
  binding(id: string): {
    session: SessionDriver
    /** DSH 1.1.5 keeps transcript events beside, rather than inside, the Session snapshot. */
    eventSource?: SessionEventSourceFace
  } | undefined
  /** Own a background Session generation through prompt settlement on 0.1.6+. */
  acquire?(id: string): {
    binding: NonNullable<ReturnType<SessionsExecutionFace['binding']>>
    ready: Promise<unknown>
    release(): void
  }
}

/** The narrow workspaces face the service needs. */
export interface WorkspacesExecutionFace {
  list: {
    getSnapshot(): {
      items: readonly { workspaceId: string }[]
      recentWorkspaceId: string | undefined
    }
  }
  connectWorkspace(workspaceId: string): Promise<string>
}

/** One raw session-history event narrowed to the failure signal reconcile needs. */
export interface ExecutionHistoryEvent {
  type: string
  seq?: number
  data?: unknown
}

/** Narrow slice of the DSH 1.1.5 Session event window. */
export interface SessionEventSourceFace {
  getSnapshot(): {
    entries: readonly { event: ExecutionHistoryEvent }[]
  }
  subscribe(fn: () => void): () => void
}

/** Optional raw-history face used to detect failures of never-opened sessions. */
export interface HistoryExecutionFace {
  loadTail(sessionId: string): Promise<{ events: readonly ExecutionHistoryEvent[] } | undefined>
}

/** The behavior verbs the service invokes on an execution session. */
export interface SessionDriver {
  rename(title: string): Promise<unknown>
  prompt(
    content: readonly unknown[],
    mode: 'queue',
  ): Promise<{ ok: true } | { ok: false; error: unknown }>
  getSnapshot(): {
    running: boolean
    lastAgentError: string | null
    /** Pre-1.1.5 compatibility seam; current runtimes expose turn/end through eventSource. */
    turnEnds?: ReadonlyMap<number, number>
  }
  subscribe(fn: () => void): () => void
}

/** Everything the service needs from the runtime. */
export interface ExecutionEnvironment {
  sessions: SessionsExecutionFace
  workspaces: WorkspacesExecutionFace
  /** Raw-history reader for failure detection of never-opened sessions. */
  history?: HistoryExecutionFace
}

/** Outcome events the service emits to the controller. */
export type ExecutionEvent =
  | { kind: 'started'; taskId: string; executionId: string; sessionId: string; workspaceId?: string }
  | { kind: 'settled'; taskId: string; executionId: string; outcome: 'succeeded' | 'failed' | 'cancelled'; error?: string }

/** Human copy for a run failure. */
function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message
  return String(error)
}

type TurnOutcome = Pick<Extract<ExecutionEvent, { kind: 'settled' }>, 'outcome' | 'error'>
type SessionBinding = NonNullable<ReturnType<SessionsExecutionFace['binding']>>
type DriverSnapshot = ReturnType<SessionDriver['getSnapshot']>
type TurnBoundary = { seq: number } | { count: number }
type EventEntries = ReturnType<SessionEventSourceFace['getSnapshot']>['entries']

/** Both the live window and the durable history expose SDK turn/end reasons in chronological order. */
function latestTurnEnd(entries: readonly (ExecutionHistoryEvent | { event: ExecutionHistoryEvent })[]): ExecutionHistoryEvent | undefined {
  for (let index = entries.length - 1; index >= 0; index--) {
    const entry = entries[index]
    const event = 'event' in entry ? entry.event : entry
    if (event.type === 'turn/end') return event
  }
  return undefined
}

function turnOutcome(event: ExecutionHistoryEvent | undefined, lastError?: string | null): TurnOutcome | undefined {
  const reason = (event?.data as { reason?: { kind?: unknown; error?: { message?: unknown } } } | undefined)?.reason
  if (typeof reason?.kind !== 'string') return undefined
  if (reason.kind === 'completed') return { outcome: 'succeeded' }
  if (reason.kind === 'aborted') return { outcome: 'cancelled' }
  const detail = reason.kind === 'error' ? reason.error?.message : undefined
  return { outcome: 'failed', error: typeof detail === 'string' ? detail.slice(0, 500)
    : reason.kind === 'error' ? lastError ?? 'agent turn failed' : `agent turn ended with ${reason.kind}`.slice(0, 500) }
}

function legacyTurnCount(entries: EventEntries | undefined, snapshot: DriverSnapshot): number {
  return entries?.reduce((count, entry) => count + (entry.event.type === 'turn/end' ? 1 : 0), 0)
    ?? snapshot.turnEnds?.size ?? 0
}

function captureTurnBoundary(binding: SessionBinding): TurnBoundary {
  const entries = binding.eventSource?.getSnapshot().entries
  // Loading older pages can change window length without advancing the session.
  // Capture the durable tail even when the loaded window contains no turn end.
  for (let index = (entries?.length ?? 0) - 1; entries && index >= 0; index--) {
    const event = entries[index].event
    if (event.type !== 'assistant/live-chunk' && typeof event.seq === 'number' && Number.isSafeInteger(event.seq)) {
      return { seq: event.seq }
    }
  }
  return { count: legacyTurnCount(entries, binding.session.getSnapshot()) }
}

function completedTurn(binding: SessionBinding, snapshot: DriverSnapshot, baseline?: TurnBoundary): TurnOutcome | undefined {
  if (snapshot.running) return undefined
  const entries = binding.eventSource?.getSnapshot().entries
  const turnEnd = entries && latestTurnEnd(entries)
  if (baseline && 'seq' in baseline) {
    if (turnEnd?.seq === undefined || !Number.isSafeInteger(turnEnd.seq) || turnEnd.seq <= baseline.seq) return undefined
  } else if (baseline) {
    if (legacyTurnCount(entries, snapshot) <= baseline.count) return undefined
  } else if (!turnEnd && (entries || !snapshot.turnEnds?.size)) {
    return undefined
  }
  return turnOutcome(turnEnd, snapshot.lastAgentError) ?? (snapshot.lastAgentError === null
    ? { outcome: 'succeeded' } : { outcome: 'failed', error: snapshot.lastAgentError })
}

/**
 * Run one task to completion (or to a settled failure).
 *
 * @param task - the task being executed.
 * @param execution - the freshly opened execution record (id + start time).
 * @param onEvent - callback for started/settled events.
 * @returns resolves when the run settles (or fails to start); never rejects —
 *   every failure path is reported as a settled event.
 */
export class ExecutionService {
  // Retaining/releasing a session also notifies the list. Do not reopen an unavailable
  // history on every such notification; a new Host update may retry immediately.
  private readonly coldReads = new WeakMap<ExecutionRecord, { updatedAt?: number; retryAfter: number }>()

  /** @param env - the runtime faces (real or fake). */
  constructor(private readonly env: ExecutionEnvironment) {}

  async run(
    task: TaskRecord,
    execution: ExecutionRecord,
    onEvent: (event: ExecutionEvent) => void,
  ): Promise<void> {
    let release: (() => void) | undefined
    let watching = false
    try {
      const { sessionId, workspaceId } = await this.connectSession()
      onEvent({ kind: 'started', taskId: task.id, executionId: execution.id, sessionId, workspaceId })
      const owned = this.env.sessions.acquire?.(sessionId)
      release = owned?.release
      if (owned !== undefined) await owned.ready
      const binding = owned?.binding ?? this.env.sessions.binding(sessionId)
      if (binding === undefined) {
        onEvent({ kind: 'settled', taskId: task.id, executionId: execution.id, outcome: 'failed', error: 'execution session is not ready' })
        return
      }
      const { session: driver } = binding
      // Best-effort rename so the execution is recognizable in the session list.
      await driver.rename(task.title).catch(() => { /* rename is cosmetic */ })
      // Capture the boundary BEFORE the prompt round-trip: a turn that
      // completes while prompt is in flight must still advance past this
      // baseline, or the watch below would never observe it settle.
      const baseline = captureTurnBoundary(binding)
      const accepted = await this.sendPrompt(driver, task)
      if (!accepted.ok) {
        onEvent({
          kind: 'settled', taskId: task.id, executionId: execution.id, outcome: 'failed',
          error: messageOf(accepted.error),
        })
        return
      }
      this.watchForSettlement(binding, task.id, execution.id, onEvent, baseline, release)
      watching = true
    } catch (error) {
      onEvent({
        kind: 'settled', taskId: task.id, executionId: execution.id, outcome: 'failed',
        error: messageOf(error),
      })
    } finally {
      if (!watching) release?.()
    }
  }

  /**
   * Inspect a reloaded/background task that was left 'running' and emit a
   * settled event when its session already finished.
   *
   * A session that was never opened keeps a cold conversation snapshot (the
   * runtime only maintains the window for the staged/current session), so the
   * settled outcome is decided by the strongest available signal, in order:
   * 1. the list summary — missing session → cancelled; still running → pending;
   * 2. the latest turn/end reason in a warm event window or cold history;
   * 3. legacy summaries without a reason retain their snapshot-based fallback.
   *
   * @param task - a task whose latest execution has no endedAt.
   * @returns a settled event when the session state proves completion, else undefined.
   */
  async reconcile(task: TaskRecord): Promise<ExecutionEvent | undefined> {
    const execution = task.executions[task.executions.length - 1]
    if (execution === undefined || execution.sessionId === undefined || execution.finishedAt !== undefined || execution.endedAt !== undefined) return undefined
    const list = this.env.sessions.list.getSnapshot()
    // The host list baseline has not arrived yet (page load): a session "not
    // found" now would be a false cancel. Wait for a later list change.
    if (list.phase !== 'ready') return undefined
    const summary = list.byId[execution.sessionId]
    if (summary === undefined) {
      return { kind: 'settled', taskId: task.id, executionId: execution.id, outcome: 'cancelled', error: 'execution session no longer exists' }
    }
    if (summary.running) return undefined
    const binding = this.env.sessions.binding(execution.sessionId)
    if (binding !== undefined) {
      const snapshot = binding.session.getSnapshot()
      if (snapshot.running) return undefined
      const outcome = completedTurn(binding, snapshot)
      if (outcome) {
        return { kind: 'settled', taskId: task.id, executionId: execution.id, ...outcome }
      }
    }
    // A cold desktop binding has no events until the public Session reference opens.
    // Retain only while reading it. Opening history does not enqueue another prompt.
    if (this.env.sessions.acquire !== undefined) {
      const prior = this.coldReads.get(execution)
      if (prior && prior.updatedAt === summary.updatedAt && prior.retryAfter > Date.now()) return undefined
      let reference: ReturnType<NonNullable<SessionsExecutionFace['acquire']>> | undefined
      try {
        reference = this.env.sessions.acquire(execution.sessionId)
        await reference.ready
        const outcome = completedTurn(reference.binding, reference.binding.session.getSnapshot())
        if (outcome) return { kind: 'settled', taskId: task.id, executionId: execution.id, ...outcome }
        return undefined
      } catch {
        // A failed history open is not evidence of completion. The next reconcile can retry.
        return undefined
      } finally {
        this.coldReads.set(execution, { updatedAt: summary.updatedAt, retryAfter: Date.now() + 5_000 })
        reference?.release()
      }
    }
    let outcome: TurnOutcome | undefined
    try {
      const tail = await this.env.history?.loadTail(execution.sessionId)
      if (tail) outcome = turnOutcome(latestTurnEnd(tail.events))
    } catch (error) {
      console.error('[dsh-task-board] history outcome probe failed', error)
    }
    return { kind: 'settled', taskId: task.id, executionId: execution.id, ...(outcome ?? { outcome: 'succeeded' }) }
  }

  private async connectSession(): Promise<{ sessionId: string; workspaceId: string }> {
    const workspace = this.env.workspaces.list.getSnapshot()
    const workspaceId = workspace.recentWorkspaceId ?? workspace.items[0]?.workspaceId
    if (workspaceId === undefined) {
      throw new Error('no workspace available to run the task in')
    }
    return { sessionId: await this.env.workspaces.connectWorkspace(workspaceId), workspaceId }
  }

  private async sendPrompt(
    driver: SessionDriver,
    task: TaskRecord,
  ): Promise<{ ok: true } | { ok: false; error: unknown }> {
    const text = task.prompt.trim() !== '' ? task.prompt : task.title
    try {
      const result = await driver.prompt([{ type: 'text', text }], 'queue')
      return result
    } catch (error) {
      return { ok: false, error }
    }
  }

  /**
   * Subscribe to the execution session and settle the run once the accepted
   * turn completes after the acceptance baseline and the session stops running.
   */
  private watchForSettlement(
    binding: SessionBinding,
    taskId: string,
    executionId: string,
    onEvent: (event: ExecutionEvent) => void,
    baseline: TurnBoundary,
    release?: () => void,
  ): void {
    const driver = binding.session
    let settled = false
    let unsubscribeSession: () => void = () => {}
    let unsubscribeEvents: () => void = () => {}
    const check = (): void => {
      if (settled) return
      const outcome = completedTurn(binding, driver.getSnapshot(), baseline)
      if (!outcome) return
      settled = true
      unsubscribeSession()
      unsubscribeEvents()
      try {
        onEvent({
          kind: 'settled', taskId, executionId,
          ...outcome,
        })
      } finally { release?.() }
    }
    unsubscribeSession = driver.subscribe(check)
    unsubscribeEvents = binding.eventSource?.subscribe(check) ?? (() => {})
    // A turn can complete during the prompt round-trip (before subscribe):
    // re-check immediately so a fast turn is never missed.
    check()
  }
}
