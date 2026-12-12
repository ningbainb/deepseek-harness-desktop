/**
 * Task persistence: a small storage seam shared by local and Host backends.
 *
 * Desktop 2.4 prefers the profile-isolated Host file backend. Browser v1
 * localStorage remains the offline/unsupported-host fallback and is retained
 * after a verified copy so downgrade and recovery stay possible.
 *
 * The seam keeps the controller independent of transport; tests exercise the
 * in-memory, localStorage, remote Host, and atomic Host-file implementations.
 */
import { isValidCron, isValidTimeZone } from './schedule.ts'
import { isIsolationMode, normalizeRuntimeProviderEvidence, normalizeTaskRun, type Evidence } from './runs.ts'
import type {
  ExecutionRecord, ScheduleLease, ScheduleRule, TaskRecord, TaskStatus, TurnBoundary,
  WorkflowApprovalMode, WorkflowDefinition, WorkflowRecoveryAction, WorkflowTriggerKind,
} from './tasks.ts'
import { draftHints, isTaskStatus } from './tasks.ts'

/** Persistence seam for the task ledger. */
export interface TaskStore {
  /** Read the persisted ledger (empty when nothing is stored yet). */
  load(): TaskRecord[] | Promise<TaskRecord[]>
  /** Optional checked read for recovery without an empty-on-error fallback. */
  loadChecked?(): TaskRecord[] | Promise<TaskRecord[]>
  /** Persist the whole ledger (replaces the stored document). */
  save(tasks: readonly TaskRecord[]): void | Promise<void>
  /** Publish tasks and new derived Evidence together when they share a Host ledger. */
  saveWithEvidence?(tasks: readonly TaskRecord[], evidence: readonly Evidence[]): Promise<readonly Evidence[]>
  /** Optional checked write for legacy backends whose save contract cannot throw. */
  saveChecked?(tasks: readonly TaskRecord[]): void | Promise<void>
  /** Drop the persisted ledger (leaves the in-memory state alone). */
  clear(): void | Promise<void>
  /**
   * Subscribe to ledger changes written by ANOTHER tab of the same origin
   * (browser storage events). The board controller reloads the ledger on
   * such a change, so a task deleted in one tab cannot keep firing (or be
   * written back) from the stale in-memory copy of another tab. No-op when
   * the backend has no cross-instance channel (in-memory store).
   */
  subscribeExternal?(listener: () => void): () => void
}

/** Storage key for the task ledger document. */
export const DEFAULT_STORAGE_KEY = 'dsh.taskBoard.v1'

/** Host-file document version introduced in Desktop 2.4. */
export const TASK_LEDGER_SCHEMA_VERSION = 2 as const

/** Profile-isolated Host-file envelope. */
export interface TaskLedgerDocumentV2 {
  schemaVersion: typeof TASK_LEDGER_SCHEMA_VERSION
  revision: number
  updatedAt: number
  tasks: TaskRecord[]
}

/** Structural shape of the storage event fired in sibling tabs (DOM-free). */
export interface StorageChangeEvent {
  key: string | null
}

/** The event-target face the store needs for cross-tab notifications. */
export interface StorageEvents {
  addEventListener(type: 'storage', listener: (event: StorageChangeEvent) => void): void
  removeEventListener(type: 'storage', listener: (event: StorageChangeEvent) => void): void
}

/**
 * Structural row check with the status left unvalidated (see {@link parseLedger}).
 * The `schedule` field is deliberately NOT checked here: a malformed schedule
 * never drops the task row — {@link normalizeSchedule} repairs or drops the
 * schedule alone.
 */
