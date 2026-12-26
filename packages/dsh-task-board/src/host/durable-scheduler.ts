/**
 * Durable Host scheduler for Task Board v3.
 *
 * The Host owns claiming and advancing a cron slot. A provider-owned runner
 * receives the already-persisted TaskRun and may use the existing session or
 * Worktree execution path; this module never opens a second execution model.
 * If no runner capability is supplied, it reports a client fallback instead
 * of claiming slots and starving the legacy browser scheduler.
 */

import { randomUUID } from 'node:crypto'
import { createTaskRunReference, type Evidence, type Project, type RuntimeProviderEvidence, type TaskRunReference } from '../core/runs.ts'
import { advanceDueSlot, defaultTimeZone, isValidTimeZone, nextRunAtMsInTimeZone } from '../core/schedule.ts'
import {
  canHostSchedulerOwnTask,
  isHostSchedulerActive,
  isHostSchedulerTaskOwnership,
  MAX_HOST_SCHEDULER_OWNED_TASK_IDS,
  scheduledTaskProject,
  type HostSchedulerStatus,
  type HostSchedulerTaskOwnership,
} from '../core/scheduler-authority.ts'
import { browserClaimForSlot, settleExecution, startExecution, withSchedule, type ExecutionRecord, type ScheduleFailure, type ScheduleLease, type TaskRecord } from '../core/tasks.ts'
import type { TaskExecutionOutcome } from '../core/task-scheduler-contract.ts'
import type { TaskLedgerDocumentV3 } from '../core/store-v3.ts'
import type { ScheduledGrowthReceipt, ScheduledGrowthScope } from './scheduled-growth-sqlite.ts'
import type { HostTaskStoreV3 } from './v3-file-store.ts'

export {
  canHostSchedulerOwnTask,
  isHostSchedulerActive,
  type HostSchedulerMode,
  type HostSchedulerStatus,
  type HostSchedulerTaskOwnership,
} from '../core/scheduler-authority.ts'

/** A fakeable timer face; tests never need wall-clock waits. */
export interface HostSchedulerTimers {
  setInterval(callback: () => void, ms: number): unknown
  clearInterval(handle: unknown): void
}

/** Existing TaskRun / Evidence objects are deliberately passed through. */
export interface HostScheduledRunInput {
  task: TaskRecord
  project?: Project
  execution: ExecutionRecord
  run: TaskRunReference
  scheduledAt: number
  executionKey: string
}

/** Host-only preflight input. It deliberately contains no renderer path. */
export interface HostScheduledTaskEligibilityInput {
  task: TaskRecord
  project?: Project
}

export type HostScheduledRunResult =
  | {
    /** The provider accepted a real session/job and will settle it later. */
    kind: 'accepted'
    sessionId?: string
    workspaceId?: string
    run?: TaskRunReference
    evidence?: Evidence
  }
  | {
    /** The provider completed synchronously (useful for a host-job adapter). */
    kind: 'settled'
    outcome: TaskExecutionOutcome
    error?: string
    sessionId?: string
    workspaceId?: string
    run?: TaskRunReference
    evidence?: Evidence
  }

/**
 * Runtime Provider integration seam. Implementations must drive the existing
 * Session/Worktree/Evidence flow and return its TaskRun/Evidence references;
 * the scheduler only owns durable admission, de-duplication and settlement
 * bookkeeping. `executionKey` is the provider idempotency key: a lease
 * takeover can re-submit the same admitted TaskRun after a Host crash.
 */
export interface HostScheduledTaskRunner {
  readonly provider?: 'runtime-provider-host-job' | 'task-board-host'
  readonly evidence?: RuntimeProviderEvidence
  /** Serializable boundary used by the browser to avoid duplicate dispatch. */
  readonly taskOwnership: HostSchedulerTaskOwnership
  /**
   * Runtime preflight for capability facts not stored in the ledger (for
   * example a registered workspace or configured model). Returning false
   * leaves the task entirely to the browser scheduler.
   */
  canOwnTask(input: HostScheduledTaskEligibilityInput): boolean | Promise<boolean>
  /** Read an already settled Host execution without submitting new work. */
  observeSettled?(input: HostScheduledRunInput): Promise<Extract<HostScheduledRunResult, { kind: 'settled' }> | undefined>
  /** Current Runtime capacity for inexpensive local review work. */
  canReviewLocally?(): boolean | Promise<boolean>
  run(input: HostScheduledRunInput): Promise<HostScheduledRunResult>
}

