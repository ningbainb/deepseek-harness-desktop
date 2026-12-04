import type { ConfigForm } from '@deepseek-ai/dsh-client-ui-settings/client';
import type { ModelRouteSelection, ValueModeConfig, ValueModeSettingsScope, ValueModeStrategy } from '../core/config.ts';
import type { ValueModeLocaleKey } from './locales.ts';
export interface ValueModeWritableSettingsScope extends ValueModeSettingsScope<ValueModeConfig> {
    set(field: string, value: unknown): Promise<boolean | void>;
    mutate?: ConfigForm<ValueModeConfig>['mutate'];
}
export interface ValueModeSetupDraft {
    expert: ModelRouteSelection;
    executor: ModelRouteSelection;
    strategy: ValueModeStrategy;
}
/** Both setup guides submit the same configuration, with activation last for set-only forms. */
export declare function valueModeSetupPatch({ expert, executor, strategy }: ValueModeSetupDraft): ValueModeConfig;
/**
 * Current forms confirm the whole patch through one Host mutation. Older
 * set-only forms may resolve after a refusal, so serialize and verify their
 * explicit user overrides before reporting success.
 */
export declare function createValueModeSettingsWriter(scope: ValueModeWritableSettingsScope, t: (key: ValueModeLocaleKey) => string): (patch: Partial<ValueModeConfig>) => Promise<void>;
//# sourceMappingURL=settings-write.d.ts.map