function isTaskRecordShape(value: unknown): value is Omit<TaskRecord, 'status'> & { status: unknown } {
  if (typeof value !== 'object' || value === null) return false
  const record = value as Record<string, unknown>
  if (typeof record.id !== 'string' || record.id === '') return false
  if (record.personalRoutineOwner !== undefined && (typeof record.personalRoutineOwner !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u.test(record.personalRoutineOwner))) return false
  if (typeof record.title !== 'string') return false
  if (typeof record.description !== 'string') return false
  if (typeof record.prompt !== 'string') return false
  if (typeof record.createdAt !== 'number') return false
  if (typeof record.updatedAt !== 'number') return false
  if (record.projectId !== undefined && typeof record.projectId !== 'string') return false
  if (record.isolationMode !== undefined && !isIsolationMode(record.isolationMode)) return false
  if (record.runs !== undefined && (!Array.isArray(record.runs) || record.runs.some(run => normalizeTaskRun(run) === undefined))) return false
  if (!Array.isArray(record.executions)) return false
  for (const execution of record.executions) {
    if (typeof execution !== 'object' || execution === null) return false
    const entry = execution as Record<string, unknown>
    if (typeof entry.id !== 'string') return false
    if (entry.runId !== undefined && typeof entry.runId !== 'string') return false
    if (entry.workspaceId !== undefined && typeof entry.workspaceId !== 'string') return false
    if (entry.sessionId !== undefined && typeof entry.sessionId !== 'string') return false
    if (typeof entry.startedAt !== 'number') return false
    if (entry.endedAt !== undefined && typeof entry.endedAt !== 'number') return false
    if (entry.finishedAt !== undefined && typeof entry.finishedAt !== 'number') return false
    if (entry.result !== undefined && entry.result !== 'succeeded' && entry.result !== 'failed' && entry.result !== 'cancelled') return false
    if (entry.error !== undefined && typeof entry.error !== 'string') return false
  }
  return true
}

/** A task record is structurally valid if it round-trips through the UI. */
export function isTaskRecord(value: unknown): value is TaskRecord {
  return isTaskRecordShape(value) && isTaskStatus(value.status)
}

/** Normalize an unknown persisted status back into the closed status union. */
function normalizeStatus(status: unknown): TaskStatus {
  return isTaskStatus(status) ? status : 'todo'
}

function normalizeTurnBoundary(value: unknown): TurnBoundary | undefined {
  if (!value || typeof value !== 'object') return undefined
  const { seq, count } = value as { seq?: unknown; count?: unknown }
  if (typeof seq === 'number' && Number.isSafeInteger(seq) && seq >= 0) return { seq }
  if (typeof count === 'number' && Number.isSafeInteger(count) && count >= 0) return { count }
  return undefined
}

function normalizeExecutionRecord(value: unknown): ExecutionRecord | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const entry = value as Record<string, unknown>
  if (typeof entry.id !== 'string'
    || (entry.runId !== undefined && typeof entry.runId !== 'string')
    || (entry.workspaceId !== undefined && typeof entry.workspaceId !== 'string')
    || (entry.sessionId !== undefined && typeof entry.sessionId !== 'string')
    || typeof entry.startedAt !== 'number'
    || (entry.endedAt !== undefined && typeof entry.endedAt !== 'number')
    || (entry.finishedAt !== undefined && typeof entry.finishedAt !== 'number')
    || (entry.result !== undefined && entry.result !== 'succeeded' && entry.result !== 'failed' && entry.result !== 'cancelled')
    || (entry.error !== undefined && typeof entry.error !== 'string')) return undefined
  const turnBoundary = normalizeTurnBoundary(entry.turnBoundary)
  const promptDigest = typeof entry.promptDigest === 'string' && /^[0-9a-f]{64}$/u.test(entry.promptDigest)
    ? entry.promptDigest : undefined
  const hostDispatchId = typeof entry.hostDispatchId === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u.test(entry.hostDispatchId)
    ? entry.hostDispatchId : undefined
  return {
    id: entry.id,
    ...(entry.runId === undefined ? {} : { runId: entry.runId }),
    ...(entry.workspaceId === undefined ? {} : { workspaceId: entry.workspaceId }),
    ...(promptDigest === undefined ? {} : { promptDigest }),
    sessionId: entry.sessionId as string | undefined,
    ...(turnBoundary === undefined ? {} : { turnBoundary }),
    ...(hostDispatchId === undefined ? {} : { hostDispatchId }),
    ...(typeof entry.browserScheduledAt === 'number' && Number.isSafeInteger(entry.browserScheduledAt)
      && entry.browserScheduledAt >= 0 && entry.browserScheduledAt <= entry.startedAt
      ? { browserScheduledAt: entry.browserScheduledAt } : {}),
    startedAt: entry.startedAt,
    endedAt: entry.endedAt as number | undefined,
    ...(entry.finishedAt === undefined ? {} : { finishedAt: entry.finishedAt as number }),
    result: entry.result as ExecutionRecord['result'],
    error: entry.error === undefined ? undefined : (entry.error as string).slice(0, 4_000),
  }
}