export interface HostDurableSchedulerOptions {
  store: HostTaskStoreV3
  /** Omit when the runtime has no host-job capability: browser fallback wins. */
  runner?: HostScheduledTaskRunner
  ownerId: string
  now?: () => number
  timers?: HostSchedulerTimers
  tickMs?: number
  leaseMs?: number
  reviewWhenIdle?: (allowsIdleWork: () => boolean | Promise<boolean>) => Promise<unknown>
  scheduledGrowthOwner?: (run: ScheduledGrowthScope) => string | undefined
  /** Used only for legacy rules that do not yet persist an IANA zone. */
  defaultTimeZone?: string
}

type AdmittedRun = HostScheduledRunInput & { execution: ExecutionRecord & { hostDispatchId: string } }

/** Minimal receipt context retained while a ledger write is pending. */
interface ScheduledRunReceipt {
  taskId: string
  executionKey: string
  scheduledAt: number
  dispatchId: string
  workspaceId: string
  receivedAt: number
  result: HostScheduledRunResult
}

type Claim =
  | { kind: 'none' }
  | { kind: 'dispatch'; input: AdmittedRun }

const DEFAULT_TICK_MS = 60_000
const DEFAULT_LEASE_MS = 90_000

/**
 * Stable, safe TaskRun id for a cron slot. The slot is minute-granular and
 * hashes the task id, so replaying the same persisted `scheduledAt` cannot
 * create a second run even after a process crash or lease takeover.
 */
export function scheduledExecutionKey(taskId: string, scheduledAt: number): string {
  const slot = Math.floor(scheduledAt / 60_000)
  return `schedule-${stableHash(taskId)}-${slot.toString(36)}`
}

/**
 * Host-owned durable cron scheduler. Calls to `tick` serialize admission work
 * and launch accepted runners after the ledger transition commits. A long
 * provider run never holds the tick lock: subsequent ticks renew leases while
 * the task's persisted running record prevents a duplicate dispatch.
 */
export class HostDurableScheduler {
  private readonly now: () => number
  private readonly timers: HostSchedulerTimers
  private readonly tickMs: number
  private readonly leaseMs: number
  private readonly defaultTimeZone: string
  private timer: unknown
  private disposed = false
  private ticking = false
  private ownershipReady = false
  private ownedTaskIds = new Set<string>()
  private readonly dispatches = new Set<Promise<void>>()
  private readonly pendingReceipts = new Map<string, ScheduledRunReceipt>()
  private readonly receiptWrites = new Set<Promise<void>>()
  private receiptFlush: Promise<void> | undefined
  private disposal: Promise<void> | undefined

  constructor(private readonly options: HostDurableSchedulerOptions) {
    if (options.ownerId.trim() === '' || options.ownerId.length > 128) throw new TypeError('scheduler ownerId is required')
    this.now = options.now ?? Date.now
    this.timers = options.timers ?? {
      setInterval: (callback, ms) => setInterval(callback, ms),
      clearInterval: handle => clearInterval(handle as ReturnType<typeof setInterval>),
    }
    this.tickMs = Math.max(1, options.tickMs ?? DEFAULT_TICK_MS)
    this.leaseMs = Math.max(this.tickMs, options.leaseMs ?? DEFAULT_LEASE_MS)
    this.defaultTimeZone = options.defaultTimeZone !== undefined && isValidTimeZone(options.defaultTimeZone)
      ? options.defaultTimeZone
      : defaultTimeZone()
  }

  status(): HostSchedulerStatus {
    const runner = this.eligibleRunner()
    if (runner === undefined) {
      return {
        available: false,
        mode: 'client-fallback',
        provider: 'unavailable',
        reason: 'Runtime Provider task-scoped host-job capability is unavailable; browser scheduler remains active.',
      }
    }
    if (!this.ownershipReady) {
      return {
        available: false,
        mode: 'client-fallback',
        provider: 'unavailable',
        reason: 'Runtime Provider is checking task eligibility; browser scheduler remains active until Host ownership is published.',
      }
    }
    return {
      available: true,
      mode: 'host',
      provider: runner.provider ?? 'task-board-host',
      taskOwnership: runner.taskOwnership,
      ownedTaskIds: [...this.ownedTaskIds].sort(),
    }
  }

