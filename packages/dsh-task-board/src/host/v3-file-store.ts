/** Profile-local v3 Host ledger with legacy JSON migration and SQLite persistence. */

import { createHash, randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

import {
  createLedgerDocumentV3,
  ledgerDocumentV3Hash,
  migrateV2DocumentToV3,
  inspectLedgerDocumentV3,
  parseLedgerDocumentV3,
  TASK_BOARD_V3_MIGRATION_MARKER,
  type TaskLedgerDocumentV3,
} from '../core/store-v3.ts'
import { ledgerForStorage, parseLedgerDocumentV2 } from '../core/store.ts'
import type { Evidence, Project } from '../core/runs.ts'
import { isGrowthReportWindow, type GrowthReport, type GrowthReportSnapshot, type GrowthReportWindow, type TaskBoardGrowthReport } from '../core/growth-report.ts'
import type { RunFeedbackChange, RunFeedbackKey } from '../core/run-feedback.ts'
import type { TaskReviewModeChange, TaskReviewStatsResult } from '../core/task-review-stats.ts'
import type { SkillCandidateRequest, SkillCandidateResult } from '../core/skill-candidates.ts'
import type { SkillAutomationCommand, SkillAutomationResult } from '../core/skill-automation.ts'
import type { SkillOptimizationCommand, SkillOptimizationResult } from '../core/skill-optimization.ts'
import type { SkillEvaluationCommand, SkillEvaluationResult } from '../core/skill-evaluation.ts'
import type { SkillReleaseCommand, SkillReleaseResult } from '../core/skill-releases.ts'
import { parseRequestTariff } from '../core/request-tariff.ts'
import type { TaskRunModelInput, TaskRunModelMeter } from '../core/task-run-model-meter.ts'
import type { ExecutionRecord, TaskRecord } from '../core/tasks.ts'
import { emptyRunFeedback, resolveRunFeedbackSource, type RunFeedbackResult, type RunFeedbackSource } from './run-feedback-source.ts'
import type { DeliveryChecklist } from '../core/delivery.ts'
import type { ScheduledGrowthReceipt, ScheduledGrowthScope, TaskBoardGrowthData } from './scheduled-growth-sqlite.ts'
import type { RoutineModelAdmission, RoutineModelBudgetCommand, RoutineModelUnsettledRow } from './skill-evaluation-sqlite.ts'
import type { SkillDistillationEvidence } from './skill-opportunities-sqlite.ts'
import { SqliteWorkerClient } from './sqlite-worker.ts'
import { publishJsonLedger } from './json-ledger-file.ts'
import {
  isRunningModelReceiptExecution, modelReceiptScope,
  type AcceptedTaskRunModelCost, type AcceptedTaskRunModelCostProof, type TaskRunModelAnchor,
} from './task-run-model-cost-source.ts'

export type { RoutineModelBudgetCommand } from './skill-evaluation-sqlite.ts'

export const TASK_BOARD_V3_STATE_RELATIVE_PATH = join('state', 'task-board', 'tasks-v3.json')

export function resolveTaskBoardV3StatePath(dshHome: string, profileName: string): string {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u.test(profileName)) {
    throw new TypeError('task-board profileName must be a simple profile identifier')
  }
  return join(dshHome, 'profiles', profileName, TASK_BOARD_V3_STATE_RELATIVE_PATH)
}

export interface HostTaskStoreV3Options {
  path: string
  /** Existing v2 path; defaults to the sibling tasks-v2.json location. */
  v2Path?: string
  now?: () => number
  randomId?: () => string
  storage?: 'sqlite' | 'json'
}

export interface TaskStoreV3Snapshot {
  projects: Project[]
  tasks: TaskRecord[]
  evidences: Evidence[]
}

type DeliverySource = RunFeedbackSource & { generation?: string }

function deliveryIdentity(task: TaskRecord): string {
  const run = task.executions.at(-1)
  return JSON.stringify([task.createdAt, run?.id, run?.workspaceId])
}

