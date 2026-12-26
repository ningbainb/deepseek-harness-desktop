/**
 * Board controller: the single owner of task-ledger state and view state.
 *
 * It keeps the ledger in memory, persists every mutation through the
 * {@link TaskStore}, drives real executions through the
 * {@link ExecutionService}, and closes the board view whenever the user
 * navigates to a session (the sessions-list `current` selection changes).
 * Framework-free (structural runtime faces) so the whole orchestration is
 * unit-testable with fakes.
 *
 * The per use-case domain transitions (create/update/delete/schedule) live in
 * dedicated modules under core/use-cases and are applied here; the controller
 * owns only the orchestration seam (state, persistence, notify, execution,
 * navigation, reconciliation).
 */
import { BROWSER_START_INTERRUPTED, ExecutionService, type ExecutionAdmission, type ExecutionEvent } from './execution.ts'
import { matchesDay, promptDay, renderRunDate } from './work-rhythm.ts'
import { collectEvidence, type EvidenceStore } from './evidence.ts'
import type { EvidenceReviewService } from './review.ts'
import { createTaskRunReference, type Evidence, type Project, type ReviewResult, type TaskRunReference } from './runs.ts'
import type { TaskStore } from './store.ts'
import { TaskLedgerV3ConflictError } from './store-v3.ts'
import type { TaskExecutionOutcome } from './task-scheduler-contract.ts'
import type { WorktreeExecutionResult } from './worktree-execution.ts'
import {
  browserClaimForSlot, settleExecution, startExecution, taskExecutionPrompt, withStatus,
  type ExecutionRecord, type NewTaskInput, type ScheduleMisfirePolicy, type ScheduleRunningPolicy, type TaskRecord, type TaskStatus,
} from './tasks.ts'
import { applyCreateTask } from './use-cases/task-create.ts'
import { applyDeleteTask } from './use-cases/task-delete.ts'
import { applyScheduleNextRun as applyScheduleRollForward, applySetSchedule } from './use-cases/task-schedule.ts'
import { applyUpdateTask } from './use-cases/task-update.ts'
import { rebaseTaskDraft, sameTaskValue, TaskDraftConflictError, type PersistenceStatus } from './persistence.ts'

/** The sessions face the controller needs for navigation awareness. */
export interface SessionsControllerFace {
  list: {
    getSnapshot(): { current: string | undefined; readyIds?: readonly string[] | undefined }
    subscribe(fn: () => void): () => void
  }
  /** Select a session as current (navigates the conversation view). */
  open(id: string): void
}

export interface WorktreeAvailability {
  available: boolean
  /** User-readable bounded reason when isolation is unavailable. */
  reason?: string
}
/** Controller dependencies (all swappable in tests). */
export interface ControllerDeps {
  workspaceTitle?: (id: string) => string | undefined
  store: TaskStore
  exec: ExecutionService
  sessions: SessionsControllerFace
  /** Clock; defaults to Date.now. */
  now?: () => number
  /** Id minting; defaults to a random-uuid. */
  uuid?: () => string
  /** Debounce (ms) for session-list-changed reconciles; defaults to 350. */
  reconcileDebounceMs?: number
  /** Optional host integration for settled execution notifications. */
  onExecutionSettled?: (event: Readonly<{
    taskId: string
    title: string
    executionId: string
    outcome: TaskExecutionOutcome
    error?: string
  }>) => void | Promise<void>
  /** Optional derived Evidence store; absent for legacy shared-workspace web. */
  evidenceStore?: EvidenceStore
  reviewService?: EvidenceReviewService
  /** Optional 2.6 Worktree driver; shared-workspace remains the default. */
  worktreeExecution?: {
    runTask: (task: TaskRecord, execution: ExecutionRecord, project: Project | undefined, onEvent: (event: ExecutionEvent) => void) => Promise<WorktreeExecutionResult>
    reconcileTask?: (task: TaskRecord, execution: ExecutionRecord, project: Project | undefined) => Promise<WorktreeExecutionResult | undefined>
    resolveProject?: (task: TaskRecord) => Project | undefined
  }
  /** Combined Git Graph + provider capability + Git-repository preflight. */
  worktreeAvailability?: WorktreeAvailability | (() => WorktreeAvailability)
}

/** Immutable controller snapshot for UI subscriptions. */
export interface ControllerSnapshot {
  tasks: readonly TaskRecord[]
  boardOpen: boolean
  selectedTaskId: string | undefined
  /** Local changes are authoritative only after this returns to saved. */
  persistence: PersistenceStatus
}

/** The selected task (resolved from the ledger), or undefined. */
export function selectedTaskOf(snapshot: ControllerSnapshot): TaskRecord | undefined {
  if (snapshot.selectedTaskId === undefined) return undefined
  return snapshot.tasks.find(task => task.id === snapshot.selectedTaskId)
}

