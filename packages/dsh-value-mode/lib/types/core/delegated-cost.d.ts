export declare const DELEGATED_COST_SERVICE = "valueModeDelegatedCost";
export interface DelegatedCostEstimate {
    readonly requestCount: number;
    readonly pricedRequests: number;
    readonly unknownRequests: number;
    readonly estimates: readonly {
        currency: string;
        amount: string;
    }[];
}
export type DelegatedCostSource = () => DelegatedCostEstimate | undefined;
//# sourceMappingURL=delegated-cost.d.ts.map