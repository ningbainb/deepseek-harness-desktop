import type { ConfigForm } from '@deepseek-ai/dsh-client-ui-settings/client';
import type { ModelPreferencesConfig } from '../core/config.ts';
type ModelPreferenceForm = Pick<ConfigForm<ModelPreferencesConfig>, 'mutate'>;
export interface ModelPreferenceDraft {
    baseline: ModelPreferencesConfig;
    value: ModelPreferencesConfig;
    reset?: true;
}
/** Capture current values for new edits and retain the baseline for pending ones. */
export declare function editModelPreferences(live: ModelPreferencesConfig, value: ModelPreferencesConfig, previous: ModelPreferenceDraft | null): ModelPreferenceDraft;
/** Return both drafts to the editor after a refused commit, keeping the earliest baseline per field. */
export declare function mergeRefusedModelPreferences(live: ModelPreferencesConfig, submitted: ModelPreferenceDraft, later: ModelPreferenceDraft | null): ModelPreferenceDraft;
/** Overlay pending edits on the latest preferences and flag overlapping writes. */
export declare function planModelPreferencesSave(live: ModelPreferencesConfig, draft: ModelPreferenceDraft): {
    value: ModelPreferencesConfig;
    conflict: boolean;
    operations: {
        op: "set";
        path: ("pinnedModels" | "providerOrder" | "disabledProviders" | "recentModels")[];
        value: (string | {
            provider: string;
            model: string;
        })[];
    }[];
};
export declare function persistModelPreferencesConfig(form: ModelPreferenceForm, config: ModelPreferencesConfig, revision?: number): Promise<boolean>;
export {};
//# sourceMappingURL=persist-config.d.ts.map