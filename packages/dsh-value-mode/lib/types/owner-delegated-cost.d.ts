import type { Context } from '@deepseek-ai/cordis';
import type { DelegatedCostEstimate, DelegatedTaskCostSource } from './core/delegated-cost.ts';
/** Aggregate only sessions registered to the authenticated desktop reader. */
export declare function readOwnerDelegatedCost(ctx: Context, summarize: (controllerIds: ReadonlySet<string>) => DelegatedCostEstimate | undefined): DelegatedCostEstimate | undefined;
export declare function readOwnerDelegatedTaskCost(ctx: Context, sessionId: string, messageId: string, summarize: DelegatedTaskCostSource): DelegatedCostEstimate | undefined;
//# sourceMappingURL=owner-delegated-cost.d.ts.map