/**
 * Result of a serialized Host-ledger mutation. `changed: false` keeps the
 * existing revision and avoids a needless disk write; every changed mutation
 * is read, transformed, verified, and atomically published as one queue item.
 */
export interface HostTaskStoreV3Mutation<T> {
  result: T
  changed?: boolean
  scheduledGrowthReceipts?: readonly ScheduledGrowthReceipt[]
}

export interface TaskBoardGrowthSnapshot extends GrowthReportSnapshot<TaskBoardGrowthReport> {
  /** Deferred to the response boundary so a concurrent scope change is respected. */
  readAutomation?: () => GrowthReport['automation']
}

/** A stale browser document must never overwrite a Host-admitted TaskRun. */
export class TaskLedgerRevisionConflictError extends Error {
  readonly code = 'task-board-revision-conflict'

  constructor(readonly current: TaskLedgerDocumentV3) {
    super('task-board v3 ledger revision conflict')
    this.name = 'TaskLedgerRevisionConflictError'
  }
}

/** A newer persisted major is preserved exactly until the user upgrades or restores. */
export class TaskLedgerUnsupportedMajorError extends Error {
  readonly code = 'task-board-schema-major-unsupported'

  constructor(readonly schemaVersion: number) {
    super(`task-board ledger schema major ${schemaVersion} requires a newer DeepSeek Harness Desktop; the existing ledger was preserved`)
    this.name = 'TaskLedgerUnsupportedMajorError'
  }
}

function cloneSnapshot(value: TaskStoreV3Snapshot): TaskStoreV3Snapshot {
  return structuredClone(value)
}

function preserveHostDispatchIds(tasks: TaskRecord[], currentTasks: readonly TaskRecord[]): void {
  const currentById = new Map(currentTasks.map(task => [task.id, task]))
  for (const task of tasks) {
    const executions = currentById.get(task.id)?.executions ?? []
    const dispatchIds = new Map(executions.map(execution => [execution.id, execution.hostDispatchId]))
    for (const execution of task.executions) {
      const dispatchId = dispatchIds.get(execution.id)
      if (dispatchId === undefined) delete execution.hostDispatchId
      else execution.hostDispatchId = dispatchId
    }
  }
}

/**
 * Host-owned v3 ledger. Loading a legacy v2 ledger is read-only: it is
 * normalized in memory and remains untouched on disk. The first real user or
 * scheduler mutation atomically publishes v3 to the selected backend.
 */
export class HostTaskStoreV3 {
  private document: TaskLedgerDocumentV3 | undefined
  private queue: Promise<void> = Promise.resolve()
  private readonly listeners = new Set<(document: TaskLedgerDocumentV3) => void>()
  private readonly now: () => number
  private readonly randomId: () => string
  private readonly database?: SqliteWorkerClient
  private databaseRevision?: number
  private readonly growthConsentGenerations = new Map<string, number>()
  private deliveryGenerations = new Map<string, { identity: string; nonce: string }>()
  private readonly runningModelRuns = new WeakMap<TaskLedgerDocumentV3,
    Map<string, { taskId: string; execution: ExecutionRecord } | null>>()

  constructor(private readonly options: HostTaskStoreV3Options) {
    this.now = options.now ?? Date.now
    this.randomId = options.randomId ?? randomUUID
    if (options.storage === 'sqlite') {
      const extension = import.meta.url.endsWith('.ts') ? '.ts' : '.js'
      const file = (name: string) => new URL(name + extension, import.meta.url)
      this.database = new SqliteWorkerClient(file('./sqlite-worker-runtime'), file('./ledger-sqlite-endpoint'), {
        path: join(dirname(options.path), 'tasks-v3.sqlite'),
      })
    }
  }

  async close(): Promise<void> {
    await this.queue
    await this.database?.close()
  }

  /** A read-only preview must not write a row just to protect revision zero. */
  private deliveryGeneration(task: TaskRecord): string {
    const existing = this.deliveryGenerations.get(task.id)
    if (existing) return existing.nonce
    const nonce = randomUUID()
    this.deliveryGenerations.set(task.id, { identity: deliveryIdentity(task), nonce })
    return nonce
  }