  start(): void {
    if (this.disposed || this.timer !== undefined || this.eligibleRunner() === undefined) return
    const tick = () => {
      void this.tick().catch(() => { console.warn('[dsh-task-board] scheduled ledger tick failed; will retry') })
    }
    tick()
    this.timer = this.timers.setInterval(tick, this.tickMs)
  }

  stop(): void {
    void this.dispose()
  }

  dispose(): Promise<void> {
    if (this.disposal !== undefined) return this.disposal
    this.disposed = true
    if (this.timer !== undefined) {
      this.timers.clearInterval(this.timer)
      this.timer = undefined
    }
    // Wait for results already returned by providers, not for ongoing agent work.
    this.disposal = Promise.all(this.receiptWrites).then(() => this.retryPendingReceipts())
    return this.disposal
  }

  /** Drive one deterministic admission pass. It intentionally does not wait for agent work. */
  async tick(): Promise<void> {
    if (this.disposed || this.ticking) return
    this.ticking = true
    try {
      await this.retryPendingReceipts()
      const runner = this.eligibleRunner()
      if (this.disposed || runner === undefined) return
      for (let attempt = 0; attempt < 2; attempt++) {
        const snapshot = await this.options.store.load()
        const observed = await this.refreshOwnership(snapshot)
        if (this.disposed) return
        if (this.ownedTaskIds.size === 0 && observed.length === 0) {
          await this.reviewWhileIdle(runner)
          return
        }
        const dispatches = await this.options.store.mutate(document => {
          if (this.disposed) return { result: [], changed: false }
          // Live provider checks can consult the ledger. Run them outside its
          // write queue and admit only against the revision they validated.
          if (document.revision !== snapshot.revision) return { result: undefined, changed: false }
          const now = this.now()
          const admitted: AdmittedRun[] = []
          const scheduledGrowthReceipts: ScheduledGrowthReceipt[] = []
          let changed = false
          for (const receipt of observed) {
            if (this.applyRunnerResult(document, receipt, now, scheduledGrowthReceipts)) changed = true
          }
          for (const taskId of this.ownedTaskIds) {
            const claim = this.claim(document, taskId, now)
            if (claim.changed) changed = true
            if (claim.result.kind === 'dispatch') admitted.push(claim.result.input)
          }
          return { result: admitted, changed, scheduledGrowthReceipts }
        })
        if (dispatches !== undefined) {
          // An admission can commit while the scheduler is stopping.
          for (const input of dispatches) this.launch(input)
          if (dispatches.length === 0) await this.reviewWhileIdle(runner)
          return
        }
      }
      this.ownedTaskIds.clear()
      this.ownershipReady = false
    } finally {
      this.ticking = false
    }
  }

  private async reviewWhileIdle(runner: HostScheduledTaskRunner): Promise<void> {
    const available = () => !this.disposed && this.dispatches.size === 0
    if (!available() || runner.canReviewLocally === undefined) return
    await this.options.reviewWhenIdle?.(async () => {
      if (!available()) return false
      const allowed = await runner.canReviewLocally?.()
      return allowed === true && available()
    })
  }

  /** Await currently launched fake/provider runs in focused tests. */
  async drain(): Promise<void> {
    await Promise.all([...this.dispatches])
  }

  /** A Host runner must expose both a static boundary and its live preflight. */
  private eligibleRunner(): HostScheduledTaskRunner | undefined {
    const runner = this.options.runner
    if (runner === undefined || !isHostSchedulerTaskOwnership(runner.taskOwnership) || typeof runner.canOwnTask !== 'function') return undefined
    return runner
  }

  /** Publish only task ids that passed static and live runner eligibility. */
  private async refreshOwnership(document: TaskLedgerDocumentV3): Promise<ScheduledRunReceipt[]> {
    const runner = this.eligibleRunner()
    if (runner === undefined) {
      this.ownedTaskIds.clear()
      this.ownershipReady = false
      return []
    }
    const owned = new Set<string>()
    const observed: ScheduledRunReceipt[] = []
    for (const task of document.tasks) {
      if (owned.size >= MAX_HOST_SCHEDULER_OWNED_TASK_IDS) break
      if (task.schedule?.enabled !== true) continue
      const project = scheduledTaskProject(task, document.projects)
      if (await this.canOwnTask(task, project)) {
        owned.add(task.id)
      } else if (runner.observeSettled && canHostSchedulerOwnTask(runner.taskOwnership, task, project)) {
        const receipt = await this.observeExpiredResult(runner, task, project)
        if (receipt) observed.push(receipt)
      }
    }
    if (!this.disposed) {
      this.ownedTaskIds = owned
      this.ownershipReady = true
    }
    return observed
  }

