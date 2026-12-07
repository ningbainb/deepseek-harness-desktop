import type { Context } from '@deepseek-ai/cordis';
import type { DelegatedCostEstimate } from './core/delegated-cost.ts';
/** Aggregate only sessions registered to the authenticated desktop reader. */
export declare function readOwnerDelegatedCost(ctx: Context, summarize: (controllerIds: ReadonlySet<string>) => DelegatedCostEstimate | undefined): DelegatedCostEstimate | undefined;
//# sourceMappingURL=owner-delegated-cost.d.ts.map