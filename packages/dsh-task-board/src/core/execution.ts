/**
 * Execution service: runs a task through dsh's real session machinery.
 *
 * The board's "run" button must make dsh actually work, not fake a status:
 * the service creates a Host Session in the chosen workspace, renames it to
 * the task title, sends the task prompt with `session.prompt`, and then
 * watches the session's conversation snapshot until its turn settles. The
 * task board controller consumes {@link ExecutionEvent}s to move the card
 * running → done/failed and to keep the execution record.
 *
 * Deliberately framework-free: the runtime faces are declared structurally
 * (a narrow slice of the real `ctx.sessions` / `ctx.workspaces` contracts)
 * so tests drive it with plain fakes.
 */
import { taskExecutionPrompt, type ExecutionRecord, type TaskRecord, type TurnBoundary } from './tasks.ts'
import type { TaskExecutionOutcome } from './task-scheduler-contract.ts'

export const BROWSER_START_INTERRUPTED = 'Scheduled start interrupted. Check the session before running again.'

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
  /** Create a Session without requesting reuse of a named workspace blank. */
  create?(workspaceId: string): Promise<string>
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
  /** Legacy connection for hosts without the dedicated Session creation method. */
  connectWorkspace(workspaceId: string): Promise<string>
}

/** One raw session-history event narrowed to the failure signal reconcile needs. */
export interface ExecutionHistoryEvent {
  type: string
  seq?: number
  time?: number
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
    signal?: AbortSignal,
    requestId?: string,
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
  | {
    kind: 'started'
    taskId: string
    executionId: string
    sessionId: string
    workspaceId?: string
    turnBoundary?: TurnBoundary
    promptDigest?: string
  }
  | { kind: 'settled'; taskId: string; executionId: string; outcome: TaskExecutionOutcome; error?: string }

/** Hash the same string the execution driver receives, without retaining its text. */
export async function digestExecutionPrompt(text: string): Promise<string | undefined> {
  try {
    const subtle = globalThis.crypto?.subtle
    if (subtle === undefined) return undefined
    const digest = await subtle.digest('SHA-256', new TextEncoder().encode(text))
    return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')
  } catch {
    // An environment without working Web Crypto can still run the task.
    return undefined
  }
}

/** Human copy for a run failure. */
function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message
  return String(error)
}

type TurnOutcome = Pick<Extract<ExecutionEvent, { kind: 'settled' }>, 'outcome' | 'error'>
type SessionBinding = NonNullable<ReturnType<SessionsExecutionFace['binding']>>
type DriverSnapshot = ReturnType<SessionDriver['getSnapshot']>
type EventEntries = readonly (ExecutionHistoryEvent | { event: ExecutionHistoryEvent })[]
type TurnMatch = { boundary?: TurnBoundary; startedAt?: number; allowLegacySummary?: boolean }
export type ExecutionAdmission = boolean | 'superseded'
type ExecutionObserver = (event: ExecutionEvent) => unknown

/** The board owns its listeners and retention only. The accepted turn belongs to the Host. */
function sessionObservation(lifetime?: AbortSignal) {
  const cleanup: Array<() => void> = []
  let closed = false
  const release = () => {
    closed = true
    lifetime?.removeEventListener('abort', release)
    // Unsubscribe before releasing the reference, which can publish a list update.
    for (const dispose of cleanup.splice(0).reverse()) dispose()
  }
  lifetime?.addEventListener('abort', release, { once: true })
  return {
    get closed() { return closed },
    add(dispose: () => void) { if (closed) dispose(); else cleanup.push(dispose) },
    release,
  }
}

function eventOf(entry: EventEntries[number]): ExecutionHistoryEvent {
  return 'event' in entry ? entry.event : entry
}

