import { type ModelRouteSelection } from '../core/config.ts';
import type { ValueModeLocaleKey } from './locales.ts';
import type { ModelCatalogLoader, ValueModeModelCatalog } from './model-catalog.ts';
export interface CatalogAdvice {
    message: ValueModeLocaleKey;
    candidate?: ModelRouteSelection;
}
/** Account failures take precedence over any transport status in a nested gateway error. */
export declare function failureAdvice(reason: unknown): ValueModeLocaleKey;
export declare function sameRoute(left?: ModelRouteSelection, right?: ModelRouteSelection): boolean;
/** Catalog evidence cannot establish billing status, runtime health, or permission to change providers. */
export declare function catalogAdvice(route: ModelRouteSelection | undefined, catalog: ValueModeModelCatalog): CatalogAdvice;
export declare function refreshCatalog(load: ModelCatalogLoader): Promise<ValueModeModelCatalog>;
//# sourceMappingURL=catalog-recovery.d.ts.map