  private async observeExpiredResult(
    runner: HostScheduledTaskRunner, task: TaskRecord, project: Project | undefined,
  ): Promise<ScheduledRunReceipt | undefined> {
    const schedule = task.schedule
    const lease = schedule?.lease
    if (!schedule || !lease || lease.ownerId === this.options.ownerId || lease.expiresAt > this.now()
      || !hasActiveHostScheduledRun(task, schedule)) return undefined
    const { lastRunId: executionKey, lastScheduledAt: scheduledAt } = schedule
    if (executionKey === undefined || scheduledAt === undefined) return undefined
    const execution = openScheduledExecution(task, executionKey)
    const run = task.runs?.find(candidate => candidate.runId === executionKey && candidate.resultStatus === 'running')
    if (execution?.hostDispatchId === undefined || run === undefined || execution.sessionId !== undefined
      || run.sessionId !== undefined || this.disposed) return undefined
    try {
      const result = await runner.observeSettled?.({ task, project, execution, run, executionKey, scheduledAt })
      if (result?.kind !== 'settled') return undefined
      return { taskId: task.id, executionKey, scheduledAt, dispatchId: execution.hostDispatchId,
        workspaceId: run.workspaceId, result: structuredClone(result), receivedAt: this.now(),
      }
    } catch {
      // An unavailable source cannot change the existing execution or lease.
      return undefined
    }
  }

  /** Never turn an eligibility/preflight error into a durable failed TaskRun. */
  private async canOwnTask(task: TaskRecord, project: Project | undefined): Promise<boolean> {
    const runner = this.eligibleRunner()
    if (runner === undefined || !canHostSchedulerOwnTask(runner.taskOwnership, task, project)) return false
    try {
      return await runner.canOwnTask({ task, ...(project === undefined ? {} : { project }) })
    } catch {
      return false
    }
  }

  private launch(input: AdmittedRun): void {
    const dispatched = this.dispatch(input)
    this.dispatches.add(dispatched)
    void dispatched.finally(() => { this.dispatches.delete(dispatched) })
  }

  private async dispatch(input: AdmittedRun): Promise<void> {
    const identity = {
      taskId: input.task.id,
      executionKey: input.executionKey,
      scheduledAt: input.scheduledAt,
      dispatchId: input.execution.hostDispatchId,
      workspaceId: input.run.workspaceId,
    }
    let result: HostScheduledRunResult
    try {
      result = structuredClone(await this.options.runner!.run(input))
    } catch (error) {
      result = { kind: 'settled', outcome: 'failed', error: boundedError(error) }
    }
    const receipt: ScheduledRunReceipt = { ...identity, result, receivedAt: this.now() }
    const write = this.writeReceipt(receipt)
    this.receiptWrites.add(write)
    try { await write } finally { this.receiptWrites.delete(write) }
  }

  private async writeReceipt(receipt: ScheduledRunReceipt): Promise<void> {
    try {
      await this.publishReceipts([receipt])
    } catch {
      if (this.pendingReceipts.size === 0) console.warn('[dsh-task-board] scheduled result could not be saved')
      this.pendingReceipts.set(receipt.dispatchId, receipt)
      if (this.disposed) await this.retryPendingReceipts()
    }
  }

  private async retryPendingReceipts(): Promise<void> {
    while (this.receiptFlush !== undefined) await this.receiptFlush
    if (this.pendingReceipts.size === 0) return
    const receipts = [...this.pendingReceipts.values()]
    const flush = this.publishReceipts(receipts).then(() => {
      for (const receipt of receipts) this.pendingReceipts.delete(receipt.dispatchId)
    }, () => {
      // Keep the original results. Healthy ledger writes can still renew leases.
    })
    this.receiptFlush = flush
    try {
      await flush
    } finally {
      this.receiptFlush = undefined
    }
  }

  private async publishReceipts(receipts: readonly ScheduledRunReceipt[]): Promise<void> {
    await this.options.store.mutate(document => {
      const now = this.now()
      const scheduledGrowthReceipts: ScheduledGrowthReceipt[] = []
      let changed = false
      for (const receipt of receipts) {
        if (this.applyRunnerResult(document, receipt, now, scheduledGrowthReceipts)) changed = true
      }
      return { result: undefined, changed, scheduledGrowthReceipts }
    })
  }

