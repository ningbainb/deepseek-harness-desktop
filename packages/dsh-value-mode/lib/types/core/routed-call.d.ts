import type { LlmCallConfig, LlmModelReasoningInfo, LlmRuntime, TokenUsage } from '@deepseek-ai/dsh-llm';
import type { ModelRouteSelection } from './config.ts';
import { type AdaptiveReasoningInput } from './adaptive-effort.ts';
export type AgentModelSelection = Pick<LlmCallConfig, 'provider' | 'model' | 'reasoningEffort'>;
export type ConfiguredRoute = ModelRouteSelection & {
    provider: string;
    model: string;
};
export declare function hasReportedUsage(usage: TokenUsage): boolean;
export declare function sameModel(left: ModelRouteSelection | undefined, right: ConfiguredRoute): boolean;
export declare function sameSelection(left: AgentModelSelection | undefined, right: AgentModelSelection): boolean;
/** A selection on this model can override its saved default. Validate every candidate against the destination. */
export declare function selectRoutedModel(source: AgentModelSelection | undefined, route: ConfiguredRoute, reasoning: LlmModelReasoningInfo | undefined, adaptive?: Omit<AdaptiveReasoningInput, 'reasoning'>): AgentModelSelection;
/** Prime exact capability reads for the synchronous SDK events that precede step preparation. */
export declare function createRouteReasoningCache(llm: LlmRuntime): {
    clear(): void;
    read: (route: ConfiguredRoute) => LlmModelReasoningInfo | undefined;
    warm(route: ConfiguredRoute): Promise<void>;
};
//# sourceMappingURL=routed-call.d.ts.map