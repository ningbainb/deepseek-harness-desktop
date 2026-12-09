import type { Context } from '@deepseek-ai/cordis';
import { type TokenUsage } from '@deepseek-ai/dsh-llm';
import { type RoutineModelBudget, type RoutineModelBudgetSource, type RoutineModelRequestSettlement } from './task-scheduler-contract.ts';
import type { RequestTariffSource, TaskRunModelSource } from './task-run-model-meter.ts';
export type TrackRoutineModelBudget = (owner: string, sessionId: string, executionKey: string) => (() => void) | undefined;
type RequestOutcome = RoutineModelRequestSettlement['outcome'];
export declare function isRoutineModelBudgetFailure(code: string): boolean;
export interface InterruptedRoutineAdmission {
    id: string;
    sessionId: string;
    startedAt: number;
}
/**
 * Reconcile interrupted routine admissions (settled_at IS NULL after crash/restart)
 * against durable session events so unfinished rows settle cleanly with any
 * recorded usage instead of staying permanently unsettled.
 */
export declare function reconcileInterruptedRoutineAdmissions(admissions: readonly InterruptedRoutineAdmission[], budget: Pick<RoutineModelBudget, 'settle'>, readSessionUsage: (sessionId: string) => Promise<{
    outcome: RequestOutcome;
    usage?: TokenUsage;
} | undefined>): Promise<number>;
/** Reserve one durable allowance slot before the official SDK dispatches a tracked routine request. */
export declare function installRoutineModelBudgetGate(ctx: Context, resolve: RoutineModelBudgetSource): TrackRoutineModelBudget;
/** Observe the provider attempts belonging to a persisted Task Board execution's first direct turn. */
export declare function installTaskRunModelMetering(ctx: Context, resolve: TaskRunModelSource, tariffForRequest?: RequestTariffSource): void;
export {};
