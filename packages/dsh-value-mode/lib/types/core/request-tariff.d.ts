export interface ModelRequestTariff {
    readonly provider: string;
    readonly model: string;
    readonly currency: string;
    readonly uncachedInputPerMillion: string;
    readonly cacheReadPerMillion: string;
    readonly cacheWritePerMillion: string;
    readonly outputPerMillion: string;
    /** When absent, all output tokens share the output rate. */
    readonly reasoningPerMillion?: string;
}
/** Provider usage buckets at the SDK request boundary. */
export interface RequestCostUsage {
    readonly inputTokens: number;
    readonly outputTokens: number;
    readonly totalTokens?: number;
    readonly cacheReadTokens?: number;
    readonly cacheWriteTokens?: number;
    readonly reasoningTokens?: number;
}
export type { DelegatedCostEstimate } from './delegated-cost.ts';
export declare function parseRequestTariff(value: unknown): ModelRequestTariff | undefined;
export declare function resolveRequestTariff(tariffs: readonly ModelRequestTariff[] | undefined, provider: string, model: string): ModelRequestTariff | undefined;
/** Return exact 10^-12 currency units when each billable bucket is known. */
export declare function estimateRequestCost(usage: RequestCostUsage | undefined, rate: ModelRequestTariff): bigint | undefined;
export declare function formatRequestCost(units: bigint): string;
/** Read a non-negative amount already expressed in billing currency. */
export declare function requestCostUnits(value: unknown): bigint | undefined;
//# sourceMappingURL=request-tariff.d.ts.map