  async deliverySource(key: RunFeedbackKey): Promise<DeliverySource | undefined> {
    let source: DeliverySource | undefined
    await this.enqueue(async () => {
      const { tasks } = await this.currentDocument()
      source = resolveRunFeedbackSource(tasks, key)
      if (source) source.generation = this.deliveryGeneration(tasks.find(task => task.id === key.taskId)!)
    })
    return source
  }

  async deliveryChecklist(source: DeliverySource, principal: string, change?: DeliveryChecklist): Promise<DeliveryChecklist | 'conflict' | undefined> {
    const database = this.database
    if (!database) return
    let result: DeliveryChecklist | 'conflict' | undefined
    await this.enqueue(async () => {
      if (!source.generation || source.generation !== this.deliveryGenerations.get(source.taskId)?.nonce) return
      result = await database.call('delivery-checklist', source, principal, change, this.databaseRevision)
    })
    return result
  }

  /** Only expose a one-version removal token, even if a new attempt has no readable reply. */
  async forgetDeliveryChecks(taskId: string, principal: string, allowed: (scope: ScheduledGrowthScope) => boolean, token?: string) {
    const database = this.database
    if (!database) return
    let result: string | undefined
    await this.enqueue(async () => {
      const tasks = (await this.currentDocument()).tasks.filter(task => task.id === taskId)
      if (tasks.length !== 1) return
      const task = tasks[0]!
      const runs = [...task.executions].reverse()
      const workspaceId = runs.find(run => run.workspaceId)?.workspaceId
      if (!workspaceId || workspaceId === 'shared' || workspaceId === 'legacy') return
      const sessionId = runs.find(run => run.workspaceId === workspaceId && run.sessionId)?.sessionId
      if (!sessionId || !allowed({ workspaceId, sessionId })) return
      const value = await database.call<string | undefined>('forget-delivery-checks',
        [taskId, principal, workspaceId, task.createdAt], this.databaseRevision, this.deliveryGeneration(task), token)
      if (allowed({ workspaceId, sessionId })) result = value
    })
    return result
  }

  async load(): Promise<TaskLedgerDocumentV3> {
    // Initialization is a write-sensitive transition too: two concurrent
    // route/scheduler reads must not each perform an independent migration.
    let result: TaskLedgerDocumentV3 | undefined
    await this.enqueue(async () => {
      const current = await this.currentDocument()
      result = structuredClone(current)
    })
    return result as TaskLedgerDocumentV3
  }

  async save(value: TaskStoreV3Snapshot | TaskLedgerDocumentV3 | readonly TaskRecord[]): Promise<TaskLedgerDocumentV3> {
    let result: TaskLedgerDocumentV3 | undefined
    await this.enqueue(async () => {
      const current = await this.currentDocument()
      let snapshot: TaskStoreV3Snapshot
      if (isDocument(value)) {
        if (value.revision !== current.revision) throw new TaskLedgerRevisionConflictError(structuredClone(current))
        snapshot = { projects: value.projects, tasks: value.tasks, evidences: value.evidences }
      } else if (Array.isArray(value)) {
        snapshot = { projects: current.projects, tasks: value as TaskRecord[], evidences: current.evidences }
      } else {
        snapshot = value as TaskStoreV3Snapshot
      }
      const incoming = cloneSnapshot(snapshot)
      // Whole-document client saves may come from a tab opened before this field existed.
      preserveHostDispatchIds(incoming.tasks, current.tasks)
      const next = createLedgerDocumentV3({
        ...incoming,
        revision: current.revision + 1,
        updatedAt: this.now(),
        migration: migrationForWrite(current.migration),
      })
      await this.publish(next)
      this.document = next
      this.notify(next)
      result = structuredClone(next)
    })
    return result as TaskLedgerDocumentV3
  }