  private claim(document: TaskLedgerDocumentV3, taskId: string, now: number): { result: Claim; changed: boolean } {
    const index = document.tasks.findIndex(task => task.id === taskId)
    if (index === -1) {
      this.ownedTaskIds.delete(taskId)
      return { result: { kind: 'none' }, changed: false }
    }
    const task = document.tasks[index]
    const schedule = task.schedule
    if (schedule === undefined || !schedule.enabled) {
      this.ownedTaskIds.delete(taskId)
      return { result: { kind: 'none' }, changed: false }
    }
    // A browser may have read an earlier fallback snapshot, then won the v3
    // execution-start write just before this mutation. Its random TaskRun is
    // not a Host cron slot: do not attach a lease, advance its cursor, or
    // create a revision that can make the browser's later settlement stale.
    // Only the exact deterministic Host slot may continue through running,
    // queue-next, and crash-recovery bookkeeping.
    if (taskIsRunning(task) && !hasActiveHostScheduledRun(task, schedule)) {
      this.ownedTaskIds.delete(taskId)
      return { result: { kind: 'none' }, changed: false }
    }
    const priorLease = schedule.lease
    const lease = claimLease(priorLease, this.options.ownerId, now, this.leaseMs)
    if (lease === undefined) return { result: { kind: 'none' }, changed: false }
    const timezone = schedule.timezone ?? this.defaultTimeZone
    const running = taskIsRunning(task)
    const patchBase = {
      lease,
      providerEvidence: this.options.runner?.evidence ?? schedule.providerEvidence ?? {
        capabilities: [{ id: 'host-schedule', status: 'available' as const }],
        note: 'task-board durable Host scheduler',
      },
    }

    // A process can die after the atomic admission write but before its
    // runner persists a session identity. Only an expired foreign lease may
    // resume that exact admitted slot. A known session is intentionally never
    // re-dispatched here: its provider owns settlement/reconciliation.
    if (priorLease !== undefined && priorLease.ownerId !== this.options.ownerId && priorLease.expiresAt <= now) {
      const recovered = this.recoverUnstartedClaim(document, index, schedule, now, patchBase)
      if (recovered !== undefined) return recovered
    }

    // A queue-next slot has already advanced the cron cursor. Run it once the
    // previous TaskRun settled, before considering a later cron occurrence.
    // While it is still running, continue rolling the cursor forward without
    // creating a second queued slot: queue-next means exactly one catch-up.
    if (schedule.queuedAt !== undefined) {
      if (running) {
        const currentNext = schedule.nextRunAt ?? nextRunAtMsInTimeZone(schedule.cron, now, timezone)
        const nextRunAt = currentNext !== undefined && currentNext <= now
          ? nextRunAtMsInTimeZone(schedule.cron, now, timezone)
          : currentNext
        const updatedAt = nextRunAt === schedule.nextRunAt ? task.updatedAt : now
        document.tasks[index] = withSchedule(task, { ...patchBase, nextRunAt }, updatedAt)
        return { result: { kind: 'none' }, changed: true }
      }
      return this.dispatchClaim(document, index, schedule.queuedAt, now, patchBase, true)
    }

    if (schedule.nextRunAt === undefined) {
      const repaired = nextRunAtMsInTimeZone(schedule.cron, now, timezone)
      document.tasks[index] = withSchedule(task, { ...patchBase, nextRunAt: repaired }, now)
      return { result: { kind: 'none' }, changed: true }
    }
    if (schedule.nextRunAt > now) {
      // Lease bookkeeping alone does not change the modification time on the task card.
      document.tasks[index] = withSchedule(task, patchBase, task.updatedAt)
      return { result: { kind: 'none' }, changed: true }
    }

    const scheduledAt = schedule.nextRunAt
    const { missed, nextRunAt } = advanceDueSlot(schedule.cron, scheduledAt, now, timezone)
    if (missed && schedule.misfirePolicy !== 'run-once') {
      document.tasks[index] = withSchedule(task, { ...patchBase, nextRunAt }, now)
      return { result: { kind: 'none' }, changed: true }
    }

    if (running) {
      document.tasks[index] = withSchedule(task, {
        ...patchBase,
        nextRunAt,
        ...(schedule.runningPolicy === 'queue-next' ? { queuedAt: scheduledAt } : {}),
      }, now)
      return { result: { kind: 'none' }, changed: true }
    }
    return this.dispatchClaim(document, index, scheduledAt, now, { ...patchBase, nextRunAt }, false)
  }

