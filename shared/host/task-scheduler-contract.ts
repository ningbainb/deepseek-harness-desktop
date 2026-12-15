/** The task execution fields and decision shared by Host and browser scheduling. */
const EFFECTIVE_ISOLATION_MODES = ['shared-workspace', 'git-worktree'] as const

export type HostSchedulerIsolationMode = (typeof EFFECTIVE_ISOLATION_MODES)[number]
export type IsolationMode = 'inherit' | HostSchedulerIsolationMode
export type TaskExecutionOutcome = 'succeeded' | 'failed' | 'cancelled'

/** Rolling request allowance shared by personal routines and skill evaluations. */
export const BACKGROUND_MODEL_REQUEST_LIMIT = 48
export const BACKGROUND_MODEL_BUDGET_WINDOW_MS = 24 * 60 * 60_000
export const PERSONAL_ROUTINE_REQUEST_ALLOWANCE_EXHAUSTED = 'PERSONAL_ROUTINE_REQUEST_ALLOWANCE_EXHAUSTED'
export const PERSONAL_ROUTINE_REQUEST_ALLOWANCE_UNAVAILABLE = 'PERSONAL_ROUTINE_REQUEST_ALLOWANCE_UNAVAILABLE'

export interface RoutineModelRequest {
  id: string
  /** Mutually exclusive reviewer claims for the first admission of a delivery run. */
  deliveryClaimIds?: readonly string[]
  executionKey: string
  sessionId: string
  provider: string
  model: string
}

export interface RoutineModelUsage {
  inputTokens: number
  outputTokens: number
  totalTokens?: number
  cacheReadTokens?: number
  cacheWriteTokens?: number
  reasoningTokens?: number
}

export interface RoutineModelRequestSettlement {
  id: string
  outcome: 'completed' | 'truncated' | 'failed' | 'cancelled'
  usage?: RoutineModelUsage
}

export interface RoutineModelBudget {
  admit(request: RoutineModelRequest): Promise<'admitted' | 'exhausted' | 'unavailable'>
  settle(result: RoutineModelRequestSettlement): Promise<void>
}

export type RoutineModelBudgetSource = (owner: string) => RoutineModelBudget | undefined

export interface ScheduledTask {
  /** The prompt sent to the runtime. */
  prompt: string
  /** Identifier of the task's project in the ledger. */
  projectId?: string
  /** Profile owner for a Host-only personal routine. */
  personalRoutineOwner?: string
  /** An absent choice inherits the project or the legacy shared default. */
  isolationMode?: IsolationMode
}

export interface ScheduledProject {
  /** Runtime-provider workspace identifier. */
  workspaceId: string
  defaultIsolation: HostSchedulerIsolationMode
}

/** Serializable boundary for sharing admission decisions with the browser. */
export interface HostSchedulerTaskOwnership {
  /** Legacy tasks without a project stay with the browser. */
  requiresProject: boolean
  /** Explicit personal routines can run in the profile workspace. */
  supportsPersonalRoutines?: boolean
  /** Empty prompts stay with the browser. */
  requiresPrompt: boolean
  supportedIsolationModes: readonly HostSchedulerIsolationMode[]
}

export function isIsolationMode(value: unknown): value is IsolationMode {
  return value === 'inherit' || isHostSchedulerIsolationMode(value)
}

export function isHostSchedulerIsolationMode(value: unknown): value is HostSchedulerIsolationMode {
  return EFFECTIVE_ISOLATION_MODES.some(mode => mode === value)
}

export function effectiveScheduledTaskIsolation(
  task: Pick<ScheduledTask, 'isolationMode'>,
  project: Pick<ScheduledProject, 'defaultIsolation'> | undefined,
): HostSchedulerIsolationMode {
  if (isHostSchedulerIsolationMode(task.isolationMode)) return task.isolationMode
  return project?.defaultIsolation ?? 'shared-workspace'
}

export function canHostSchedulerOwnTask<Project extends Pick<ScheduledProject, 'defaultIsolation'>>(
  ownership: HostSchedulerTaskOwnership,
  task: ScheduledTask,
  project: Project | undefined,
): boolean {
  if (task.personalRoutineOwner !== undefined) {
    if (ownership.supportsPersonalRoutines !== true || task.projectId !== undefined || project !== undefined) return false
  } else if (ownership.requiresProject && project === undefined) return false
  if (ownership.requiresPrompt && task.prompt.trim() === '') return false
  if (task.isolationMode !== undefined && !isIsolationMode(task.isolationMode)) return false
  return ownership.supportedIsolationModes.includes(effectiveScheduledTaskIsolation(task, project))
}