  /**
   * Serialize a read/modify/write transition over the authoritative document.
   * The mutator receives an isolated clone and may update projects, tasks, or
   * Evidence together. This is the primitive the durable scheduler uses to
   * advance `nextRunAt` and append its TaskRun before asking a provider to run.
   */
  async mutate<T>(
    operation: (document: TaskLedgerDocumentV3) => HostTaskStoreV3Mutation<T> | Promise<HostTaskStoreV3Mutation<T>>,
  ): Promise<T> {
    let result: T | undefined
    await this.enqueue(async () => {
      const current = await this.currentDocument()
      const working = structuredClone(current)
      const outcome = await operation(working)
      if (outcome.changed !== false) {
        const next = createLedgerDocumentV3({
          projects: working.projects,
          tasks: working.tasks,
          evidences: working.evidences,
          revision: current.revision + 1,
          updatedAt: this.now(),
          migration: migrationForWrite(working.migration),
        })
        await this.publish(next, outcome.scheduledGrowthReceipts)
        this.document = next
        this.notify(next)
      }
      result = outcome.result
    })
    return result as T
  }

  /** Clear only the revision the caller actually observed (when supplied). */
  async clear(expectedRevision?: number): Promise<TaskLedgerDocumentV3> {
    let result: TaskLedgerDocumentV3 | undefined
    await this.enqueue(async () => {
      const current = await this.currentDocument()
      if (expectedRevision !== undefined && expectedRevision !== current.revision) {
        throw new TaskLedgerRevisionConflictError(structuredClone(current))
      }
      const next = createLedgerDocumentV3({
        projects: [],
        tasks: [],
        evidences: [],
        revision: current.revision + 1,
        updatedAt: this.now(),
        migration: migrationForWrite(current.migration),
      })
      await this.publish(next)
      this.document = next
      this.notify(next)
      result = structuredClone(next)
    })
    return result as TaskLedgerDocumentV3
  }

  async snapshot(): Promise<TaskStoreV3Snapshot> {
    const document = await this.load()
    return { projects: document.projects, tasks: document.tasks, evidences: document.evidences }
  }

  /** A separate local decision, bound to the session of one settled execution. */
  async runFeedback(
    key: RunFeedbackKey,
    reviewOwner: (sessionId: string) => string | undefined,
    change?: RunFeedbackChange,
  ): Promise<RunFeedbackResult> {
    const database = this.database
    let result: RunFeedbackResult = { status: 'unavailable' }
    if (database === undefined) return result
    await this.enqueue(async () => {
      const current = await this.currentDocument()
      const source = resolveRunFeedbackSource(current.tasks, key)
      if (source === undefined || change !== undefined && source.sourceVersion !== change.sourceVersion) return
      const owner = reviewOwner(source.sessionId)
      if (owner === undefined) return
      if (this.databaseRevision === undefined) {
        const receipt = emptyRunFeedback(source)
        if (change === undefined || change.decision === null || change.revision !== 0) {
          result = { status: change === undefined || change.revision === 0 ? 'ok' : 'conflict', receipt }
          return
        }
        // An explicit decision is a real write. Publish the legacy ledger first
        // and keep its original JSON as the existing migration path does.
        const next = createLedgerDocumentV3({
          ...current, revision: current.revision + 1, updatedAt: this.now(),
          migration: migrationForWrite(current.migration),
        })
        await this.publish(next)
        this.document = next
        this.notify(next)
        if (reviewOwner(source.sessionId) !== owner) return
      }
      const resolved = await database.call<RunFeedbackResult>('run-feedback', source, owner, change, this.now())
      if (reviewOwner(source.sessionId) === owner) result = resolved
    })
    return result
  }