/**
 * Pick only the published task fields when reading or writing persistence.
 * This deliberately ignores additive/unknown fields from newer builds: a
 * board ledger must never become a side channel for session or tool content.
 */
export function normalizeTaskRecord(value: unknown): TaskRecord | undefined {
  if (!isTaskRecordShape(value)) return undefined
  const record = value as Record<string, unknown>
  const validWorkspace = (id: unknown): id is string => typeof id === 'string' && id.length <= 256 && id.trim().length > 0
  if (record.pinnedWorkspace !== undefined && !validWorkspace(record.pinnedWorkspace)) return undefined
  if (record.scheduleUsesRunDate !== undefined && (record.scheduleUsesRunDate !== true || !record.pinnedWorkspace)) return undefined
  const journal: NonNullable<TaskRecord['journal']> = []
  if (record.journal !== undefined) {
    if (!Array.isArray(record.journal) || record.journal.length > 32) return undefined
    for (const note of record.journal) {
      if (!note || !Number.isSafeInteger(note.at) || note.at < 0 || !['next', 'decision', 'reference'].includes(note.kind)
        || typeof note.text !== 'string' || !note.text.trim() || note.text.length > 600
        || (note.workspaceId !== undefined && !validWorkspace(note.workspaceId))) return undefined
      journal.push({ at: note.at, kind: note.kind, text: note.text, ...(note.workspaceId ? { workspaceId: note.workspaceId } : {}) })
    }
  }
  const executions = (record.executions as unknown[]).map(normalizeExecutionRecord)
  if (executions.some((entry) => entry === undefined)) return undefined
  const runs = Array.isArray(record.runs)
    ? record.runs.flatMap(run => {
      const normalized = normalizeTaskRun(run)
      return normalized === undefined ? [] : [normalized]
    })
    : undefined
  if (Array.isArray(record.runs) && runs?.length !== record.runs.length) return undefined
  const task: TaskRecord = {
    id: record.id as string,
    title: record.title as string,
    description: record.description as string,
    prompt: record.prompt as string,
    status: normalizeStatus(record.status),
    createdAt: record.createdAt as number,
    updatedAt: record.updatedAt as number,
    executions: executions as ExecutionRecord[],
    ...draftHints(record),
    ...(record.pinnedWorkspace ? { pinnedWorkspace: record.pinnedWorkspace } : {}),
    ...(record.scheduleUsesRunDate === true ? { scheduleUsesRunDate: true as const } : {}),
    ...(journal.length ? { journal } : {}),
    ...(record.projectId === undefined ? {} : { projectId: record.projectId as string }),
    ...(typeof record.personalRoutineOwner === 'string' ? { personalRoutineOwner: record.personalRoutineOwner } : {}),
    ...(record.isolationMode === undefined ? {} : { isolationMode: record.isolationMode as TaskRecord['isolationMode'] }),
    ...(runs === undefined ? {} : { runs }),
    ...(normalizeSchedule(record.schedule) === undefined ? {} : { schedule: normalizeSchedule(record.schedule) }),
    ...(normalizeWorkflow(record.workflow) === undefined ? {} : { workflow: normalizeWorkflow(record.workflow) }),
  }
  if (task.pinnedWorkspace && task.schedule?.enabled && !canResumeBoundSchedule(task, task.schedule)) {
    task.schedule.enabled = false
  }
  return task
}

const TRIGGER_KINDS = new Set<WorkflowTriggerKind>(['manual', 'cron', 'folder-change', 'web-change', 'task-state'])
const APPROVAL_MODES = new Set<WorkflowApprovalMode>(['auto', 'before-run', 'before-write'])
const RECOVERY_ACTIONS = new Set<WorkflowRecoveryAction>(['pause', 'notify', 'fallback-prompt'])

