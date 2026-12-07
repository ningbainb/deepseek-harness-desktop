export interface ModelRequestTariff {
    readonly provider: string;
    readonly model: string;
    readonly currency: string;
    readonly uncachedInputPerMillion: string;
    readonly cacheReadPerMillion: string;
    readonly cacheWritePerMillion: string;
    readonly outputPerMillion: string;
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
export interface DelegatedCostEstimate {
    readonly requestCount: number;
    readonly pricedRequests: number;
    readonly unknownRequests: number;
    readonly estimates: readonly {
        currency: string;
        amount: string;
    }[];
}
export declare function parseRequestTariff(value: unknown): ModelRequestTariff | undefined;
export declare function resolveRequestTariff(tariffs: readonly ModelRequestTariff[] | undefined, provider: string, model: string): ModelRequestTariff | undefined;
/** Return exact 10^-12 currency units when each billable bucket is known. */
export declare function estimateRequestCost(usage: RequestCostUsage | undefined, rate: ModelRequestTariff): bigint | undefined;
export declare function formatRequestCost(units: bigint): string;
//# sourceMappingURL=request-tariff.d.ts.map