  createTaskRunModelMeter(
    input: TaskRunModelInput,
    sessionOwner: (sessionId: string) => string | undefined,
  ): TaskRunModelMeter | undefined {
    const { database, document } = this
    const { rpcId, sessionId, messageId, prompt } = input
    if (!database || !document || this.databaseRevision !== document.revision || !rpcId || !sessionId || !messageId) {
      return undefined
    }
    // Normal chat misses in-memory. Only a matching durably started execution
    // reaches the Worker or hashes the transient input.
    const run = this.runningModelRunIndex(document).get(JSON.stringify([sessionId, rpcId]))
    if (!run) return undefined
    const scope = modelReceiptScope(run.execution)
    if (!scope || run.execution.promptDigest !== createHash('sha256').update(prompt).digest('hex')) return undefined
    const owner = sessionOwner(sessionId)
    if (!owner) return undefined
    const anchor: TaskRunModelAnchor = { taskId: run.taskId, executionId: rpcId, sessionId, messageId, scope, owner }
    return {
      admit: async ({ id, provider, model, tariff }) => {
        // Snapshot settings before queueing the admission.
        const rate = parseRequestTariff(tariff)
        let admitted = false
        await this.enqueue(async () => {
          if (sessionOwner(sessionId) !== owner) return
          admitted = await database.call<boolean>('task-run-model-admit', anchor, { id, provider, model, tariff: rate })
          if (sessionOwner(sessionId) !== owner) admitted = false
        }).catch(() => { admitted = false })
        return admitted
      },
      settle: async result => {
        await this.enqueue(async () => {
          if (sessionOwner(sessionId) === owner) await database.call('task-run-model-settle', anchor, result)
        }).catch(() => {})
      },
    }
  }

  async readAcceptedTaskRunModelCost(
    key: RunFeedbackKey,
    sessionOwner: (sessionId: string) => string | undefined,
    proof: AcceptedTaskRunModelCostProof,
  ): Promise<AcceptedTaskRunModelCost | null | undefined> {
    const database = this.database
    if (!database) return undefined
    const { sourceVersion, revision } = proof
    let result: AcceptedTaskRunModelCost | null | undefined
    await this.enqueue(async () => {
      const current = await this.currentDocument()
      const source = resolveRunFeedbackSource(current.tasks, key)
      if (!source || this.databaseRevision === undefined || source.sourceVersion !== sourceVersion) return
      const owner = sessionOwner(source.sessionId)
      if (!owner) return
      const resolved = await database.call<AcceptedTaskRunModelCost | null | undefined>(
        'accepted-task-run-model-cost', source, owner, { sourceVersion, revision }, this.now(),
      )
      if (sessionOwner(source.sessionId) === owner) result = resolved
    })
    return result
  }

  async taskReviewStats(
    reviewOwner: () => string | undefined,
    change?: TaskReviewModeChange,
    includeSkillOpportunities = false,
  ): Promise<TaskReviewStatsResult> {
    const database = this.database
    let result: TaskReviewStatsResult = { status: 'unavailable' }
    if (database === undefined) return result
    const changingOwner = change === undefined ? undefined : reviewOwner()
    if (change !== undefined) {
      if (changingOwner === undefined) return result
      this.growthConsentGenerations.set(changingOwner, (this.growthConsentGenerations.get(changingOwner) ?? 0) + 1)
    }
    await this.enqueue(async () => {
      const owner = reviewOwner()
      if (owner === undefined || (change !== undefined && owner !== changingOwner)) return
      const resolved = await database.call<TaskReviewStatsResult>('task-review-stats', owner, this.now(), change, includeSkillOpportunities)
      if (reviewOwner() === owner) result = resolved
    })
    return result
  }

  async growthReport(
    reviewOwner: () => string | undefined,
    window: GrowthReportWindow,
    canReadScheduledRun?: (owner: string, run: ScheduledGrowthScope) => boolean,
  ): Promise<TaskBoardGrowthSnapshot | undefined> {
    const database = this.database
    const owner = reviewOwner()
    if (database === undefined || !owner || !isGrowthReportWindow(window)) return undefined
    const { period, startAt, asOf } = window
    const generation = this.growthConsentGenerations.get(owner)
    const isCurrent = () => this.growthConsentGenerations.get(owner) === generation && reviewOwner() === owner
    let snapshot: TaskBoardGrowthSnapshot | undefined
    await this.enqueue(async () => {
      if (!isCurrent()) return
      const data = await database.call<TaskBoardGrowthData | undefined>('growth-report', owner, { period, startAt, asOf }, canReadScheduledRun !== undefined)
      if (data === undefined || !isCurrent()) return
      const { scheduledRuns, ...report } = data
      snapshot = { report, isCurrent }
      if (!scheduledRuns || !canReadScheduledRun) return
      const revision = this.databaseRevision
      snapshot.readAutomation = () => {
        if (!isCurrent() || this.databaseRevision !== revision) return undefined
        const counts = { succeeded: 0, failed: 0 }
        for (const run of scheduledRuns) {
          if (canReadScheduledRun(owner, run)) counts[run.outcome] += 1
        }
        return counts.succeeded + counts.failed > 0 ? counts : undefined
      }
    })
    return snapshot
  }

