import React from 'react';
import { type ModelRouteSelection, type ValueModeConfig, type ValueModeSettingsScope } from '../core/config.ts';
import type { ModelCatalogLoader } from './model-catalog.ts';
interface Props {
    config: ValueModeConfig;
    settingsScope?: ValueModeSettingsScope<ValueModeConfig>;
    defaultExpert?: ModelRouteSelection;
    fetchModels: ModelCatalogLoader;
    onChange: (patch: Partial<ValueModeConfig>) => Promise<void> | void;
}
/** User-initiated, metadata-only check. A repair writes just the affected role. */
export declare function ModelCheck(props: Props): React.JSX.Element;
export {};
//# sourceMappingURL=ModelCheck.d.ts.map