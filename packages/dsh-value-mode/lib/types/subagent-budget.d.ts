import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
export declare const VALUE_MODE_SUBAGENT_REQUEST_LIMIT = "VALUE_MODE_SUBAGENT_REQUEST_LIMIT";
/** Share a live user task's model-request allowance across its local delegated work. */
export declare function installSubagentRequestBudget(ctx: Context, limitForController: (agent: Agent) => number | undefined, onBlocked?: (attempt: {
    agent: Agent;
    turn: number;
    step: number;
}) => void): void;
//# sourceMappingURL=subagent-budget.d.ts.map