  async skillCandidates(reviewOwner: () => string | undefined, request: SkillCandidateRequest): Promise<SkillCandidateResult> {
    const database = this.database
    const owner = reviewOwner()
    if (database === undefined || owner === undefined) return { status: 'unavailable' }
    let result: SkillCandidateResult = { status: 'unavailable' }
    await this.enqueue(async () => {
      if (reviewOwner() !== owner) return
      const resolved = await database.call<SkillCandidateResult>('skill-candidates', owner, this.now(), request)
      if (reviewOwner() === owner) result = resolved
    })
    return result
  }

  async skillDistillationEvidence(reviewOwner: () => string | undefined, taskId: string, revision: number): Promise<SkillDistillationEvidence | undefined> {
    const database = this.database
    if (database === undefined) return undefined
    let result: SkillDistillationEvidence | undefined
    await this.enqueue(async () => {
      const owner = reviewOwner()
      if (owner === undefined) return
      const evidence = await database.call<SkillDistillationEvidence | undefined>('skill-distillation-evidence', owner, taskId, revision, this.now())
      if (reviewOwner() === owner) result = evidence
    })
    return result
  }

  async skillAutomation(reviewOwner: () => string | undefined, command: SkillAutomationCommand): Promise<SkillAutomationResult> {
    const database = this.database
    const owner = reviewOwner()
    if (database === undefined || owner === undefined) return { kind: 'unavailable' }
    let result: SkillAutomationResult = { kind: 'unavailable' }
    await this.enqueue(async () => {
      if (reviewOwner() !== owner) return
      const resolved = await database.call<SkillAutomationResult>('skill-automation', owner, this.now(), command)
      if (reviewOwner() === owner) result = resolved
    })
    return result
  }

  async skillOptimization(reviewOwner: () => string | undefined, command: SkillOptimizationCommand): Promise<SkillOptimizationResult> {
    const database = this.database
    const owner = reviewOwner()
    if (database === undefined || owner === undefined) return { kind: 'unavailable' }
    let result: SkillOptimizationResult = { kind: 'unavailable' }
    await this.enqueue(async () => {
      if (reviewOwner() !== owner) return
      const resolved = await database.call<SkillOptimizationResult>('skill-optimization', owner, this.now(), command)
      if (reviewOwner() === owner) result = resolved
    })
    return result
  }

  async skillEvaluations(reviewOwner: () => string | undefined, command: SkillEvaluationCommand): Promise<SkillEvaluationResult> {
    const database = this.database
    const owner = reviewOwner()
    if (database === undefined || owner === undefined) return { kind: 'unavailable' }
    let result: SkillEvaluationResult = { kind: 'unavailable' }
    await this.enqueue(async () => {
      if (reviewOwner() !== owner) return
      const resolved = await database.call<SkillEvaluationResult>('skill-evaluations', owner, this.now(), command)
      if (reviewOwner() === owner) result = resolved
    })
    return result
  }

