import { type DelegatedCostEstimate, type ModelRequestTariff } from './core/request-tariff.ts';
export interface SubagentBudgetScope {
    readonly controllerId: string;
    readonly taskId: string;
    readonly turn: number;
    readonly limit: number;
}
export interface SubagentBudgetRequest {
    readonly id: string;
    readonly childId: string;
    readonly workerTurn: number;
    readonly step: number;
    readonly provider: string;
    readonly model: string;
    readonly tariff?: ModelRequestTariff;
}
export interface SubagentBudgetUsage {
    readonly inputTokens: number;
    readonly outputTokens: number;
    readonly totalTokens?: number;
    readonly cacheReadTokens?: number;
    readonly cacheWriteTokens?: number;
    readonly reasoningTokens?: number;
}
export type SubagentBudgetOutcome = 'completed' | 'truncated' | 'failed' | 'cancelled';
export interface SubagentBudgetCostSummary extends DelegatedCostEstimate {
    readonly taskId: string;
}
export interface SubagentBudgetLedger {
    openTask(controllerId: string, turn: number, taskId: string, limit: number | undefined): SubagentBudgetScope | undefined;
    currentTask(controllerId: string): SubagentBudgetScope | undefined;
    bindRelay(childId: string, relayId: string, parentId: string, task: SubagentBudgetScope): void;
    readRelay(childId: string, relayId: string, parentId: string): SubagentBudgetScope | undefined;
    remaining(task: SubagentBudgetScope): number;
    admit(task: SubagentBudgetScope, request: SubagentBudgetRequest): 'admitted' | 'exhausted' | 'replayed';
    settle(task: SubagentBudgetScope, requestId: string, outcome: SubagentBudgetOutcome, usage?: SubagentBudgetUsage): void;
    latestCostSummary(controllerId: string): SubagentBudgetCostSummary | undefined;
    taskCostSummary(controllerId: string, taskId: string): DelegatedCostEstimate | undefined;
    costSummary(controllerIds: ReadonlySet<string>): DelegatedCostEstimate | undefined;
    close(): void;
}
export declare function openSubagentBudgetLedger(path: string): SubagentBudgetLedger;
//# sourceMappingURL=subagent-budget-ledger.d.ts.map