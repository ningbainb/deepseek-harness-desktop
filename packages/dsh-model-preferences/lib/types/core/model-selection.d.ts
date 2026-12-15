import type { ModelSelection } from '@deepseek-ai/dsh-api-session-controller/types';
import type { ModelCatalog, ModelCatalogFailure, ModelCatalogModel, ModelProviderGroup, ModelReasoning } from '@deepseek-ai/dsh-api-settings-controller/types';
export type { ModelCatalog, ModelCatalogFailure, ModelCatalogModel, ModelProviderGroup };
/** Retain the current effort for the same route. A new route starts at the catalog default. */
export declare function selectionForModel(option: {
    provider: string;
    model: ModelCatalogModel;
}, current: ModelSelection | null, reasoningEffort?: string): ModelSelection;
export interface ModelReasoningChoice {
    key: string;
    effort?: string;
    label: string;
    description?: string;
}
export declare function projectModelReasoning(reasoning: ModelReasoning | undefined, selected: string | undefined, defaultLabel: string): {
    effectiveEffort: string | undefined;
    currentLabel: undefined;
    choices: ModelReasoningChoice[];
} | {
    effectiveEffort: string | undefined;
    currentLabel: string;
    choices: ModelReasoningChoice[];
};
//# sourceMappingURL=model-selection.d.ts.map