function normalizeWorkflow(value: unknown): WorkflowDefinition | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const row = value as Record<string, unknown>
  const rawTrigger = typeof row.trigger === 'object' && row.trigger !== null ? row.trigger as Record<string, unknown> : undefined
  if (!rawTrigger || typeof rawTrigger.kind !== 'string' || !TRIGGER_KINDS.has(rawTrigger.kind as WorkflowTriggerKind)) {
    return undefined
  }
  const kind = rawTrigger.kind as WorkflowTriggerKind
  const trigger: WorkflowDefinition['trigger'] = { kind }
  if (kind === 'cron' && typeof rawTrigger.cron === 'string' && isValidCron(rawTrigger.cron)) {
    trigger.cron = rawTrigger.cron.trim()
  }
  if (kind === 'folder-change' && typeof rawTrigger.folderPath === 'string' && rawTrigger.folderPath.trim() !== '') {
    trigger.folderPath = rawTrigger.folderPath.trim().slice(0, 512)
  }
  if (kind === 'web-change' && typeof rawTrigger.url === 'string' && /^https:\/\//iu.test(rawTrigger.url.trim())) {
    trigger.url = rawTrigger.url.trim().slice(0, 1024)
    if (typeof rawTrigger.intervalMinutes === 'number' && Number.isSafeInteger(rawTrigger.intervalMinutes)
      && rawTrigger.intervalMinutes >= 15 && rawTrigger.intervalMinutes <= 10_080) {
      trigger.intervalMinutes = rawTrigger.intervalMinutes
    }
  }
  if (kind === 'task-state') {
    if (typeof rawTrigger.sourceTaskId === 'string' && rawTrigger.sourceTaskId.trim() !== '') {
      trigger.sourceTaskId = rawTrigger.sourceTaskId.trim().slice(0, 128)
    }
    if (rawTrigger.onTaskState === 'done' || rawTrigger.onTaskState === 'failed') {
      trigger.onTaskState = rawTrigger.onTaskState
    }
  }

  const rawBudget = typeof row.budget === 'object' && row.budget !== null ? row.budget as Record<string, unknown> : {}
  const budget: WorkflowDefinition['budget'] = {}
  if (typeof rawBudget.maxRequests === 'number' && Number.isSafeInteger(rawBudget.maxRequests) && rawBudget.maxRequests > 0 && rawBudget.maxRequests <= 500) {
    budget.maxRequests = rawBudget.maxRequests
  }
  if (typeof rawBudget.maxTokens === 'number' && Number.isSafeInteger(rawBudget.maxTokens) && rawBudget.maxTokens >= 1_000 && rawBudget.maxTokens <= 50_000_000) {
    budget.maxTokens = rawBudget.maxTokens
  }
  if (typeof rawBudget.maxCostUsd === 'number' && Number.isFinite(rawBudget.maxCostUsd) && rawBudget.maxCostUsd > 0 && rawBudget.maxCostUsd <= 1_000) {
    budget.maxCostUsd = Math.round(rawBudget.maxCostUsd * 10_000) / 10_000
  }

  const rawApproval = typeof row.approval === 'object' && row.approval !== null ? row.approval as Record<string, unknown> : {}
  const approvalMode: WorkflowApprovalMode = typeof rawApproval.mode === 'string' && APPROVAL_MODES.has(rawApproval.mode as WorkflowApprovalMode)
    ? rawApproval.mode as WorkflowApprovalMode
    : 'before-write'

  const rawRecovery = typeof row.recovery === 'object' && row.recovery !== null ? row.recovery as Record<string, unknown> : {}
  const maxRetries = typeof rawRecovery.maxRetries === 'number' && Number.isSafeInteger(rawRecovery.maxRetries)
    ? Math.max(0, Math.min(5, rawRecovery.maxRetries))
    : 1
  const backoffSeconds = typeof rawRecovery.backoffSeconds === 'number' && Number.isSafeInteger(rawRecovery.backoffSeconds)
    ? Math.max(5, Math.min(3600, rawRecovery.backoffSeconds))
    : 30
  const onFailure: WorkflowRecoveryAction = typeof rawRecovery.onFailure === 'string' && RECOVERY_ACTIONS.has(rawRecovery.onFailure as WorkflowRecoveryAction)
    ? rawRecovery.onFailure as WorkflowRecoveryAction
    : 'notify'
  const fallbackPrompt = onFailure === 'fallback-prompt' && typeof rawRecovery.fallbackPrompt === 'string' && rawRecovery.fallbackPrompt.trim() !== ''
    ? rawRecovery.fallbackPrompt.trim().slice(0, 1024)
    : undefined

  return {
    trigger,
    budget,
    approval: { mode: approvalMode },
    recovery: {
      maxRetries,
      backoffSeconds,
      onFailure,
      ...(fallbackPrompt === undefined ? {} : { fallbackPrompt }),
    },
    ...(typeof row.intentSummary === 'string' && row.intentSummary.trim() !== '' ? { intentSummary: row.intentSummary.trim().slice(0, 240) } : {}),
    ...(typeof row.compiledAt === 'number' && Number.isFinite(row.compiledAt) ? { compiledAt: row.compiledAt } : {}),
  }
}