  /** Persist nextRunAt and the TaskRun together before the external runner sees it. */
  private dispatchClaim(
    document: TaskLedgerDocumentV3,
    index: number,
    scheduledAt: number,
    now: number,
    patch: Parameters<typeof withSchedule>[1],
    fromQueue: boolean,
  ): { result: Claim; changed: boolean } {
    const task = document.tasks[index]
    const executionKey = scheduledExecutionKey(task.id, scheduledAt)
    const browserClaim = browserClaimForSlot(task, scheduledAt)
    if (browserClaim || hasExecutionKey(task, executionKey)) {
      document.tasks[index] = withSchedule(task, {
        ...patch,
        ...(browserClaim ? { lastTriggeredAt: browserClaim.startedAt } : {}),
        ...(fromQueue ? { queuedAt: undefined } : {}),
      }, now)
      return { result: { kind: 'none' }, changed: true }
    }
    const project = task.projectId === undefined ? undefined : document.projects.find(candidate => candidate.id === task.projectId)
    const workspaceId = project?.workspaceId ?? 'scheduled'
    const opened = startExecution(task, now, executionKey)
    const execution = { ...opened.execution, workspaceId, hostDispatchId: randomUUID() }
    const startedTask: TaskRecord = {
      ...opened.task,
      executions: opened.task.executions.map(candidate => candidate.id === execution.id ? execution : candidate),
    }
    const run = createTaskRunReference({
      runId: executionKey,
      workspaceId,
      startedAt: now,
      resultStatus: 'running',
      runtimeProviderEvidence: this.options.runner?.evidence ?? { note: 'task-board durable Host scheduler' },
    })
    const scheduledTask = withSchedule({
      ...startedTask,
      runs: [...(startedTask.runs ?? []), run],
    }, {
      ...patch,
      lastTriggeredAt: now,
      lastRunId: executionKey,
      lastScheduledAt: scheduledAt,
      queuedAt: undefined,
      lastFailure: undefined,
    }, now)
    document.tasks[index] = scheduledTask
    return {
      result: {
        kind: 'dispatch',
        input: { task: scheduledTask, project, execution, run, scheduledAt, executionKey },
      },
      changed: true,
    }
  }

  /** Re-dispatch an admitted but unstarted slot without appending another run. */
  private recoverUnstartedClaim(
    document: TaskLedgerDocumentV3,
    index: number,
    schedule: NonNullable<TaskRecord['schedule']>,
    now: number,
    patch: Parameters<typeof withSchedule>[1],
  ): { result: Claim; changed: boolean } | undefined {
    const task = document.tasks[index]
    const scheduledAt = schedule.lastScheduledAt
    const executionKey = schedule.lastRunId
    if (scheduledAt === undefined || executionKey === undefined || scheduledExecutionKey(task.id, scheduledAt) !== executionKey) return undefined
    const execution = openScheduledExecution(task, executionKey)
    const run = task.runs?.find(candidate => candidate.runId === executionKey && candidate.resultStatus === 'running')
    // If either side has a Session id, a real provider has taken ownership and
    // a fresh Host must not issue another agent prompt for that TaskRun.
    if (execution === undefined || run === undefined || execution.sessionId !== undefined || run.sessionId !== undefined) return undefined
    const project = task.projectId === undefined ? undefined : document.projects.find(candidate => candidate.id === task.projectId)
    const workspaceId = execution.workspaceId ?? run.workspaceId ?? project?.workspaceId ?? 'scheduled'
    const recoveredExecution = { ...execution, workspaceId, hostDispatchId: randomUUID() }
    const recoveredRun = run.workspaceId === workspaceId ? run : { ...run, workspaceId }
    const recoveredTask = withSchedule({
      ...task,
      executions: task.executions.map(candidate => candidate === execution ? recoveredExecution : candidate),
      runs: task.runs?.map(candidate => candidate === run ? recoveredRun : candidate),
    }, { ...patch, lastFailure: undefined }, now)
    document.tasks[index] = recoveredTask
    return {
      result: {
        kind: 'dispatch',
        input: {
          task: recoveredTask,
          project,
          execution: recoveredExecution,
          run: recoveredRun,
          scheduledAt,
          executionKey,
        },
      },
      changed: true,
    }
  }