function randomUuid(): string {
  const bytes = globalThis.crypto?.getRandomValues(new Uint8Array(16))
  if (bytes === undefined) {
    // Non-secure fallback (tests, odd environments).
    return `t-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

function isPromise<T>(value: T | Promise<T>): value is Promise<T> {
  return value !== null && value !== undefined && typeof (value as { then?: unknown }).then === 'function'
}

type SettledExecutionEvent = Extract<ExecutionEvent, { kind: 'settled' }>

interface ExternalHostScheduledSettlement {
  task: TaskRecord
  event: SettledExecutionEvent
}

function executionForRun(task: TaskRecord, runId: string): ExecutionRecord | undefined {
  return task.executions.find(execution => (execution.runId ?? execution.id) === runId)
}

function isRunningExecution(execution: ExecutionRecord | undefined): execution is ExecutionRecord {
  return execution !== undefined
    && execution.result === undefined
    && execution.finishedAt === undefined
    && execution.endedAt === undefined
}

function isSettledOutcome(value: ExecutionRecord['result']): value is SettledExecutionEvent['outcome'] {
  return value === 'succeeded' || value === 'failed' || value === 'cancelled'
}

function isTerminalHostRun(task: TaskRecord, runId: string): boolean {
  const run = task.runs?.find(candidate => candidate.runId === runId)
  return run !== undefined && run.resultStatus !== 'running'
}

/**
 * Convert a Host-owned ledger transition into the same neutral controller
 * event used by live browser executions. The Host communicates only through
 * the v3 ledger/SSE boundary; the client deliberately owns notification UX.
 */
function externalHostScheduledSettlements(
  previousTasks: readonly TaskRecord[],
  nextTasks: readonly TaskRecord[],
): ExternalHostScheduledSettlement[] {
  const previousById = new Map(previousTasks.map(task => [task.id, task]))
  const settlements: ExternalHostScheduledSettlement[] = []
  for (const task of nextTasks) {
    const previous = previousById.get(task.id)
    const runId = previous?.schedule?.lastRunId
    if (previous === undefined || runId === undefined
      || previous.status !== 'running'
      || previous.schedule?.providerEvidence === undefined
      // The new snapshot retains the Host scheduler attribution. Requiring it
      // on both sides avoids inferring a notification from a concurrent
      // schedule edit or a legacy/browser-only run.
      || task.schedule?.lastRunId !== runId
      || task.schedule.providerEvidence === undefined
      || !isRunningExecution(executionForRun(previous, runId))
      || !isTerminalHostRun(task, runId)) continue

    const execution = executionForRun(task, runId)
    if (execution === undefined || !isSettledOutcome(execution.result)
      || (execution.finishedAt === undefined && execution.endedAt === undefined)) continue
    settlements.push({
      task,
      event: {
        kind: 'settled',
        taskId: task.id,
        executionId: runId,
        outcome: execution.result,
        ...(execution.error === undefined ? {} : { error: execution.error }),
      },
    })
  }
  return settlements
}

/**
 * Board controller (see module doc). All mutations bump the snapshot and
 * persist through the store; UI and DOM mounts subscribe and re-render.
 */
export class BoardController {
  private tasks: TaskRecord[] = []
  private boardOpen = false
  private selectedTaskId: string | undefined
  private listeners = new Set<() => void>()
  private disposers: Array<() => void> = []
  private readonly now: () => number
  private readonly uuid: () => string
  private evidences: Evidence[] = []
  private readonly sharedEvidenceDrafts = new Map<string, { taskId: string; evidence: Evidence }>()
  private savedTasks: TaskRecord[] = []
  /** Last acknowledged local candidate, excluding Host fields merged into it. */
  private draftBase: TaskRecord[] | undefined
  private persistence: PersistenceStatus = 'saved'
  private writeVersion = 0
  private writeQueue: Promise<void> | undefined
  private writesInFlight = 0
  private externalRequested = false
  private externalReadVersion = 0
  private externalRead: Promise<void> | undefined
  private externalReadFailed = false
  private readonly lifetime = new AbortController()
  private disposed = false
  private rejectedAdmissions = new Map<string, TaskStatus>()
  /**
   * SSE may replay an old running/terminal pair after reconnecting. This is
   * intentionally process-local: notification delivery is never ledger state.
   */
  private readonly externallyNotifiedHostSettlements = new Set<string>()

  /** @param deps - store, execution service, and the sessions navigation face. */
  constructor(private readonly deps: ControllerDeps) {
    this.now = deps.now ?? (() => Date.now())
    this.uuid = deps.uuid ?? randomUuid
  }

  // --- lifecycle -------------------------------------------------------------

  /** Null means the initial read failed. Keep drafts local until a verified reload. */
  start(initialTasks?: TaskRecord[] | null): void | Promise<void> {
    if (initialTasks === null) {
      this.externalReadFailed = true
      this.persistence = 'error'
      return this.finishStart([])
    }
    const loaded = initialTasks ?? this.deps.store.load()
    if (isPromise(loaded)) {
      return loaded.then(tasks => { this.finishStart(tasks) })
    }
    this.finishStart(loaded)
  }

  /** Complete startup synchronously for local stores and after await for Host stores. */
  private finishStart(tasks: TaskRecord[]): void {
    if (this.disposed) return
    this.observeSelection()
    this.tasks = tasks
    this.savedTasks = tasks
    if (!this.externalReadFailed) void this.loadEvidence()
    void this.reconcileRunningTasks()
    // A sibling tab may have edited or deleted the ledger (same origin,
    // storage events). Reload on external change so a task deleted in
    // another tab stops firing here — and is never written back by this
    // tab's stale copy (scheduler roll-forward, execution settlement).
    const unsubscribeExternal = this.deps.store.subscribeExternal?.(() => { this.requestExternalReload() })
    if (unsubscribeExternal !== undefined) this.disposers.push(unsubscribeExternal)
    this.disposers.push(this.deps.sessions.list.subscribe(() => {
      this.onSessionsChanged()
    }))
    this.notify()
  }

  /** Stop all subscriptions and drop retained state (idempotent). */
  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.externalReadVersion++
    for (const dispose of this.disposers.splice(0)) dispose()
    this.lifetime.abort()
    this.listeners.clear()
    const opening = new Map<string, ExecutionRecord>()
    for (const task of this.tasks) {
      const run = task.executions.at(-1)
      if (isRunningExecution(run) && this.activeExecutionIds.get(run.id) === 'opening') opening.set(task.id, run)
    }
    this.activeExecutionIds.clear()
    if (opening.size) this.trackWrite(this.retireManualStarts(opening))
    if (this.reconcileTimer !== undefined) clearTimeout(this.reconcileTimer)
    this.reconcileTimer = undefined
    if (this.claimTimer !== undefined) clearTimeout(this.claimTimer)
    this.claimTimer = undefined
  }

  /** An unsubmitted manual start has no turn or cron claim to recover. Use
   * only the committed ledger so shutdown cannot replay a failed local edit. */
  private async retireManualStarts(opening: Map<string, ExecutionRecord>): Promise<boolean> {
    try {
      await (this.writeQueue ?? this.externalRead)
      const saved = await this.loadSavedTasks()
      const next = saved.map(task => {
        const owned = opening.get(task.id)
        const run = task.executions.at(-1)
        if (!owned || task.status !== 'running' || !isRunningExecution(run) || run.id !== owned.id
          || (run.sessionId !== undefined && run.sessionId !== owned.sessionId)) return task
        const cancelled = settleTaskRun(task, { kind: 'settled', taskId: task.id, executionId: run.id, outcome: 'cancelled' }, this.now())
        return { ...cancelled, schedule: task.schedule }
      })
      if (next.some((row, i) => row !== saved[i])) await this.saveTasks(next)
      return true
    } catch (error) {
      console.error('[dsh-task-board] could not retire an unsubmitted task start', error)
      return false
    }
  }

  // --- snapshot / subscription ------------------------------------------------

  getSnapshot(): ControllerSnapshot {
    return {
      tasks: this.tasks,
      boardOpen: this.boardOpen,
      selectedTaskId: this.selectedTaskId,
      persistence: this.persistence,
    }
  }

  workspaceTitle(id: string): string {
    return this.deps.workspaceTitle?.(id) || id
  }

  /** Latest committed execution for identity-bound record reads and review. */
  getCommittedExecution(taskId: string): ExecutionRecord | undefined {
    return this.savedTasks.find(task => task.id === taskId)?.executions.at(-1)
  }

  /** Latest derived Evidence for a task, if the optional store is wired. */
  getLatestEvidence(taskId: string): Evidence | undefined {
    const task = this.tasks.find(candidate => candidate.id === taskId)
    if (task === undefined) return undefined
    const runIds = new Set([
      ...(task.runs ?? []).map(run => run.runId),
      ...task.executions.map(execution => execution.runId ?? execution.id),
    ])
    return [...this.evidences].reverse().find(evidence => runIds.has(evidence.runId))
  }

  async commitEvidence(evidenceId: string, message = 'Task Board: accept reviewed changes'): Promise<ReviewResult | undefined> {
    const result = await (this.deps.reviewService?.commit(evidenceId, message) ?? Promise.resolve(undefined))
    await this.refreshEvidence(evidenceId)
    this.applyReviewResult(evidenceId, result)
    return result
  }

  async mergeEvidence(evidenceId: string, targetBranch = 'main'): Promise<ReviewResult | undefined> {
    const result = await (this.deps.reviewService?.merge(evidenceId, targetBranch) ?? Promise.resolve(undefined))
    await this.refreshEvidence(evidenceId)
    this.applyReviewResult(evidenceId, result)
    return result
  }

  async keepEvidence(evidenceId: string): Promise<ReviewResult | undefined> {
    const result = await (this.deps.reviewService?.keep(evidenceId) ?? Promise.resolve(undefined))
    await this.refreshEvidence(evidenceId)
    this.applyReviewResult(evidenceId, result)
    return result
  }

  async discardEvidence(evidenceId: string, confirmed: boolean): Promise<ReviewResult | undefined> {
    const result = await (this.deps.reviewService?.discard(evidenceId, confirmed) ?? Promise.resolve(undefined))
    await this.refreshEvidence(evidenceId)
    this.applyReviewResult(evidenceId, result)
    return result
  }

  hasReviewService(): boolean {
    return this.deps.reviewService !== undefined
  }

  getWorktreeAvailability(): WorktreeAvailability {
    if (this.deps.worktreeExecution === undefined) {
      return { available: false, reason: 'Runtime Provider Worktree execution is not wired; shared workspace will be used' }
    }
    const configured = typeof this.deps.worktreeAvailability === 'function'
      ? this.deps.worktreeAvailability()
      : this.deps.worktreeAvailability
    if (configured?.available !== true) {
      return { available: false, reason: configured?.reason?.slice(0, 500) ?? 'Git Graph, provider capabilities, or Git repository preflight is unavailable' }
    }
    return { available: true }
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn)
    return () => { this.listeners.delete(fn) }
  }

  // --- view state -------------------------------------------------------------

  openBoard(): void {
    if (this.boardOpen) return
    // Baseline the selection the board opened against: the board stays open
    // until the user navigates (selection changes), never on mere status
    // updates of the already-selected session.
    this.lastCurrent = this.observeSelection().current
    this.boardOpen = true
    this.notify()
  }

  closeBoard(): void {
    if (!this.boardOpen) return
    this.boardOpen = false
    this.notify()
  }

  toggleBoard(): void {
    if (this.boardOpen) this.closeBoard()
    else this.openBoard()
  }

  openTask(id: string): void {
    if (this.tasks.some(task => task.id === id)) {
      this.selectedTaskId = id
      this.notify()
    }
  }

  closeTask(): void {
    if (this.selectedTaskId === undefined) return
    this.selectedTaskId = undefined
    this.notify()
  }

  // --- task mutations (use-case transitions in core/use-cases) -----------------

  createTask(input: NewTaskInput, enableWorkflowSchedule?: boolean): TaskRecord | undefined {
    const now = this.now()
    const { task, tasks } = applyCreateTask(this.tasks, input, now, this.uuid())
    if (task === undefined) return undefined
    const next = enableWorkflowSchedule !== undefined && task.workflow?.trigger.kind === 'cron'
      ? applySetSchedule(tasks, task.id, { cron: task.workflow.trigger.cron, enabled: enableWorkflowSchedule }, now) : undefined
    if (next && !next.applied) return undefined
    this.tasks = [...(next?.tasks ?? tasks)]
    void this.enqueueWrite(this.tasks, { rebaseOnConflict: true })
    return next ? next.tasks.find(row => row.id === task.id) : task
  }

  /** Keep the trigger and its board schedule in one ledger revision. */
  saveWorkflow(task: TaskRecord, workflow: NonNullable<TaskRecord['workflow']>, enabled: boolean): TaskRecord | undefined {
    if (!this.tasks.includes(task)) return undefined
    const now = this.now()
    const tasks = applyUpdateTask(this.tasks, task.id, { workflow }, now)
    const patch = workflow.trigger.kind === 'cron' ? { cron: workflow.trigger.cron, enabled }
      : task.workflow?.trigger.kind === 'cron' && task.schedule?.enabled ? { enabled: false } : undefined
    const next = patch && applySetSchedule(tasks, task.id, patch, now)
    if (next && !next.applied) return undefined
    this.tasks = [...(next?.tasks ?? tasks)]
    const updated = this.tasks.find(row => row.id === task.id)
    this.persistAndNotify()
    return updated
  }

  updateTask(id: string, patch: Partial<Pick<TaskRecord, 'title' | 'description' | 'prompt' | 'workflow'>>): void {
    this.tasks = [...applyUpdateTask(this.tasks, id, patch, this.now())]
    this.persistAndNotify()
  }

  moveTask(id: string, status: TaskStatus): void {
    this.tasks = this.tasks.map(task => task.id === id ? withStatus(task, status, this.now()) : task)
    this.persistAndNotify()
  }

  saveJournal(task: TaskRecord, journal: NonNullable<TaskRecord['journal']>): boolean {
    if (this.persistence !== 'saved' || !this.tasks.includes(task) || journal.length > 32) return false
    this.tasks = this.tasks.map(row => row === task ? { ...row, journal, updatedAt: this.now() } : row)
    this.persistAndNotify()
    return true
  }

  /** Bind the reviewed workspace and schedule in a single revision-checked write. */
  armRhythm(task: TaskRecord, cron: string, useRunDate = false): boolean {
    const last = task.executions.at(-1)
    if (this.persistence !== 'saved' || !this.tasks.includes(task) || task.schedule || task.workflow
      || task.personalRoutineOwner !== undefined || task.projectId !== undefined || task.isolationMode === 'git-worktree'
      || task.status !== 'done' || !last?.workspaceId || last.workspaceId === 'legacy' || last.workspaceId === 'shared'
      || last.result !== 'succeeded'
      || (task.pinnedWorkspace && task.pinnedWorkspace !== last.workspaceId)) return false
    if (useRunDate) {
      const slot = promptDay(taskExecutionPrompt(task))
      if (!slot || !matchesDay(slot, last.startedAt)) return false
    }
    const next = applySetSchedule(this.tasks, task.id, { enabled: true, cron, misfirePolicy: 'skip' }, this.now())
    if (!next.applied) return false
    this.tasks = next.tasks.map(row => row.id === task.id
      ? { ...row, pinnedWorkspace: last.workspaceId, ...(useRunDate ? { scheduleUsesRunDate: true as const } : {}) } : row)
    this.persistAndNotify()
    return true
  }

  deleteTask(id: string): void {
    const { tasks, selectionCleared } = applyDeleteTask(this.tasks, this.selectedTaskId, id)
    this.tasks = [...tasks]
    if (selectionCleared) this.selectedTaskId = undefined
    this.persistAndNotify()
  }

  // --- scheduling ---------------------------------------------------------------

  /**
   * Update a task's schedule rule. A blank or invalid cron expression is
   * rejected (returns false, state untouched). When the rule ends up enabled
   * the next run instant is computed immediately; a disabled rule carries no
   * next-run instant. Delegates the domain transition to the schedule use case.
   * @param id - the task to schedule.
   * @param patch - fields to change (absent fields keep their current value).
   * @returns true when applied, false when rejected (invalid cron / unknown task).
   */
  setSchedule(id: string, patch: {
    enabled?: boolean
    cron?: string
    timezone?: string
    misfirePolicy?: ScheduleMisfirePolicy
    runningPolicy?: ScheduleRunningPolicy
  }): boolean {
    const { tasks, applied } = applySetSchedule(this.tasks, id, patch, this.now())
    if (!applied) return false
    this.tasks = [...tasks]
    this.persistAndNotify()
    return true
  }

  /**
   * Roll a task's schedule forward (scheduler callback): persist the next due
   * instant and the trigger instant of this run. No-op when the task has no
   * schedule rule (it was deleted mid-tick, for example).
   */
  applyScheduleNextRun(id: string, nextRunAt: number | undefined, lastTriggeredAt: number | undefined): void {
    const next = applyScheduleRollForward(this.tasks, id, nextRunAt, lastTriggeredAt, this.now())
    this.tasks = [...next]
    this.persistAndNotify()
  }

  /**
   * Explicit navigation must also uncover a transcript already selected
   * beneath the board. Keep the board open if the runtime rejects the jump.
   * @param sessionId - the execution session to open.
   */
  openSession(sessionId: string): void {
    this.deps.sessions.open(sessionId)
    this.closeBoard()
  }

  // --- execution ---------------------------------------------------------------

  /**
   * Execute a task for real: move it to 'running', open an execution record,
   * and hand off to the ExecutionService. A second call while the task is
   * already running is ignored.
   */
  async runTask(id: string, canStart?: () => boolean): Promise<boolean> {
    if (this.writeQueue !== undefined) await this.waitForPersistence()
    if (this.disposed || this.persistence !== 'saved' || (canStart !== undefined && !canStart())) return false
    const task = this.tasks.find(candidate => candidate.id === id)
    if (task === undefined || task.personalRoutineOwner !== undefined || task.status === 'running') return false
    const dated = !!canStart && task.scheduleUsesRunDate
    const slot = dated && promptDay(taskExecutionPrompt(task))
    if (dated && (!slot || !task.pinnedWorkspace || !task.schedule?.enabled || task.isolationMode === 'git-worktree')) return false
    const beforeStart = this.tasks
    const { task: started, execution } = startExecution(task, this.now(), this.uuid())
    const due = canStart && task.schedule?.enabled ? task.schedule.nextRunAt : undefined
    if (due !== undefined && due <= execution.startedAt) {
      if (browserClaimForSlot(task, due)) return false
      execution.browserScheduledAt = due
    }
    const next = addTaskRunReference(started, createTaskRunReference({
      runId: execution.runId ?? execution.id,
      workspaceId: execution.workspaceId ?? 'shared',
      startedAt: execution.startedAt,
      resultStatus: 'running',
      runtimeProviderEvidence: { note: 'shared-workspace execution' },
    }))
    this.tasks = this.tasks.map(candidate => candidate.id === id ? next : candidate)
    // A scheduled browser launch is an admission boundary, not a best-effort
    // UI write. Wait until the authoritative store accepts this running
    // record before opening an agent session. If the Host claimed the same
    // task between a stale ownership read and this save, RemoteTaskStoreV3
    // returns a revision conflict and no second agent is started.
    // This page owns the settlement of its own launches: the live watch
    // (ExecutionService.run) settles on the turn boundary, and list
    // reconciliation must not pre-empt it with a session that has not
    // started a turn yet (its list row is idle, not completed).
    this.activeExecutionIds.set(execution.id, canStart ? 'active' : 'opening')
    if (!await this.persistExecutionStart(beforeStart, execution.browserScheduledAt !== undefined) || this.disposed) {
      this.activeExecutionIds.delete(execution.id)
      return false
    }
    // Session creation and persistence can outlive a schedule edit. Recheck the original
    // authorization on both sides of the asynchronous session acknowledgement.
    const stillAuthorized = () => {
      if (!canStart) return true
      const current = this.tasks.find(candidate => candidate.id === id)
      return canStart() && current?.prompt === task.prompt && current.title === task.title
        && current.pinnedWorkspace === task.pinnedWorkspace && current.projectId === task.projectId
        && current.scheduleUsesRunDate === task.scheduleUsesRunDate
    }
    const observe = (event: ExecutionEvent) => this.handleExecutionEvent(event, stillAuthorized)
    const runShared = (input: TaskRecord) => this.deps.exec.run(input, execution, observe, this.lifetime.signal,
      () => { this.activeExecutionIds.set(execution.id, 'active') })
    const worktree = this.deps.worktreeExecution
    if (task.isolationMode === 'git-worktree' && worktree !== undefined) {
      this.activeExecutionIds.set(execution.id, 'active')
      let result
      try {
        result = await worktree.runTask(next, execution, worktree.resolveProject?.(task), observe)
      } catch (error) {
        this.activeExecutionIds.delete(execution.id)
        throw error
      }
      if (this.disposed) return true
      if (result.mode === 'shared-workspace-fallback') {
        this.annotateRunFallback(execution.id, result.fallbackReason ?? 'Worktree execution unavailable; shared workspace used', result.capabilityEvidence)
        if (!canStart) this.activeExecutionIds.set(execution.id, 'opening')
        await runShared(this.tasks.find(candidate => candidate.id === id) ?? next)
      } else if (result.mode === 'blocked') {
        if (result.run !== undefined) this.attachRunResult(execution.id, result.run)
        else this.annotateRunFallback(execution.id, result.fallbackReason ?? 'Worktree execution blocked', result.capabilityEvidence)
        this.handleExecutionEvent({ kind: 'settled', taskId: id, executionId: execution.id,
          outcome: result.resultStatus === 'cancelled' ? 'cancelled' : 'failed', error: result.fallbackReason ?? 'Worktree execution blocked' })
      } else if (result.run !== undefined) {
        this.attachRunResult(execution.id, result.run)
      }
    } else {
      if (task.isolationMode === 'git-worktree') this.annotateRunFallback(execution.id, 'Worktree capability is not wired in this Runtime Provider; shared workspace used')
      // The execution driver hashes the resolved text. Keep the approved template unchanged in the ledger.
      const input = slot ? { ...next, prompt: renderRunDate(slot, execution.startedAt) }
        : this.tasks.find(candidate => candidate.id === id) ?? next
      await runShared(input)
    }
    return true
  }

  /** Resolve an opaque Run deep link back to its task/Evidence review view. */
  openRun(runId: string): void {
    const task = this.tasks.find(candidate => (candidate.runs ?? []).some(run => run.runId === runId))
    if (task === undefined) return
    this.boardOpen = true
    this.selectedTaskId = task.id
    this.notify()
  }

  /** Start the next attempt only if its running record can be persisted. */
  async rerunTask(id: string): Promise<void> {
    await this.runTask(id)
  }

  private handleExecutionEvent(event: ExecutionEvent, stillAuthorized?: () => boolean): Promise<ExecutionAdmission> | undefined {
    if (event.kind === 'started') {
      const current = (tasks: TaskRecord[]) => {
        const execution = tasks.find(task => task.id === event.taskId && task.status === 'running')?.executions.at(-1)
        return isRunningExecution(execution) && execution.id === event.executionId ? execution : undefined
      }
      if (this.disposed || current(this.tasks) === undefined || stillAuthorized?.() === false) return Promise.resolve('superseded')
      const now = this.now()
      this.tasks = this.tasks.map(task => task.id === event.taskId
        ? attachExecutionSession(attachRunSession(task, event.executionId, event.sessionId, event.workspaceId, now), event, now)
        : task)
      return this.enqueueWrite(this.tasks).then(saved => {
        if (this.disposed || current(this.tasks)?.sessionId !== event.sessionId || stillAuthorized?.() === false) return 'superseded'
        return saved && current(this.savedTasks)?.sessionId === event.sessionId
      })
    }
    this.activeExecutionIds.delete(event.executionId)
    if (this.disposed) return
    const task = this.tasks.find(candidate => candidate.id === event.taskId)
    if (task === undefined) return
    const settlement = this.stageTaskSettlement(task, event)
    if (settlement === undefined) return
    this.persistSettlement()
    if (settlement.separateEvidence !== undefined) void this.persistSharedEvidence(task.id, settlement.separateEvidence)
    this.notifyExecutionSettled(settlement.task, event)
  }

  private stageTaskSettlement(task: TaskRecord, event: SettledExecutionEvent): { task: TaskRecord; separateEvidence?: Evidence } | undefined {
    let settled = settleTaskRun(task, event, this.now())
    if (settled === task) return undefined
    let evidence: Evidence | undefined
    try { evidence = this.collectSharedEvidence(settled, event) }
    catch (error) { console.error('[dsh-task-board] shared execution evidence could not be collected', error) }
    const sameLedger = this.deps.store.saveWithEvidence !== undefined && Object.is(this.deps.store, this.deps.evidenceStore)
    if (evidence !== undefined && sameLedger) {
      this.sharedEvidenceDrafts.set(evidence.evidenceId, { taskId: settled.id, evidence })
      settled = linkSharedEvidence(settled, evidence)
    }
    this.tasks = this.tasks.map(candidate => candidate.id === event.taskId ? settled : candidate)
    return { task: settled, ...(evidence !== undefined && !sameLedger ? { separateEvidence: evidence } : {}) }
  }

  // --- internals ---------------------------------------------------------------

  /** Reconcile running tasks and close the board when the user navigates. */
  private onSessionsChanged(): void {
    // Background/leftover executions settle through the session list (their
    // conversation snapshots stay cold until opened). Coalesce the burst of
    // list notifications into one reconcile pass instead of fanning out a
    // history read per notification; see scheduleReconcile.
    this.scheduleReconcile()
    if (!this.boardOpen && this.initialSelectionSeen) return
    const { current, restored } = this.observeSelection()
    if (this.boardOpen && current !== this.lastCurrent && !restored) this.closeBoard()
    this.lastCurrent = current
  }

  // RC2 can restore mainView after a user has already opened the board.
  // Only the first selection from the original catalog can be a restore.
  // Explicit sidebar navigation also closes the board at the click boundary.
  private initialIds: readonly string[] | undefined
  private initialSelectionSeen = false

  private observeSelection(): { current: string | undefined; restored: boolean } {
    const { current, readyIds } = this.deps.sessions.list.getSnapshot()
    if (this.initialSelectionSeen) return { current, restored: false }
    this.initialIds ??= readyIds
    if (current === undefined) return { current, restored: false }
    const restored = this.initialIds?.includes(current) === true
    this.initialIds = undefined
    this.initialSelectionSeen = true
    return { current, restored }
  }

  private lastCurrent: string | undefined = undefined

  /** Execution ids launched on this page; they settle via their live watch, never list reconciliation. */
  private readonly activeExecutionIds = new Map<string, 'opening' | 'active'>()

  /** Debounce timer for {@link reconcileRunningTasks}. */
  private reconcileTimer: ReturnType<typeof setTimeout> | undefined = undefined
  /** One wakeup for any interrupted scheduled starts, never a background polling loop. */
  private claimTimer: ReturnType<typeof setTimeout> | undefined

  /** Whether a reconcile pass is underway (single-flight guard). */
  private reconcileInFlight = false
  private reconcileExternalClaim = false

  /** An idle sibling may receive a claim after startup and never see a session-list event. */
  private watchExternalClaims(tasks: TaskRecord[]): void {
    if (this.disposed || !tasks.some(task => {
      const run = task.executions.at(-1)
      return task.status === 'running' && run?.browserScheduledAt !== undefined
        && !this.activeExecutionIds.has(run.id)
    })) return
    if (this.reconcileInFlight) this.reconcileExternalClaim = true
    else this.scheduleReconcile()
  }

  /**
   * Debounce + single-flight trigger for the running-task reconciliation.
   * Session-list notifications arrive in bursts (one per session status
   * change); both guards together keep a burst from reading the history API
   * once per running task.
   */
  private scheduleReconcile(): void {
    if (this.reconcileTimer !== undefined) return
    this.reconcileTimer = setTimeout(() => {
      this.reconcileTimer = undefined
      void this.reconcileRunningTasks()
    }, this.deps.reconcileDebounceMs ?? 350)
  }

  /** Settle tasks left 'running' whose sessions already finished. */
  private async reconcileRunningTasks(): Promise<void> {
    if (this.disposed) return
    if (this.reconcileInFlight) {
      this.watchExternalClaims(this.tasks)
      return
    }
    this.reconcileInFlight = true
    try {
      type Settled = Extract<ExecutionEvent, { kind: 'settled' }>
      const events: Array<{ taskId: string; event: Settled; sessionId?: string }> = []
      let nextCheck = Infinity
      for (const task of this.tasks) {
        if (this.disposed) return
        if (task.status !== 'running' || task.personalRoutineOwner !== undefined) continue
        const execution = task.executions[task.executions.length - 1]
        // Runs launched on this page settle through their live watch (turn
        // boundary); reconciliation exists for background/leftover runs.
        if (execution !== undefined && this.activeExecutionIds.has(execution.id)) continue
        let checkInterruptedStart = false
        if (execution?.browserScheduledAt !== undefined
          && !execution.hostDispatchId && isRunningExecution(execution)) {
          // A sibling may still be opening the session. After a grace period,
          // recover as a visible failure, never by resending the model request.
          const remaining = execution.startedAt + 120_000 - this.now()
          if (remaining > 0) nextCheck = Math.min(nextCheck, Math.max(remaining, 5_000), 120_000)
          else checkInterruptedStart = true
          if (!execution.sessionId) {
            if (checkInterruptedStart) events.push({ taskId: task.id, event: { kind: 'settled', taskId: task.id,
              executionId: execution.id, outcome: 'failed', error: BROWSER_START_INTERRUPTED } })
            continue
          }
        }
        const runId = execution?.runId ?? execution?.id
        const run = runId === undefined ? undefined : task.runs?.find(candidate => candidate.runId === runId)
        const worktree = this.deps.worktreeExecution
        if (execution !== undefined && run?.worktreeId !== undefined && worktree?.reconcileTask !== undefined) {
          this.activeExecutionIds.set(execution.id, 'active')
          void worktree.reconcileTask(task, execution, worktree.resolveProject?.(task)).then((result) => {
            if (this.disposed) return
            if (result === undefined) {
              this.activeExecutionIds.delete(execution.id)
              return
            }
            this.attachRunResult(execution.id, result.run)
            const status = result.resultStatus ?? result.run.resultStatus
            const outcome = status === 'cancelled' ? 'cancelled' : status === 'failed' ? 'failed' : 'succeeded'
            this.handleExecutionEvent({
              kind: 'settled',
              taskId: task.id,
              executionId: execution.id,
              outcome,
              ...(result.fallbackReason === undefined ? {} : { error: result.fallbackReason }),
            })
          }).catch((error) => {
            if (this.disposed) return
            const reason = error instanceof Error ? error.message : String(error)
            this.annotateRunFallback(execution.id, `Worktree reconciliation failed: ${reason}`)
            this.handleExecutionEvent({ kind: 'settled', taskId: task.id, executionId: execution.id, outcome: 'failed', error: reason })
          }).finally(() => {
            this.activeExecutionIds.delete(execution.id)
          })
          continue
        }
        const event = await this.deps.exec.reconcile(task, checkInterruptedStart, this.lifetime.signal)
        if (event !== undefined && event.kind === 'settled') events.push({ taskId: task.id, event, sessionId: execution?.sessionId })
      }
      if (this.disposed) return
      if (this.claimTimer !== undefined) clearTimeout(this.claimTimer)
      this.claimTimer = Number.isFinite(nextCheck) ? setTimeout(() => {
        this.claimTimer = undefined
        void this.reconcileRunningTasks()
      }, nextCheck) : undefined
      if (events.length === 0) return
      let changed = false
      for (const { taskId, event, sessionId } of events) {
        // The reconcile call above awaited: a sibling tab may have rewritten
        // the ledger (storage event reload) meanwhile. Re-read the freshest
        // record now so the stale task captured before the await can never
        // overwrite fields the sibling wrote.
        const task = this.tasks.find(candidate => candidate.id === taskId)
        if (task === undefined) continue
        if (task.status !== 'running') continue
        const latest = task.executions.at(-1)
        if (latest?.browserScheduledAt !== undefined && (this.activeExecutionIds.has(latest.id) || latest.sessionId !== sessionId)) continue
        const settlement = this.stageTaskSettlement(task, event)
        if (settlement === undefined) continue
        if (settlement.separateEvidence !== undefined) void this.persistSharedEvidence(task.id, settlement.separateEvidence)
        this.notifyExecutionSettled(task, event)
        changed = true
      }
      if (changed) this.persistSettlement()
    } finally {
      this.reconcileInFlight = false
      if (this.reconcileExternalClaim && !this.disposed) {
        this.reconcileExternalClaim = false
        this.scheduleReconcile()
      }
    }
  }

  private persistAndNotify(): void { void this.enqueueWrite(this.tasks) }

  private persistSettlement(): void {
    // Only a standalone terminal observation may retry once. Never retry a
    // failed user edit, execution admission or session binding in the background.
    void this.enqueueWrite(this.tasks, { rebaseOnConflict: this.persistence === 'saved' })
  }

  /** A failed external read must not expose a stale row as a fresh review. */
  reviewUnavailable(): boolean {
    return this.disposed || this.externalReadFailed
  }

  /** Join the native read queue. Only a new user demand may retry a failed
   * GET. Never clear, save or replace an unsaved local candidate here. */
  refreshForReview(): Promise<void> | undefined {
    if (this.disposed || this.persistence !== 'saved' || this.writesInFlight > 0 || this.draftBase) return
    if (!this.externalRead && this.externalReadFailed) this.requestExternalReload()
    return this.externalRead
  }

  /** A reviewed external edit must not be rebased onto an unseen task selection. */
  canApplyReviewedEdit(): boolean {
    return !this.disposed && this.persistence === 'saved' && !this.externalReadFailed
      && this.externalRead === undefined && this.writesInFlight === 0
  }

  /** Wait for queued mutations; never launch an agent from an unsaved draft. */
  async waitForPersistence(): Promise<boolean> {
    while (this.writeQueue !== undefined) await this.writeQueue
    return this.persistence === 'saved'
  }

  get needsLedgerLoad(): boolean {
    return this.externalReadFailed && this.draftBase === undefined
  }

  /** Retry only the local differences, preserving unrelated Host/SSE updates. */
  async retryPersistence(): Promise<boolean> {
    if (this.persistence === 'saving') return false
    if (this.needsLedgerLoad) return this.reloadSavedTasks()
    return this.enqueueWrite(this.tasks, { reload: true })
  }

  /** Explicitly discard a draft, only after a fresh authoritative read succeeds. */
  reloadSavedTasks(): Promise<boolean> {
    if (this.persistence === 'saving') return Promise.resolve(false)
    const initialRead = this.needsLedgerLoad
    const version = ++this.writeVersion
    this.persistence = 'saving'
    this.writesInFlight++
    this.notify()
    const result = Promise.resolve(this.externalRead).then(() => this.loadSavedTasks()).then(tasks => {
      this.savedTasks = tasks
      this.externalReadFailed = false
      if (version !== this.writeVersion || this.disposed) return false
      this.persistence = 'saved'
      this.draftBase = undefined
      this.sharedEvidenceDrafts.clear()
      this.applyExternalSnapshot(tasks)
      if (initialRead) {
        void this.loadEvidence()
        void this.reconcileRunningTasks()
      }
      return true
    }, () => {
      if (version === this.writeVersion) { this.persistence = 'error'; this.notify() }
      return false
    }).finally(() => { this.writesInFlight-- })
    this.trackWrite(result)
    return result
  }

  private enqueueWrite(candidate: TaskRecord[], {
    reload = false, onFailure, rebaseOnConflict = false,
  }: { reload?: boolean; onFailure?: () => void; rebaseOnConflict?: boolean } = {}): Promise<boolean> {
    const version = ++this.writeVersion
    const base = this.draftBase ?? this.savedTasks
    this.draftBase ??= this.savedTasks
    this.persistence = 'saving'
    this.writesInFlight++
    const settle = (ok: boolean, tasks?: TaskRecord[], error?: unknown): boolean => {
      this.writesInFlight--
      if (ok && tasks !== undefined) {
        this.savedTasks = tasks
        // Later queued candidates were edited from this local view, before
        // unseen Host fields were merged. Do not misread those absent Host
        // fields in the next candidate as intentional local deletions.
        this.draftBase = version === this.writeVersion ? undefined : this.removeRejectedAdmissions(candidate)
      }
      if (!ok && error instanceof TaskLedgerV3ConflictError && error.current !== undefined) {
        // The 409 supplies a verified ledger even when a competing edit keeps
        // the visible draft unsaved. Review still needs its committed run.
        this.savedTasks = error.current.tasks
        if (Object.is(this.deps.store, this.deps.evidenceStore)) this.evidences = error.current.evidences
      }
      if (!ok) onFailure?.()
      if (version === this.writeVersion && !this.disposed) {
        this.persistence = ok ? 'saved' : error instanceof TaskDraftConflictError || (error instanceof Error && error.name === 'TaskLedgerV3ConflictError') ? 'conflict' : 'error'
        if (ok && tasks !== undefined) {
          this.tasks = tasks
          this.sharedEvidenceDrafts.clear()
        }
        this.notify()
      }
      return ok
    }
    const reloadAndSave = (): Promise<boolean> => Promise.resolve().then(() => this.loadSavedTasks()).then(tasks => {
      this.savedTasks = tasks
      this.externalReadFailed = false
      return save(false)
    }, error => settle(false, undefined, error))
    const save = (canRebase: boolean, receipts?: readonly Evidence[]): boolean | Promise<boolean> => {
      const handleFailure = (error: unknown): boolean | Promise<boolean> => {
        if (canRebase && !this.disposed && error instanceof TaskLedgerV3ConflictError && error.current !== undefined) {
          // A creation or settlement can follow unrelated Host edits. The
          // three-way merge still refuses competing edits before any retry.
          return reloadAndSave()
        }
        return settle(false, undefined, error)
      }
      try {
        if (this.externalReadFailed) throw new Error('task ledger reload failed')
        const store = this.deps.evidenceStore
        if (!receipts && this.sharedEvidenceDrafts.size && store?.list && Object.is(store, this.deps.store)
          && this.savedTasks.some(task => this.sharedEvidenceDrafts.has(task.runs?.at(-1)?.evidenceId ?? ''))) {
          // A sibling may already have recorded this turn/end. Check the
          // atomic receipt even when both observations share a millisecond.
          return Promise.resolve(store.list()).then(
            saved => this.disposed ? settle(false) : save(canRebase, saved), handleFailure)
        }
        // A prior local write may have been acknowledged while this edit was
        // queued. Advance its ancestor too, including an intentional undo.
        const local = this.removeRejectedAdmissions(candidate)
        const draft = receipts ? this.alignRecordedSettlements(local, receipts) : local
        const tasks = rebaseTaskDraft(this.draftBase ?? base, draft, this.savedTasks)
        if (receipts) {
          this.evidences = [...receipts]
          if (sameTaskValue(tasks, this.savedTasks)) return settle(true, this.savedTasks)
        }
        const evidence = this.evidenceForSave(tasks)
        if (evidence.length !== 0 && this.deps.store.saveWithEvidence !== undefined) {
          return this.deps.store.saveWithEvidence(tasks, evidence).then(saved => {
            this.rememberEvidence(saved)
            for (const item of evidence) this.sharedEvidenceDrafts.delete(item.evidenceId)
            return settle(true, tasks)
          }, handleFailure)
        }
        const result = this.saveTasks(tasks)
        return isPromise(result) ? result.then(() => settle(true, tasks), handleFailure) : settle(true, tasks)
      } catch (error) { return handleFailure(error) }
    }
    const operation = (): boolean | Promise<boolean> => reload ? reloadAndSave() : save(rebaseOnConflict)
    // A Host read advances both its tasks and the transport revision. Compute
    // the merge only after that pair has reached the controller.
    const predecessor = this.writeQueue ?? this.externalRead
    const result = predecessor === undefined ? operation() : predecessor.then(operation)
    if (isPromise(result)) {
      this.trackWrite(result)
      this.notify()
      return result
    }
    if (this.externalRequested) this.requestExternalReload()
    return Promise.resolve(result)
  }

  private trackWrite(result: Promise<boolean>): void {
    const queued = result.then(() => {})
    this.writeQueue = queued
    void queued.then(() => {
      if (this.writeQueue === queued) this.writeQueue = undefined
      if (this.writesInFlight === 0) {
        this.rejectedAdmissions.clear()
        if (this.externalRequested) this.requestExternalReload()
      }
    })
  }

  /** Later queued edits must never re-create an execution whose admission failed. */
  private removeRejectedAdmissions(tasks: TaskRecord[]): TaskRecord[] {
    if (this.rejectedAdmissions.size === 0) return tasks
    return tasks.map(task => {
      const rejected = task.executions.find(execution => this.rejectedAdmissions.has(execution.id))
      if (rejected === undefined) return task
      const executions = task.executions.filter(execution => !this.rejectedAdmissions.has(execution.id))
      const runs = task.runs?.filter(run => !this.rejectedAdmissions.has(run.runId))
      const status = task.status === 'running' ? this.rejectedAdmissions.get(rejected.id)! : task.status
      return { ...task, executions, ...(runs === undefined ? {} : { runs }), status }
    })
  }

  private requestExternalReload(): void {
    this.externalRequested = true
    if (this.disposed || this.writesInFlight > 0 || this.persistence !== 'saved' || this.externalRead !== undefined) return
    this.externalRequested = false
    const readVersion = ++this.externalReadVersion
    const writeVersion = this.writeVersion
    const apply = (tasks: TaskRecord[]): void => {
      if (this.disposed || readVersion !== this.externalReadVersion) return
      this.savedTasks = tasks
      this.externalReadFailed = false
      if (writeVersion !== this.writeVersion || this.writesInFlight > 0 || this.persistence !== 'saved') {
        // Keep the local draft visible. The queued write rebases it on this
        // exact saved snapshot before the store can use the new revision.
        return
      }
      this.applyExternalSnapshot(tasks)
    }
    const failed = () => {
      if (this.disposed || readVersion !== this.externalReadVersion) return
      this.externalRequested = true
      if (this.externalReadFailed) return
      this.externalReadFailed = true
      // Invalidate open previews once. An offline Host must not start a retry loop.
      this.notify()
    }
    try {
      const result = this.loadSavedTasks()
      if (isPromise(result)) {
        let loaded = false
        const read = result.then(tasks => { loaded = true; apply(tasks) }, failed)
        this.externalRead = read
        void read.then(() => {
          if (this.externalRead === read) this.externalRead = undefined
          // A failed GET waits for another SSE or an explicit retry; it must
          // never create an unbounded retry loop while the Host is offline.
          if (loaded && this.externalRequested) this.requestExternalReload()
        })
      } else apply(result)
    } catch { failed() }
  }

  private loadSavedTasks(): TaskRecord[] | Promise<TaskRecord[]> {
    return this.deps.store.loadChecked !== undefined ? this.deps.store.loadChecked() : this.deps.store.load()
  }

  private saveTasks(tasks: readonly TaskRecord[]): void | Promise<void> {
    const { store } = this.deps
    return store.saveChecked !== undefined ? store.saveChecked(tasks) : store.save(tasks)
  }

  /** Apply a Host/SSE reload without writing it back to the authoritative store. */
  private applyExternalSnapshot(next: TaskRecord[]): void {
    const previous = this.tasks
    this.tasks = next
    this.watchExternalClaims(next)
    for (const settlement of externalHostScheduledSettlements(previous, next)) {
      const key = `${settlement.task.id}\u0000${settlement.event.executionId}`
      if (this.externallyNotifiedHostSettlements.has(key)) continue
      this.externallyNotifiedHostSettlements.add(key)
      this.notifyExecutionSettled(settlement.task, settlement.event)
    }
    this.notify()
  }

  /**
   * Commit an execution start before any provider side effect. On conflict or
   * I/O failure, reload the authoritative task list and leave the task
   * unlaunched so the caller can retry through the current scheduler owner.
   */
  private async persistExecutionStart(previousTasks: TaskRecord[], browserClaim: boolean): Promise<boolean> {
    const previousIds = new Set(previousTasks.flatMap(task => task.executions.map(execution => execution.id)))
    const newExecutions = this.tasks.flatMap(task => task.executions.filter(execution => !previousIds.has(execution.id)).map(execution => ({ id: execution.id, status: previousTasks.find(previous => previous.id === task.id)?.status ?? 'todo' as TaskStatus })))
    const attempt = this.enqueueWrite(this.tasks, {
      onFailure: () => {
        for (const execution of newExecutions) this.rejectedAdmissions.set(execution.id, execution.status)
        this.tasks = this.removeRejectedAdmissions(this.tasks)
      },
    })
    const version = this.writeVersion
    try {
      if (!await attempt) throw new Error('task execution admission was not saved')
      return true
    } catch (error) {
      console.error('[dsh-task-board] execution admission write failed', error)
      if (version !== this.writeVersion) return false
      try {
        const loaded = this.loadSavedTasks()
        const tasks = isPromise(loaded) ? await loaded : loaded
        if (version !== this.writeVersion) return false
        this.tasks = tasks
        this.savedTasks = tasks
        this.watchExternalClaims(tasks)
        this.externalReadFailed = false
        this.draftBase = undefined
        // A sibling may have claimed this slot first. The failed admission
        // was discarded and the authoritative reload above has no local edits.
        if (browserClaim && this.persistence === 'conflict') {
          this.persistence = 'saved'
          if (this.externalRequested) this.requestExternalReload()
        }
      } catch (reloadError) {
        console.error('[dsh-task-board] execution admission reload failed', reloadError)
        if (version === this.writeVersion) this.tasks = previousTasks
      }
      this.notify()
      return false
    }
  }

  private notifyExecutionSettled(
    task: TaskRecord,
    event: Extract<ExecutionEvent, { kind: 'settled' }>,
  ): void {
    void Promise.resolve(this.deps.onExecutionSettled?.({
      taskId: task.id,
      title: task.title,
      executionId: event.executionId,
      outcome: event.outcome,
      ...(event.error === undefined ? {} : { error: event.error }),
    })).catch((error) => {
      console.error('[dsh-task-board] execution notification failed', error)
    })
  }

  private async loadEvidence(): Promise<void> {
    const store = this.deps.evidenceStore
    if (store?.list === undefined) return
    try {
      this.evidences = await store.list()
      this.notify()
    } catch (error) {
      console.error('[dsh-task-board] evidence load failed', error)
    }
  }

  private async refreshEvidence(evidenceId: string): Promise<void> {
    const store = this.deps.evidenceStore
    if (store === undefined) return
    try {
      const evidence = await store.get(evidenceId)
      if (evidence === undefined) return
      this.evidences = [...this.evidences.filter(candidate => candidate.evidenceId !== evidenceId), evidence]
      this.notify()
    } catch (error) {
      console.error('[dsh-task-board] evidence refresh failed', error)
    }
  }

  /** Keep the TaskRun reference in lockstep with the reviewed Evidence. */
  private applyReviewResult(evidenceId: string, result: ReviewResult | undefined): void {
    if (result?.ok !== true) return
    let changed = false
    this.tasks = this.tasks.map(task => {
      let taskChanged = false
      const runs = (task.runs ?? []).map((run) => {
        if (run.evidenceId !== evidenceId || run.resultStatus === result.status) return run
        changed = true
        taskChanged = true
        return { ...run, resultStatus: result.status }
      })
      return taskChanged ? { ...task, runs, updatedAt: this.now() } : task
    })
    if (changed) this.persistAndNotify()
  }

  /**
   * The Host's first terminal timestamp wins only for the very same observed
   * execution, run and Evidence. All other fields still go through the normal
   * three-way merge, including queued user edits and competing outcomes.
   */
  private alignRecordedSettlements(tasks: TaskRecord[], receipts: readonly Evidence[]): TaskRecord[] {
    return tasks.map(task => {
      const execution = task.executions.at(-1)
      if (!execution?.sessionId || !execution.result || execution.finishedAt === undefined) return task
      const runId = execution.runId ?? execution.id
      const run = task.runs?.find(item => item.runId === runId)
      const pending = run?.evidenceId && this.sharedEvidenceDrafts.get(run.evidenceId)
      if (!pending || pending.taskId !== task.id || pending.evidence.finishedAt !== execution.finishedAt) return task
      const saved = this.savedTasks.find(item => item.id === task.id)
      const observed = saved?.executions.at(-1)
      const finishedAt = observed?.finishedAt
      if (!saved || observed?.id !== execution.id || finishedAt === undefined) return task
      const receipt = receipts.find(item => item.evidenceId === pending.evidence.evidenceId)
      const executions = task.executions.map(item => item === execution ? { ...item, finishedAt, endedAt: finishedAt } : item)
      const runs = task.runs?.map(item => item === run ? { ...item, finishedAt } : item)
      if (execution.endedAt !== execution.finishedAt || run?.finishedAt !== execution.finishedAt
        || !sameTaskValue({ ...pending.evidence, finishedAt }, receipt)
        || !sameTaskValue(executions, saved.executions) || !sameTaskValue(runs, saved.runs)) {
        throw new TaskDraftConflictError()
      }
      return {
        ...task, executions, runs,
        updatedAt: task.updatedAt === execution.finishedAt ? saved.updatedAt : task.updatedAt,
      }
    })
  }

  private evidenceForSave(tasks: readonly TaskRecord[]): Evidence[] {
    const toSave: Evidence[] = []
    for (const { taskId, evidence } of this.sharedEvidenceDrafts.values()) {
      const task = tasks.find(candidate => candidate.id === taskId)
      if (task?.executions.some(execution => (execution.runId ?? execution.id) === evidence.runId
        && execution.sessionId === evidence.sessionId
        && execution.result !== undefined
        && (execution.result === 'succeeded' ? 'awaiting-review' : execution.result) === evidence.resultStatus
        && (execution.finishedAt ?? execution.endedAt) === evidence.finishedAt)) toSave.push(evidence)
    }
    return toSave
  }

  private rememberEvidence(evidence: readonly Evidence[]): void {
    const replacing = new Set(evidence.map(item => item.evidenceId))
    this.evidences = [...this.evidences.filter(item => !replacing.has(item.evidenceId)), ...evidence]
  }

  /** Shared-workspace runs have no Git diff, but still receive bounded Evidence. */
  private collectSharedEvidence(task: TaskRecord, event: SettledExecutionEvent): Evidence | undefined {
    if (this.deps.evidenceStore === undefined) return undefined
    const execution = task.executions.find(candidate => candidate.id === event.executionId)
    if (execution === undefined) return undefined
    const runId = execution.runId ?? execution.id
    const run = task.runs?.find(candidate => candidate.runId === runId)
    if (run?.evidenceId !== undefined || run?.worktreeId !== undefined) return undefined
    // A real worktree driver writes its own Git-backed Evidence before the
    // controller attaches the completed run.  Skip the compact event here so
    // it cannot be overwritten by an unavailable shared-workspace summary.
    if (task.isolationMode === 'git-worktree' && this.deps.worktreeExecution !== undefined && run?.fallbackReason === undefined) return undefined
    return collectEvidence({
      evidenceId: `ev-${runId}`,
      runId,
      ...(execution.sessionId === undefined ? {} : { sessionId: execution.sessionId }),
      ...(task.projectId === undefined ? {} : { projectId: task.projectId }),
      workspaceId: execution.workspaceId ?? run?.workspaceId ?? 'shared',
      startedAt: execution.startedAt,
      finishedAt: execution.finishedAt ?? execution.endedAt ?? this.now(),
      resultStatus: event.outcome === 'succeeded' ? 'awaiting-review' : event.outcome,
      status: { clean: true, dirty: false },
      runtimeProviderEvidence: run?.runtimeProviderEvidence ?? { note: 'shared-workspace execution' },
    })
  }

  private async persistSharedEvidence(taskId: string, evidence: Evidence): Promise<void> {
    const store = this.deps.evidenceStore
    if (store === undefined) return
    try {
      await store.put(evidence)
      this.rememberEvidence([evidence])
      this.tasks = this.tasks.map(candidate => candidate.id === taskId ? linkSharedEvidence(candidate, evidence) : candidate)
      this.persistAndNotify()
    } catch (error) {
      console.error('[dsh-task-board] shared execution evidence write failed', error)
    }
  }

  private annotateRunFallback(executionId: string, reason: string, capabilityEvidence?: unknown): void {
    this.tasks = this.tasks.map(task => ({
      ...task,
      runs: (task.runs ?? []).map(run => run.runId === executionId
        ? { ...run, fallbackReason: reason, runtimeProviderEvidence: capabilityEvidence && typeof capabilityEvidence === 'object' ? { ...run.runtimeProviderEvidence, ...(capabilityEvidence as Record<string, unknown>) } : { ...run.runtimeProviderEvidence, note: reason } }
        : run),
    }))
    this.persistAndNotify()
  }

  private attachRunResult(executionId: string, result: TaskRunReference): void {
    this.tasks = this.tasks.map(task => ({
      ...task,
      runs: (task.runs ?? []).map(run => run.runId === executionId
        ? { ...run, ...result }
        : run),
    }))
    this.persistAndNotify()
  }

  private notify(): void {
    for (const fn of [...this.listeners]) fn()
  }
}

function linkSharedEvidence(task: TaskRecord, evidence: Evidence): TaskRecord {
  return {
    ...task,
    runs: (task.runs ?? []).map(run => run.runId === evidence.runId ? { ...run, evidenceId: evidence.evidenceId } : run),
  }
}

/** Persist the session and any prompt identity bound to the execution. */
function attachExecutionSession(
  task: TaskRecord,
  { executionId, sessionId, workspaceId, turnBoundary, promptDigest }: Extract<ExecutionEvent, { kind: 'started' }>,
  now: number,
): TaskRecord {
  return {
    ...task,
    updatedAt: now,
    executions: task.executions.map(execution =>
      execution.id === executionId ? {
        ...execution, sessionId, workspaceId,
        ...(turnBoundary === undefined ? {} : { turnBoundary }),
        ...(promptDigest === undefined ? {} : { promptDigest }),
      } : execution),
  }
}

function addTaskRunReference(task: TaskRecord, run: TaskRunReference): TaskRecord {
  return { ...task, runs: [...(task.runs ?? []), run] }
}

function attachRunSession(
  task: TaskRecord,
  executionId: string,
  sessionId: string,
  workspaceId: string | undefined,
  now: number,
): TaskRecord {
  const runId = executionId
  return {
    ...task,
    runs: (task.runs ?? []).map(run => run.runId === runId
      ? { ...run, sessionId, ...(workspaceId === undefined ? {} : { workspaceId }) }
      : run),
    updatedAt: now,
  }
}

function settleTaskRun(task: TaskRecord, event: SettledExecutionEvent, now: number): TaskRecord {
  const execution = task.executions.at(-1)
  if (!isRunningExecution(execution) || execution.id !== event.executionId) return task
  const { executionId, outcome, error } = event
  const settled = settleExecution(task, executionId, outcome, now, error)
  const resultStatus: TaskRunReference['resultStatus'] = outcome === 'succeeded' ? 'awaiting-review' : outcome
  return {
    ...settled,
    ...(settled.pinnedWorkspace && settled.schedule?.enabled && outcome !== 'succeeded'
      ? { schedule: { ...settled.schedule, enabled: false, nextRunAt: undefined } } : {}),
    runs: (settled.runs ?? []).map(run => run.runId === executionId
      ? {
        ...run,
        finishedAt: now,
        resultStatus,
        ...(error === undefined ? {} : { fallbackReason: error }),
      }
      : run),
  }
}
