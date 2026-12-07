import type { RoutineModelUsage } from './task-scheduler-contract.ts';
export declare const TASK_RUN_MODEL_METER_SERVICE = "taskBoardRunModelMeter";
export declare const REQUEST_TARIFF_SOURCE_SERVICE = "configuredModelRequestTariff";
export interface TaskRunModelInput {
    sessionId: string;
    rpcId: string;
    messageId: string;
    /** Compared against the existing Task Board input digest, never stored here. */
    prompt: string;
}
export interface TaskRunModelRequest {
    id: string;
    provider: string;
    model: string;
    tariff?: unknown;
}
export interface TaskRunModelResult {
    id: string;
    outcome: 'completed' | 'truncated' | 'failed' | 'cancelled';
    usage?: RoutineModelUsage;
}
export interface TaskRunModelMeter {
    admit(request: TaskRunModelRequest): Promise<boolean>;
    settle(result: TaskRunModelResult): Promise<void>;
}
export type TaskRunModelSource = (input: TaskRunModelInput) => TaskRunModelMeter | undefined;
export type RequestTariffSource = (provider: string, model: string) => unknown;
