/** @param {string} id */
export function isMarketSkinId(id: string): boolean;
/** @param {string} text @param {number} start @param {number} end */
export function overlapsMarketSkinSection(text: string, start: number, end: number): boolean;
/** @param {unknown} name */
export function legacySkinPackagePrefix(name: unknown): string | undefined;
/** @param {unknown} id */
export function legacySkinLoaderId(id: unknown): string | undefined;
/** @param {string} text @param {{recoverIncomplete?: boolean, managedOnly?: boolean}} [options] */
export function readMarketSkinState(text: string, { recoverIncomplete, managedOnly }?: {
    recoverIncomplete?: boolean;
    managedOnly?: boolean;
}): Map<string, boolean>;
/** @param {string} text @param {ReadonlyMap<string, boolean>} rows */
export function replaceMarketSkinState(text: string, rows: ReadonlyMap<string, boolean>): string;
/** Add only migrated rows. Existing sections stay at their original YAML priority.
 * @param {string} text @param {ReadonlyMap<string, boolean>} migratedRows
 */
export function reconcileMarketSkinState(text: string, migratedRows: ReadonlyMap<string, boolean>): string;
/** @param {string} text @param {Iterable<string>} ids */
export function appendDisabledMarketSkinRows(text: string, ids: Iterable<string>): string;
export const MARKET_SKIN_STATE_START: "# --- dsh-desktop skin state (auto-generated; do not edit) ---";
export const MARKET_SKIN_STATE_END: "# --- end dsh-desktop skin state ---";
export const LEGACY_DESKTOP_SKIN_PACKAGE_PREFIX: "@linxin666/dsh-client-ui-skin-";
