import type { Context } from '@deepseek-ai/cordis';
export declare const PILOT_WORKFLOW_TOOL = "pilot_compile_workflow";
export declare const PILOT_WORKFLOWS_PATH = "/api/dsh-desktop-compat/workflows";
export declare const PILOT_WORKFLOWS_SYNC_PATH = "/api/dsh-desktop-compat/workflows/sync";
export declare const PILOT_WORKFLOWS_APPROVE_PATH = "/api/dsh-desktop-compat/workflows/approve";
export type PilotTriggerKind = 'manual' | 'cron' | 'folder-change' | 'web-change' | 'task-state';
export type PilotApprovalMode = 'auto' | 'before-run' | 'before-write';
export type PilotRecoveryAction = 'pause' | 'notify' | 'fallback-prompt';
export interface PilotWorkflowSpec {
    id: string;
    title: string;
    prompt: string;
    trigger: {
        kind: PilotTriggerKind;
        cron?: string;
        folderPath?: string;
        url?: string;
        intervalMinutes?: number;
        sourceTaskId?: string;
        onTaskState?: 'done' | 'failed';
    };
    budget: {
        maxRequests?: number;
        maxTokens?: number;
        maxCostUsd?: number;
    };
    approval: {
        mode: PilotApprovalMode;
    };
    recovery: {
        maxRetries: number;
        backoffSeconds: number;
        onFailure: PilotRecoveryAction;
        fallbackPrompt?: string;
    };
    enabled: boolean;
    runsCount: number;
    consecutiveFailures: number;
    lastTriggeredAt?: number;
    lastSessionId?: string;
    lastOutcome?: 'succeeded' | 'failed';
    lastError?: string;
}
export interface WorkflowTriggerEvent {
    kind: 'folder-change' | 'web-change' | 'task-state';
    path?: string;
    url?: string;
    taskId?: string;
    taskState?: 'done' | 'failed';
    detail?: string;
    at?: number;
}
export interface WorkflowTriggerReceipt {
    workflowId: string;
    title: string;
    eventKind: WorkflowTriggerEvent['kind'];
    approvalMode: PilotApprovalMode;
    at: number;
    detail?: string;
}
export interface WorkflowTriggerCoordinator {
    register(spec: PilotWorkflowSpec): void;
    remove(id: string): boolean;
    list(): readonly PilotWorkflowSpec[];
    evaluateBudget(id: string, usage: {
        requests?: number;
        tokens?: number;
        costUsd?: number;
    }): {
        allowed: boolean;
        reason?: string;
    };
    recordOutcome(id: string, outcome: 'succeeded' | 'failed', error?: string, meta?: {
        sessionId?: string;
    }): {
        action: 'done' | 'retry' | 'pause' | 'notify' | 'fallback-prompt';
        retryAfterMs?: number;
        fallbackPrompt?: string;
    };
    matchEvent(event: WorkflowTriggerEvent): readonly PilotWorkflowSpec[];
    dispatchEvent(event: WorkflowTriggerEvent): readonly WorkflowTriggerReceipt[];
    recentTriggers(): readonly WorkflowTriggerReceipt[];
}
export declare function compilePilotWorkflowIntent(intent: string, now?: number): Omit<PilotWorkflowSpec, 'id' | 'enabled' | 'runsCount' | 'consecutiveFailures'>;
export declare function createWorkflowTriggerCoordinator(onTriggered?: (receipt: WorkflowTriggerReceipt) => void): WorkflowTriggerCoordinator;
export declare function registerPilotWorkflowRuntime(ctx: Context): () => void;