  async routineModelBudget(
    reviewOwner: () => string | undefined, command: Extract<RoutineModelBudgetCommand, { kind: 'admit' }>,
  ): Promise<RoutineModelAdmission>
  async routineModelBudget(
    reviewOwner: () => string | undefined, command: Extract<RoutineModelBudgetCommand, { kind: 'settle' }>,
  ): Promise<void>
  async routineModelBudget(
    reviewOwner: () => string | undefined, command: Extract<RoutineModelBudgetCommand, { kind: 'list-unsettled' }>,
  ): Promise<RoutineModelUnsettledRow[]>
  async routineModelBudget(
    reviewOwner: () => string | undefined, command: RoutineModelBudgetCommand,
  ): Promise<RoutineModelAdmission | RoutineModelUnsettledRow[] | void> {
    const database = this.database
    const owner = reviewOwner()
    let result: RoutineModelAdmission | RoutineModelUnsettledRow[] | void = command.kind === 'admit'
      ? 'unavailable'
      : command.kind === 'list-unsettled'
        ? []
        : undefined
    if (database === undefined || owner === undefined) return result
    await this.enqueue(async () => {
      if (reviewOwner() !== owner) return
      const resolved = await database.call<RoutineModelAdmission | RoutineModelUnsettledRow[] | void>('routine-model-budget', owner, this.now(), command)
        .catch(error => {
          if (command.kind === 'settle') throw error
          return command.kind === 'list-unsettled' ? [] : ('unavailable' as const)
        })
      if (reviewOwner() === owner) result = resolved
    })
    return result
  }

  async skillReleases(reviewOwner: () => string | undefined, command: SkillReleaseCommand): Promise<SkillReleaseResult> {
    const database = this.database
    const owner = reviewOwner()
    if (database === undefined || owner === undefined) return { kind: 'unavailable' }
    let result: SkillReleaseResult = { kind: 'unavailable' }
    await this.enqueue(async () => {
      if (reviewOwner() !== owner) return
      const resolved = await database.call<SkillReleaseResult>('skill-releases', owner, this.now(), command)
      if (reviewOwner() === owner) result = resolved
    })
    return result
  }

  async recapTaskReviewsIfDue(
    reviewOwner: () => string | undefined,
    allowsIdleWork: () => boolean | Promise<boolean>,
  ): Promise<boolean> {
    const database = this.database
    const owner = reviewOwner()
    if (database === undefined || owner === undefined) return false
    const revision = await database.call<number | undefined>('task-review-recap-due', owner, this.now())
    // Capacity checks can wait for a Runtime response. Leave the task write
    // queue available for foreground edits and consent changes while waiting.
    if (revision === undefined || !await allowsIdleWork()) return false
    let published = false
    await this.enqueue(async () => {
      if (reviewOwner() !== owner) return
      published = await database.call<boolean>('task-review-recap', owner, this.now(), revision)
    })
    return published
  }

