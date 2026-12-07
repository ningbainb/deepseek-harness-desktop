import type { Context } from '@deepseek-ai/cordis';
import { type RoutineModelBudgetSource } from './task-scheduler-contract.ts';
import type { RequestTariffSource, TaskRunModelSource } from './task-run-model-meter.ts';
export type TrackRoutineModelBudget = (owner: string, sessionId: string, executionKey: string) => (() => void) | undefined;
export declare function isRoutineModelBudgetFailure(code: string): boolean;
/** Reserve one durable allowance slot before the official SDK dispatches a tracked routine request. */
export declare function installRoutineModelBudgetGate(ctx: Context, resolve: RoutineModelBudgetSource): TrackRoutineModelBudget;
/** Observe the provider attempts belonging to a persisted Task Board execution's first direct turn. */
export declare function installTaskRunModelMetering(ctx: Context, resolve: TaskRunModelSource, tariffForRequest?: RequestTariffSource): void;