  private applyRunnerResult(
    document: TaskLedgerDocumentV3,
    receipt: ScheduledRunReceipt,
    now: number,
    growthReceipts: ScheduledGrowthReceipt[],
  ): boolean {
    const { taskId, executionKey, scheduledAt, dispatchId, receivedAt, result } = receipt
    const index = document.tasks.findIndex(task => task.id === taskId)
    if (index === -1) return false
    const task = document.tasks[index]
    const execution = openScheduledExecution(task, executionKey)
    // Reclaiming an unstarted slot supersedes the old provider invocation,
    // even though both invocations use the same provider idempotency key.
    if (!execution || execution.hostDispatchId !== dispatchId) return false
    const previousRun = task.runs?.find(run => run.runId === executionKey)
    const workspaceId = result.workspaceId ?? result.run?.workspaceId ?? execution.workspaceId ?? previousRun?.workspaceId ?? receipt.workspaceId
    const sessionId = result.sessionId ?? result.run?.sessionId ?? execution.sessionId ?? previousRun?.sessionId
    const error = result.kind === 'settled' ? boundedError(result.error) : undefined
    let next = attachScheduledStart(task, execution.id, executionKey, workspaceId, sessionId, now, result.run)
    if (result.kind === 'settled') {
      const finishedAt = scheduledFinishTime(execution.startedAt, receivedAt, result.run?.finishedAt)
      next = settleScheduledRun(next, execution, executionKey, result.outcome, error, finishedAt, result.run)
      const growth = this.growthReceipt(receipt, execution, finishedAt)
      if (growth !== undefined) growthReceipts.push(growth)
      if (task.schedule?.lastRunId === executionKey && task.schedule.lastScheduledAt === scheduledAt) {
        const failure: ScheduleFailure | undefined = result.outcome === 'failed'
          ? { at: receivedAt, executionKey, message: error ?? 'scheduled runner failed' }
          : undefined
        next = withSchedule(next, { lastFailure: failure }, now)
      }
    }
    // Evidence is accepted only for this deterministic TaskRun. A provider
    // cannot accidentally attach another task's derived record while it is
    // completing an asynchronously observed session.
    if (result.evidence?.runId === executionKey) {
      document.evidences = [
        ...document.evidences.filter(evidence => evidence.evidenceId !== result.evidence!.evidenceId),
        structuredClone(result.evidence),
      ]
      next = {
        ...next,
        runs: (next.runs ?? []).map(run => run.runId === executionKey
          ? { ...run, evidenceId: result.evidence!.evidenceId }
          : run),
      }
    }
    document.tasks[index] = { ...next, updatedAt: now }
    return true
  }

  private growthReceipt(receipt: ScheduledRunReceipt, execution: ExecutionRecord, finishedAt: number): ScheduledGrowthReceipt | undefined {
    const { result, executionKey, taskId, dispatchId } = receipt
    const owner = this.options.scheduledGrowthOwner
    if (!owner || result.kind !== 'settled' || result.outcome === 'cancelled') return undefined
    const { run, outcome } = result
    const resultStatus = outcome === 'succeeded' ? 'awaiting-review' : 'failed'
    // This proof comes from the provider settlement, outside the browser's ledger snapshot.
    if (!run?.sessionId || !run.workspaceId || execution.id !== executionKey || run.runId !== executionKey
      || run.startedAt !== execution.startedAt || run.finishedAt !== finishedAt || run.resultStatus !== resultStatus
      || run.runtimeProviderEvidence?.sessionCwdVerified !== true
      || (result.sessionId !== undefined && run.sessionId !== result.sessionId)
      || (result.workspaceId !== undefined && run.workspaceId !== result.workspaceId)) return undefined
    const scope = { sessionId: run.sessionId, workspaceId: run.workspaceId }
    let principalId: string | undefined
    try { principalId = owner(scope) } catch { /* An unavailable scope cannot establish receipt ownership. */ }
    return principalId ? { ...scope, principalId, taskId, executionKey, dispatchId, outcome, finishedAt } : undefined
  }
}

function claimLease(current: ScheduleLease | undefined, ownerId: string, now: number, leaseMs: number): ScheduleLease | undefined {
  if (current !== undefined && current.ownerId !== ownerId && current.expiresAt > now) return undefined
  return {
    ownerId,
    acquiredAt: current?.ownerId === ownerId ? current.acquiredAt : now,
    renewedAt: now,
    expiresAt: now + leaseMs,
  }
}