/**
 * Repair a persisted schedule rule: drop rules without a usable cron string,
 * coerce booleans/numbers, and leave `nextRunAt`/`lastTriggeredAt` undefined
 * when missing (a fresh recompute or the next tick fixes them).
 */
function normalizeSchedule(schedule: unknown): ScheduleRule | undefined {
  if (typeof schedule !== 'object' || schedule === null) return undefined
  const rule = schedule as Record<string, unknown>
  // Reject (drop) a schedule whose cron is not a well-formed 5-field
  // expression: a malformed rule would otherwise linger as a never-firing
  // schedule instead of being dropped for later repair.
  if (typeof rule.cron !== 'string') return undefined
  if (rule.cron.trim() === '' || !isValidCron(rule.cron)) return undefined
  const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)
  const lease = normalizeScheduleLease(rule.lease)
  const lastFailure = normalizeScheduleFailure(rule.lastFailure)
  const timezone = typeof rule.timezone === 'string' && isValidTimeZone(rule.timezone) ? rule.timezone : undefined
  const misfirePolicy = rule.misfirePolicy === 'run-once' || rule.misfirePolicy === 'skip' ? rule.misfirePolicy : undefined
  const runningPolicy = rule.runningPolicy === 'queue-next' || rule.runningPolicy === 'skip' ? rule.runningPolicy : undefined
  return {
    enabled: rule.enabled === true,
    cron: rule.cron,
    nextRunAt: finite(rule.nextRunAt) ? rule.nextRunAt : undefined,
    lastTriggeredAt: finite(rule.lastTriggeredAt) ? rule.lastTriggeredAt : undefined,
    ...(timezone === undefined ? {} : { timezone }),
    ...(misfirePolicy === undefined ? {} : { misfirePolicy }),
    ...(runningPolicy === undefined ? {} : { runningPolicy }),
    ...(typeof rule.lastRunId === 'string' && rule.lastRunId.length <= 128 ? { lastRunId: rule.lastRunId } : {}),
    ...(finite(rule.lastScheduledAt) ? { lastScheduledAt: rule.lastScheduledAt } : {}),
    ...(finite(rule.queuedAt) ? { queuedAt: rule.queuedAt } : {}),
    ...(lease === undefined ? {} : { lease }),
    ...(typeof rule.providerEvidence === 'object' && rule.providerEvidence !== null ? { providerEvidence: normalizeRuntimeProviderEvidence(rule.providerEvidence) } : {}),
    ...(lastFailure === undefined ? {} : { lastFailure }),
  }
}

function normalizeScheduleLease(value: unknown): ScheduleLease | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const row = value as Record<string, unknown>
  if (typeof row.ownerId !== 'string' || row.ownerId.length === 0 || row.ownerId.length > 128) return undefined
  if (typeof row.acquiredAt !== 'number' || !Number.isFinite(row.acquiredAt)) return undefined
  if (typeof row.renewedAt !== 'number' || !Number.isFinite(row.renewedAt)) return undefined
  if (typeof row.expiresAt !== 'number' || !Number.isFinite(row.expiresAt)) return undefined
  if (row.expiresAt < row.acquiredAt) return undefined
  return { ownerId: row.ownerId, acquiredAt: row.acquiredAt, renewedAt: row.renewedAt, expiresAt: row.expiresAt }
}

function normalizeScheduleFailure(value: unknown): ScheduleRule['lastFailure'] | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const row = value as Record<string, unknown>
  if (typeof row.at !== 'number' || !Number.isFinite(row.at)) return undefined
  if (typeof row.executionKey !== 'string' || row.executionKey.length === 0 || row.executionKey.length > 128) return undefined
  if (typeof row.message !== 'string' || row.message.length === 0) return undefined
  return { at: row.at, executionKey: row.executionKey, message: row.message.slice(0, 500) }
}

