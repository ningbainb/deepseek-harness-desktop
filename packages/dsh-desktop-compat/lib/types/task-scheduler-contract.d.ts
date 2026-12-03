/** The task execution fields and decision shared by Host and browser scheduling. */
declare const EFFECTIVE_ISOLATION_MODES: readonly ["shared-workspace", "git-worktree"];
export type HostSchedulerIsolationMode = (typeof EFFECTIVE_ISOLATION_MODES)[number];
export type IsolationMode = 'inherit' | HostSchedulerIsolationMode;
export type TaskExecutionOutcome = 'succeeded' | 'failed' | 'cancelled';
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
