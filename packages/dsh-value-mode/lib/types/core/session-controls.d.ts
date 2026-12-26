import type { Context } from '@deepseek-ai/cordis';
import type { TokenUsage } from '@deepseek-ai/dsh-llm';
import { type ToolRunContext } from '@deepseek-ai/dsh-tools';
import { type DefaultModelSelection, type ValueModeConfig } from './config.ts';
import type { DelegatedCostEstimate } from './request-tariff.ts';
export declare const VALUE_MODE_STATUS_TOOL = "value_mode_status";
export declare const VALUE_MODE_SET_SESSION_TOOL = "value_mode_set_session";
type Agent = NonNullable<ToolRunContext['agent']>;
type Session = Agent['session'];
type Usage = {
    inputTokens: number;
    outputTokens: number;
    reportedMessages: number;
    messagesWithoutUsage: number;
    coverage: 'committed-since-open';
};
export declare function createSessionUsage(): {
    record(session: Session, usage?: TokenUsage): void;
    read(session: Session): Usage;
};
/** An ID can be reused when a host closes and reopens the same conversation. */
export declare function isLiveSession(ctx: Context, session: Session): boolean;
interface ControlSource {
    config(): ValueModeConfig;
    defaultExpert(): DefaultModelSelection | undefined;
    selected(agent: Agent): boolean;
    usage(session: Session): Usage;
    latestDelegatedCost?(sessionId: string): DelegatedCostEstimate | undefined;
}
export declare function createSessionControlTools(ctx: Context, source: ControlSource): readonly [import("@deepseek-ai/dsh-tools").ToolDefinition, import("@deepseek-ai/dsh-tools").ToolDefinition];
export {};
//# sourceMappingURL=session-controls.d.ts.map