function taskIsRunning(task: TaskRecord): boolean {
  return task.status === 'running'
    || task.executions.some(execution => execution.finishedAt === undefined && execution.endedAt === undefined)
    || (task.runs ?? []).some(run => run.resultStatus === 'running')
}

function openScheduledExecution(task: TaskRecord, key: string): ExecutionRecord | undefined {
  return task.executions.find(execution => (execution.runId ?? execution.id) === key
    && execution.result === undefined && execution.finishedAt === undefined && execution.endedAt === undefined)
}

function hasExecutionKey(task: TaskRecord, key: string): boolean {
  return task.executions.some(execution => (execution.runId ?? execution.id) === key)
    || (task.runs ?? []).some(run => run.runId === key)
}

/** Whether the current running record was atomically admitted by this Host scheduler. */
function hasActiveHostScheduledRun(task: TaskRecord, schedule: NonNullable<TaskRecord['schedule']>): boolean {
  const scheduledAt = schedule.lastScheduledAt
  const executionKey = schedule.lastRunId
  if (scheduledAt === undefined || executionKey === undefined
    || schedule.lease === undefined || schedule.providerEvidence === undefined
    || scheduledExecutionKey(task.id, scheduledAt) !== executionKey) return false
  return openScheduledExecution(task, executionKey) !== undefined
    || (task.runs ?? []).some(run => run.runId === executionKey && run.resultStatus === 'running')
}

function attachScheduledStart(
  task: TaskRecord,
  executionId: string,
  executionKey: string,
  workspaceId: string,
  sessionId: string | undefined,
  now: number,
  providerRun: TaskRunReference | undefined,
): TaskRecord {
  return {
    ...task,
    updatedAt: now,
    executions: task.executions.map(execution => execution.id === executionId
      ? {
        ...execution,
        workspaceId,
        ...(sessionId === undefined ? {} : { sessionId }),
      }
      : execution),
    runs: (task.runs ?? []).map(run => run.runId === executionKey
      ? {
        ...run,
        ...providerRun,
        // The scheduler's slot id is canonical. Provider implementations may
        // carry an internal job id, but it must not replace this durable key.
        runId: executionKey,
        workspaceId,
        ...(sessionId === undefined ? {} : { sessionId }),
      }
      : run),
  }
}

function settleScheduledRun(
  task: TaskRecord,
  execution: ExecutionRecord,
  executionKey: string,
  outcome: TaskExecutionOutcome,
  error: string | undefined,
  finishedAt: number,
  providerRun: TaskRunReference | undefined,
): TaskRecord {
  const settled = settleExecution(task, execution.id, outcome, finishedAt, error)
  const resultStatus: TaskRunReference['resultStatus'] = outcome === 'succeeded' ? 'awaiting-review' : outcome
  return {
    ...settled,
    status: task.executions.at(-1)?.id === execution.id ? settled.status : task.status,
    runs: (settled.runs ?? []).map(run => run.runId === executionKey
      ? {
        ...run,
        // A runner may return the initial `running` reference alongside its
        // terminal outcome. The terminal scheduler outcome must win in that
        // case, otherwise a completed TaskRun could remain permanently live.
        resultStatus: providerRun?.resultStatus === undefined || providerRun.resultStatus === 'running'
          ? resultStatus
          : providerRun.resultStatus,
        finishedAt,
        ...(error === undefined ? {} : { fallbackReason: error.slice(0, 500) }),
      }
      : run),
  }
}

function scheduledFinishTime(startedAt: number, receivedAt: number, reported: number | undefined): number {
  const observedAt = Math.max(startedAt, receivedAt)
  return reported !== undefined && Number.isSafeInteger(reported) && reported >= startedAt && reported <= observedAt
    ? reported
    : observedAt
}

function stableHash(value: string): string {
  let hash = 0x811c9dc5
  for (const char of value) {
    hash ^= char.charCodeAt(0)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(36)
}

function boundedError(value: unknown): string | undefined {
  if (value === undefined) return undefined
  const message = value instanceof Error ? value.message : typeof value === 'string' ? value : String(value)
  const normalized = message.replace(/[\r\n\t]+/gu, ' ').trim()
  return normalized === '' ? undefined : normalized.slice(0, 500)
}
