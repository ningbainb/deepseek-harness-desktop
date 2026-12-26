import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import type { FinishReason } from '@deepseek-ai/dsh-llm';
import type { ModelRequestTariff } from './core/request-tariff.ts';
import type { SubagentBudgetLedger } from './subagent-budget-ledger.ts';
export declare const VALUE_MODE_SUBAGENT_REQUEST_LIMIT = "VALUE_MODE_SUBAGENT_REQUEST_LIMIT";
export declare const VALUE_MODE_SUBAGENT_BUDGET_UNAVAILABLE = "VALUE_MODE_SUBAGENT_BUDGET_UNAVAILABLE";
export declare function isSubagentBudgetDenial(reason: FinishReason): boolean;
type Session = Agent['session'];
type ResolveBudgetLedger = (create: boolean) => SubagentBudgetLedger | undefined;
/** Share a user's task allowance across local delegated work and Host restarts. */
export declare function installSubagentRequestBudget(ctx: Context, limitForController: (agent: Agent) => number | undefined, resolveLedger: ResolveBudgetLedger, onBlocked?: (attempt: {
    agent: Agent;
    turn: number;
    step: number;
}) => void, flushController?: (session: Session) => Promise<void>, tariffForRequest?: (provider: string, model: string) => ModelRequestTariff | undefined): void;
export {};
//# sourceMappingURL=subagent-budget.d.ts.map