/** The task execution fields and decision shared by Host and browser scheduling. */
declare const EFFECTIVE_ISOLATION_MODES: readonly ["shared-workspace", "git-worktree"];
export type HostSchedulerIsolationMode = (typeof EFFECTIVE_ISOLATION_MODES)[number];
export type IsolationMode = 'inherit' | HostSchedulerIsolationMode;
export type TaskExecutionOutcome = 'succeeded' | 'failed' | 'cancelled';
/** Rolling request allowance shared by personal routines and skill evaluations. */
export declare const BACKGROUND_MODEL_REQUEST_LIMIT = 48;
export declare const BACKGROUND_MODEL_BUDGET_WINDOW_MS: number;
export declare const PERSONAL_ROUTINE_REQUEST_ALLOWANCE_EXHAUSTED = "PERSONAL_ROUTINE_REQUEST_ALLOWANCE_EXHAUSTED";
export declare const PERSONAL_ROUTINE_REQUEST_ALLOWANCE_UNAVAILABLE = "PERSONAL_ROUTINE_REQUEST_ALLOWANCE_UNAVAILABLE";
export interface RoutineModelRequest {
    id: string;
    /** Mutually exclusive reviewer claims for the first admission of a delivery run. */
    deliveryClaimIds?: readonly string[];
    executionKey: string;
    sessionId: string;
    provider: string;
    model: string;
}
export interface RoutineModelUsage {
    inputTokens: number;
    outputTokens: number;
    totalTokens?: number;
    cacheReadTokens?: number;
    cacheWriteTokens?: number;
    reasoningTokens?: number;
}
export interface RoutineModelRequestSettlement {
    id: string;
    outcome: 'completed' | 'truncated' | 'failed' | 'cancelled';
    usage?: RoutineModelUsage;
}
export interface RoutineModelBudget {
    admit(request: RoutineModelRequest): Promise<'admitted' | 'exhausted' | 'unavailable'>;
    settle(result: RoutineModelRequestSettlement): Promise<void>;
}
export type RoutineModelBudgetSource = (owner: string) => RoutineModelBudget | undefined;
export interface ScheduledTask {
    /** The prompt sent to the runtime. */
    prompt: string;
    /** Identifier of the task's project in the ledger. */
    projectId?: string;
    /** Profile owner for a Host-only personal routine. */
    personalRoutineOwner?: string;
    /** An absent choice inherits the project or the legacy shared default. */
    isolationMode?: IsolationMode;
}
export interface ScheduledProject {
    /** Runtime-provider workspace identifier. */
    workspaceId: string;
    defaultIsolation: HostSchedulerIsolationMode;
}
/** Serializable boundary for sharing admission decisions with the browser. */
export interface HostSchedulerTaskOwnership {
    /** Legacy tasks without a project stay with the browser. */
    requiresProject: boolean;
    /** Explicit personal routines can run in the profile workspace. */
    supportsPersonalRoutines?: boolean;
    /** Empty prompts stay with the browser. */
    requiresPrompt: boolean;
    supportedIsolationModes: readonly HostSchedulerIsolationMode[];
}
export declare function isIsolationMode(value: unknown): value is IsolationMode;
export declare function isHostSchedulerIsolationMode(value: unknown): value is HostSchedulerIsolationMode;
export declare function effectiveScheduledTaskIsolation(task: Pick<ScheduledTask, 'isolationMode'>, project: Pick<ScheduledProject, 'defaultIsolation'> | undefined): HostSchedulerIsolationMode;
export declare function canHostSchedulerOwnTask<Project extends Pick<ScheduledProject, 'defaultIsolation'>>(ownership: HostSchedulerTaskOwnership, task: ScheduledTask, project: Project | undefined): boolean;
export {};