  /** Mutation-driven cross-window synchronization; no polling is required. */
  subscribe(listener: (document: TaskLedgerDocumentV3) => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  private runningModelRunIndex(document: TaskLedgerDocumentV3) {
    const previous = this.runningModelRuns.get(document)
    if (previous) return previous
    const index = new Map<string, { taskId: string; execution: ExecutionRecord } | null>()
    for (const task of document.tasks) {
      for (const execution of task.executions) {
        if (!execution.sessionId || !isRunningModelReceiptExecution(execution)) continue
        const key = JSON.stringify([execution.sessionId, execution.id])
        index.set(key, index.has(key) ? null : { taskId: task.id, execution })
      }
    }
    this.runningModelRuns.set(document, index)
    return index
  }

  private async enqueue(operation: () => Promise<void>): Promise<void> {
    const next = this.queue.then(operation, operation)
    this.queue = next.catch(() => {})
    return next
  }

  private async currentDocument(): Promise<TaskLedgerDocumentV3> {
    if (this.database) {
      const revision = await this.database.call<number | undefined>('revision')
      if (revision !== this.databaseRevision || !this.document) {
        // An external publisher may have deleted and restored an identical task.
        this.deliveryGenerations.clear()
        this.document = await this.database.call<TaskLedgerDocumentV3 | undefined>('load')
        this.databaseRevision = this.document?.revision
      }
    }
    return this.document ?? this.loadWithoutQueue()
  }

  private async loadWithoutQueue(): Promise<TaskLedgerDocumentV3> {
    if (this.document !== undefined) return this.document
    const raw = await readText(this.options.path)
    const inspection = raw === undefined ? undefined : inspectLedgerDocumentV3(raw)
    if (inspection?.kind === 'future-major') throw new TaskLedgerUnsupportedMajorError(inspection.schemaVersion)
    const parsed = inspection?.kind === 'valid' ? inspection.document : undefined
    if (parsed !== undefined) {
      this.document = parsed
      return parsed
    }
    if (raw !== undefined) return this.emptyLedgerForInvalidV3()
    return this.loadLegacyV2()
  }

  private emptyLedgerForInvalidV3(): TaskLedgerDocumentV3 {
    const at = this.now()
    const fallback = migrateV2DocumentToV3(
      { schemaVersion: 2, revision: 0, updatedAt: at, tasks: [] },
      at,
      { status: 'failed', at, marker: TASK_BOARD_V3_MIGRATION_MARKER, reason: 'invalid-v3' },
    )
    this.document = fallback
    return structuredClone(fallback)
  }

  private async loadLegacyV2(): Promise<TaskLedgerDocumentV3> {
    const v2Path = this.options.v2Path ?? this.options.path.replace(/tasks-v3\.json$/u, 'tasks-v2.json')
    const v2Raw = await readText(v2Path)
    const v2 = v2Raw === undefined ? undefined : parseLedgerDocumentV2(v2Raw)
    const at = this.now()
    const fallback = migrateV2DocumentToV3(
      v2 ?? { schemaVersion: 2, revision: 0, updatedAt: at, tasks: [] },
      at,
      {
        status: v2 === undefined ? 'not-needed' : 'pending-write',
        at,
        marker: TASK_BOARD_V3_MIGRATION_MARKER,
        ...(v2Raw !== undefined && v2 === undefined ? { reason: 'invalid-v2' } : {}),
      },
    )
    this.document = fallback
    return structuredClone(fallback)
  }

  private async publish(document: TaskLedgerDocumentV3, growthReceipts?: readonly ScheduledGrowthReceipt[]): Promise<void> {
    if (this.database) {
      try {
        await this.database.call('publish', this.databaseRevision, document, growthReceipts)
        this.databaseRevision = document.revision
        return
      } catch (error) {
        if ((error as { code?: string }).code === 'task-ledger-conflict') {
          const current = await this.currentDocument()
          throw new TaskLedgerRevisionConflictError(structuredClone(current))
        }
        throw error
      }
    }
    await publishJsonLedger(this.options.path, 'tasks-v3', this.randomId, ledgerForStorage(document), raw => {
      const verified = parseLedgerDocumentV3(raw)
      return verified !== undefined && ledgerDocumentV3Hash(verified) === ledgerDocumentV3Hash(document)
    }, 'task-board v3 temporary ledger verification failed')
  }

  private notify(document: TaskLedgerDocumentV3): void {
    if (this.deliveryGenerations.size) {
      const live = new Map<string, { identity: string; nonce: string }>()
      for (const task of document.tasks) {
        const entry = this.deliveryGenerations.get(task.id)
        if (!entry) { live.delete(task.id); continue }
        this.deliveryGenerations.delete(task.id)
        if (entry.identity === deliveryIdentity(task)) live.set(task.id, entry)
      }
      this.deliveryGenerations = live
    }
    for (const listener of [...this.listeners]) {
      try {
        listener(structuredClone(document))
      } catch {
        // A browser/SSE observer must never break the authoritative write.
      }
    }
  }
}

function migrationForWrite(migration: TaskLedgerDocumentV3['migration']): TaskLedgerDocumentV3['migration'] {
  if (migration?.status !== 'pending-write') return migration
  return { ...migration, status: 'complete' }
}

function isDocument(value: unknown): value is TaskLedgerDocumentV3 {
  return typeof value === 'object' && value !== null && (value as { schemaVersion?: unknown }).schemaVersion === 3
}

async function readText(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return undefined
    throw error
  }
}

/** Backwards-compatible name for callers that treat the v3 store as the HostTaskStore. */
export const HostTaskStore = HostTaskStoreV3
