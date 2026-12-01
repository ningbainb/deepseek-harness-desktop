import { type CouncilInput, type CouncilPhase, type CouncilResult, type CouncilRole, type ModelRoute } from './protocol.ts';
export interface CouncilRequest {
    route: ModelRoute;
    phase: CouncilPhase;
    role: CouncilRole;
    system: string;
    input: string;
    signal: AbortSignal;
    maxTokens: number;
}
export type CouncilModel = (request: CouncilRequest) => Promise<string>;
export declare function settle<T>(signal: AbortSignal, timeout: number, run: (signal: AbortSignal) => Promise<T>): Promise<{
    value: T;
} | {
    timedOut: boolean;
}>;
export declare function conductCouncil(input: CouncilInput, routes: readonly ModelRoute[], call: CouncilModel, signal: AbortSignal, timeout?: number): Promise<CouncilResult | undefined>;