/** Both the live window and the durable history expose SDK turn/end reasons in chronological order. */
function latestTurnEnd(entries: EventEntries): ExecutionHistoryEvent | undefined {
  for (let index = entries.length - 1; index >= 0; index--) {
    const event = eventOf(entries[index])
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
  return entries?.reduce((count, entry) => count + (eventOf(entry).type === 'turn/end' ? 1 : 0), 0)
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

function completedTurn(entries: EventEntries | undefined, snapshot: DriverSnapshot, match: TurnMatch): TurnOutcome | undefined {
  if (snapshot.running) return undefined
  const turnEnd = entries && latestTurnEnd(entries)
  const { boundary, startedAt, allowLegacySummary } = match
  if (boundary && 'seq' in boundary) {
    if (turnEnd?.seq === undefined || !Number.isSafeInteger(turnEnd.seq) || turnEnd.seq <= boundary.seq) return undefined
  } else if (boundary) {
    if (legacyTurnCount(entries, snapshot) <= boundary.count) return undefined
  } else if (typeof turnEnd?.time === 'number' && startedAt !== undefined && turnEnd.time < startedAt) {
    return undefined
  } else if (!turnEnd && !allowLegacySummary && (entries || !snapshot.turnEnds?.size)) {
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
 * @param onEvent - callback for started/settled events. A started callback can
 * await persistence. A failed write or superseded start prevents submission.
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
    onEvent: ExecutionObserver,
    lifetime?: AbortSignal,
    onSubmitting?: () => void,
  ): Promise<void> {
    if (lifetime?.aborted) return
    const observation = sessionObservation(lifetime)
    let watching = false
    try {
      const { sessionId, workspaceId } = await this.connectSession(task.pinnedWorkspace)
      if (observation.closed) return
      const owned = this.env.sessions.acquire?.(sessionId)
      if (owned) {
        observation.add(() => owned.release())
        await owned.ready
        if (observation.closed) return
      }
      const binding = owned?.binding ?? this.env.sessions.binding(sessionId)
      if (binding === undefined) {
        onEvent({ kind: 'settled', taskId: task.id, executionId: execution.id, outcome: 'failed', error: 'execution session is not ready' })
        return
      }
      const { session: driver } = binding
      // Best-effort rename so the execution is recognizable in the session list.
      await driver.rename(task.title).catch(() => { /* rename is cosmetic */ })
      const text = taskExecutionPrompt(task)
      const promptDigest = await digestExecutionPrompt(text)
      if (observation.closed) return
      // Capture the boundary BEFORE the prompt round-trip: a turn that
      // completes while prompt is in flight must still advance past this
      // baseline, or the watch below would never observe it settle.
      const baseline = captureTurnBoundary(binding)
      const admitted = await onEvent({
        kind: 'started', taskId: task.id, executionId: execution.id, sessionId, workspaceId, turnBoundary: baseline,
        ...(promptDigest === undefined ? {} : { promptDigest }),
      })
      if (observation.closed) return
      if (admitted === 'superseded') {
        onEvent({ kind: 'settled', taskId: task.id, executionId: execution.id, outcome: 'cancelled' })
        return
      }
      if (admitted === false) throw new Error('task execution session was not saved')
      // From this point a missing receipt does not prove the Host rejected the turn.
      onSubmitting?.()
      const accepted = await driver.prompt([{ type: 'text', text }], 'queue', undefined, execution.id)
      if (observation.closed) return
      if (!accepted.ok) {
        onEvent({
          kind: 'settled', taskId: task.id, executionId: execution.id, outcome: 'failed',
          error: messageOf(accepted.error),
        })
        return
      }
      this.watchForSettlement(binding, task.id, execution.id, onEvent, baseline, observation)
      watching = true
    } catch (error) {
      if (observation.closed) return
      onEvent({
        kind: 'settled', taskId: task.id, executionId: execution.id, outcome: 'failed',
        error: messageOf(error),
      })
    } finally {
      if (!watching) observation.release()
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
  async reconcile(task: TaskRecord, checkInterruptedStart = false, lifetime?: AbortSignal): Promise<ExecutionEvent | undefined> {
    if (lifetime?.aborted) return undefined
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
    const match = { boundary: execution.turnBoundary, startedAt: execution.startedAt }
    const binding = this.env.sessions.binding(execution.sessionId)
    const warmEntries = binding?.eventSource?.getSnapshot().entries
    if (binding !== undefined) {
      const snapshot = binding.session.getSnapshot()
      if (snapshot.running) return undefined
      const outcome = completedTurn(warmEntries, snapshot, match)
      if (outcome) {
        return { kind: 'settled', taskId: task.id, executionId: execution.id, ...outcome }
      }
    }
    // A cold desktop binding has no events until the public Session reference opens.
    // Retain only while reading it. Opening history does not enqueue another prompt.
    if (this.env.sessions.acquire !== undefined) {
      const prior = this.coldReads.get(execution)
      if (prior && prior.updatedAt === summary.updatedAt && prior.retryAfter > Date.now()) return undefined
      const observation = sessionObservation(lifetime)
      try {
        const reference = this.env.sessions.acquire(execution.sessionId)
        observation.add(() => reference.release())
        await reference.ready
        if (observation.closed) return undefined
        const { eventSource, session } = reference.binding
        const entries = eventSource?.getSnapshot().entries
        const snapshot = session.getSnapshot()
        const outcome = completedTurn(entries, snapshot, match)
        if (outcome) return { kind: 'settled', taskId: task.id, executionId: execution.id, ...outcome }
        // A crash can separate persistence of a new session from prompt submission.
        // Only a successful cold read of the exact idle, unchanged boundary can
        // establish that case. Missing or advancing history remains pending.
        const boundary = execution.turnBoundary
        if (checkInterruptedStart && execution.browserScheduledAt !== undefined && boundary && entries
          && !snapshot.running && !summary.completed && !snapshot.turnEnds?.size
          && ('seq' in boundary ? entries.at(-1)?.event.seq === boundary.seq : boundary.count === 0 && entries.length === 0)) {
          const current = this.env.sessions.list.getSnapshot()
          const row = current.byId[execution.sessionId]
          if (current.phase === 'ready' && row?.running === false && !row.completed && row.updatedAt === summary.updatedAt) {
            return { kind: 'settled', taskId: task.id, executionId: execution.id, outcome: 'failed', error: BROWSER_START_INTERRUPTED }
          }
        }
        return undefined
      } catch {
        // A failed history open is not evidence of completion. The next reconcile can retry.
        return undefined
      } finally {
        this.coldReads.set(execution, { updatedAt: summary.updatedAt, retryAfter: Date.now() + 5_000 })
        observation.release()
      }
    }
    let entries: EventEntries | undefined = warmEntries
    try {
      const tail = await this.env.history?.loadTail(execution.sessionId)
      if (tail?.events.length) entries = tail.events
    } catch (error) {
      console.error('[dsh-task-board] history outcome probe failed', error)
    }
    const outcome = completedTurn(entries, { running: false, lastAgentError: null }, { ...match, allowLegacySummary: true })
    return outcome && { kind: 'settled', taskId: task.id, executionId: execution.id, ...outcome }
  }

  private async connectSession(pinned?: string): Promise<{ sessionId: string; workspaceId: string }> {
    const workspace = this.env.workspaces.list.getSnapshot()
    if (pinned !== undefined && !workspace.items.some(item => item.workspaceId === pinned)) {
      throw new Error('Pinned workspace unavailable. Reopen the original workspace to continue.')
    }
    const workspaceId = pinned ?? workspace.recentWorkspaceId ?? workspace.items[0]?.workspaceId
    if (workspaceId === undefined) {
      throw new Error('no workspace available to run the task in')
    }
    const sessionId = this.env.sessions.create !== undefined
      ? await this.env.sessions.create(workspaceId)
      : await this.env.workspaces.connectWorkspace(workspaceId)
    return { sessionId, workspaceId }
  }

  /**
   * Subscribe to the execution session and settle the run once the accepted
   * turn completes after the acceptance baseline and the session stops running.
   */
  private watchForSettlement(
    binding: SessionBinding,
    taskId: string,
    executionId: string,
    onEvent: ExecutionObserver,
    baseline: TurnBoundary,
    observation: ReturnType<typeof sessionObservation>,
  ): void {
    const driver = binding.session
    const check = (): void => {
      if (observation.closed) return
      const snapshot = driver.getSnapshot()
      if (snapshot.running) return
      const outcome = completedTurn(binding.eventSource?.getSnapshot().entries, snapshot, { boundary: baseline })
      if (!outcome) return
      observation.release()
      onEvent({ kind: 'settled', taskId, executionId, ...outcome })
    }
    observation.add(driver.subscribe(check))
    if (binding.eventSource && !observation.closed) observation.add(binding.eventSource.subscribe(check))
    // A turn can complete during the prompt round-trip (before subscribe):
    // re-check immediately so a fast turn is never missed.
    check()
  }
}
