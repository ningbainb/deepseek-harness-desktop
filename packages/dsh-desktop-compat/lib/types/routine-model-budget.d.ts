import type { Context } from '@deepseek-ai/cordis';
import { type RoutineModelBudgetSource } from './task-scheduler-contract.ts';
export type TrackRoutineModelBudget = (owner: string, sessionId: string, executionKey: string) => (() => void) | undefined;
export declare function isRoutineModelBudgetFailure(code: string): boolean;
/** Reserve one durable allowance slot before the official SDK dispatches a tracked routine request. */
export declare function installRoutineModelBudgetGate(ctx: Context, resolve: RoutineModelBudgetSource): TrackRoutineModelBudget;