/** Browser-safe consistency check for serialized ledger data. */
export function ledgerChecksum(text: string): string {
  let hash = 0x811c9dc5
  for (const character of text) {
    hash ^= character.charCodeAt(0)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(16).padStart(8, '0')
}

/** A downgrade must never run a workspace-bound prompt in the last open workspace.
 * The marker detects a detached or edited rule. It does not confer access. */
function canResumeBoundSchedule(task: TaskRecord, rule: ScheduleRule): boolean {
  return !!task.pinnedWorkspace && task.pinnedWorkspace !== 'legacy' && task.pinnedWorkspace !== 'shared'
    && task.personalRoutineOwner === undefined && task.projectId === undefined && task.isolationMode !== 'git-worktree'
    && rule.nextRunAt !== undefined && Number.isSafeInteger(rule.nextRunAt) && rule.nextRunAt >= 0
}

function workspaceActivation(task: TaskRecord, rule: ScheduleRule): string | undefined {
  if (!canResumeBoundSchedule(task, rule)) return
  return 'v1-' + ledgerChecksum(JSON.stringify([
    task.id, task.createdAt, task.pinnedWorkspace, task.scheduleUsesRunDate, task.title, task.prompt,
    rule.cron, rule.timezone, rule.nextRunAt, rule.lastTriggeredAt, rule.misfirePolicy, rule.runningPolicy,
  ]))
}

/** Encode only at persistence boundaries. Live tasks and their timers stay untouched. */
export function taskForStorage(task: TaskRecord): TaskRecord {
  if (!task.pinnedWorkspace || !task.schedule) return task
  const schedule: ScheduleRule & { workspaceActivation?: string } = { ...task.schedule, enabled: false }
  if (task.schedule.enabled) schedule.workspaceActivation = workspaceActivation(task, task.schedule)
  else delete schedule.workspaceActivation
  return { ...task, schedule }
}

export function ledgerForStorage<T extends { tasks: readonly TaskRecord[] }>(document: T) {
  return { ...document, tasks: document.tasks.map(taskForStorage) }
}

/** Parse + validate a persisted ledger document; invalid rows are dropped. */
export function parseLedger(raw: string | null): TaskRecord[] {
  if (raw === null) return []
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (error) {
    console.error('[dsh-task-board] persisted task ledger is not valid JSON; starting empty', error)
    return []
  }
  if (!Array.isArray(parsed)) {
    console.error('[dsh-task-board] persisted task ledger is not an array; starting empty')
    return []
  }
  const tasks: TaskRecord[] = []
  for (const row of parsed) {
    // Status is normalized (an unknown status from a future version lands in
    // todo instead of dropping the row); the schedule is repaired field by
    // field; every other field must be valid.
    if (!isTaskRecordShape(row)) {
      console.warn('[dsh-task-board] dropping invalid task row from persisted ledger', row)
      continue
    }
    const task = normalizeTaskRecord(row)
    const stored = row.schedule as (ScheduleRule & { workspaceActivation?: unknown }) | undefined
    if (task?.schedule && (task.pinnedWorkspace || stored?.workspaceActivation !== undefined)) {
      const marker = stored?.workspaceActivation
      task.schedule.enabled = stored?.enabled === false && typeof marker === 'string'
        && marker === workspaceActivation(task, task.schedule)
    }
    if (task !== undefined) tasks.push(task)
  }
  return tasks
}

/** Parse a v2 Host document; malformed envelopes are rejected, not repaired in place. */
export function parseLedgerDocumentV2(raw: string): TaskLedgerDocumentV2 | undefined {
  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch {
    return undefined
  }
  if (typeof value !== 'object' || value === null) return undefined
  const document = value as Record<string, unknown>
  if (document.schemaVersion !== TASK_LEDGER_SCHEMA_VERSION) return undefined
  if (!Number.isSafeInteger(document.revision) || (document.revision as number) < 0) return undefined
  if (typeof document.updatedAt !== 'number' || !Number.isFinite(document.updatedAt)) return undefined
  if (!Array.isArray(document.tasks)) return undefined
  const tasks = parseLedger(JSON.stringify(document.tasks))
  if (tasks.length !== document.tasks.length) return undefined
  return {
    schemaVersion: TASK_LEDGER_SCHEMA_VERSION,
    revision: document.revision as number,
    updatedAt: document.updatedAt,
    tasks,
  }
}

/** Create one clone-safe Host document. */
export function createLedgerDocumentV2(
  tasks: readonly TaskRecord[],
  revision: number,
  updatedAt: number,
): TaskLedgerDocumentV2 {
  return {
    schemaVersion: TASK_LEDGER_SCHEMA_VERSION,
    revision,
    updatedAt,
    tasks: tasks.flatMap(task => {
      const normalized = normalizeTaskRecord(task)
      return normalized === undefined ? [] : [normalized]
    }),
  }
}

/** localStorage-backed store (the browser backend). */
export class LocalStorageTaskStore implements TaskStore {
  private writeError: unknown
  private readonly key: string
  private readonly storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | undefined
  private readonly events: StorageEvents | undefined
  /**
   * @param key - storage key for the ledger document.
   * @param storage - storage backend (defaults to the global localStorage; tests inject fakes).
   * @param events - storage-event target for cross-tab notifications (defaults
   *   to the browser global; undefined in non-browser runtimes, where the
   *   subscription becomes a no-op).
   */
  constructor(
    key: string = DEFAULT_STORAGE_KEY,
    storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | undefined = globalThis.localStorage,
    events: StorageEvents | undefined = typeof (globalThis as { addEventListener?: unknown }).addEventListener === 'function'
      ? (globalThis as unknown as StorageEvents)
      : undefined,
  ) {
    this.key = key
    this.storage = storage
    this.events = events
  }

  load(): TaskRecord[] {
    if (this.storage === undefined) return []
    try {
      return parseLedger(this.storage.getItem(this.key))
    } catch (error) {
      // Storage read failures (private mode, quota) degrade to an empty ledger,
      // never break the board.
      console.error('[dsh-task-board] task ledger read failed; starting empty', error)
      return []
    }
  }

  save(tasks: readonly TaskRecord[]): void {
    this.writeError = undefined
    if (this.storage === undefined) { this.writeError = new Error('task storage unavailable'); return }
    try {
      this.storage.setItem(this.key, JSON.stringify(tasks.map(taskForStorage)))
    } catch (error) {
      this.writeError = error
      // Write failures only skip persistence; in-memory state stays live.
      console.error('[dsh-task-board] task ledger write failed (persistence skipped)', error)
    }
  }

  loadChecked(): TaskRecord[] {
    if (this.storage === undefined) throw new Error('task storage unavailable')
    const raw = this.storage.getItem(this.key)
    if (raw !== null && !Array.isArray(JSON.parse(raw))) throw new Error('task ledger is invalid')
    return parseLedger(raw)
  }

  saveChecked(tasks: readonly TaskRecord[]): void {
    this.save(tasks)
    if (this.writeError !== undefined) throw this.writeError
  }

  clear(): void {
    if (this.storage === undefined) return
    try {
      this.storage.removeItem(this.key)
    } catch (error) {
      console.error('[dsh-task-board] task ledger clear failed', error)
    }
  }

  /**
   * Cross-tab change subscription (see {@link TaskStore.subscribeExternal}).
   * The browser fires the storage event in every OTHER tab of the same origin
   * when one tab writes; a null key means the whole storage was cleared. Both
   * cases reload the ledger here; unrelated keys are ignored.
   */
  subscribeExternal(listener: () => void): () => void {
    if (this.events === undefined) return () => {}
    const onStorage = (event: StorageChangeEvent): void => {
      if (event.key !== null && event.key !== this.key) return
      listener()
    }
    this.events.addEventListener('storage', onStorage)
    return () => { this.events?.removeEventListener('storage', onStorage) }
  }
}

/** In-memory backend (tests, and a fallback when storage is unavailable). */
export class InMemoryTaskStore implements TaskStore {
  private ledger: TaskRecord[] = []

  load(): TaskRecord[] {
    return this.ledger.map(task => ({ ...task, executions: [...task.executions] }))
  }

  save(tasks: readonly TaskRecord[]): void {
    this.ledger = tasks.map(task => ({ ...task, executions: [...task.executions] }))
  }

  clear(): void {
    this.ledger = []
  }
}
