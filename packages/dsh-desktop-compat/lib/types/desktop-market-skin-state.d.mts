/** @param {string} id */
export function isMarketSkinId(id: string): boolean;
/** @param {string} line */
export function readMarketSkinRowId(line: string): string | undefined;
/** Read plain top-level disabled overrides from one managed market payload. @param {string} source */
export function readMarketSkinRows(source: string): Map<string, boolean>;
/** @param {string} text @param {{recoverIncomplete?: boolean}} [options] */
export function readMarketSkinState(text: string, { recoverIncomplete }?: {
    recoverIncomplete?: boolean;
}): Map<string, boolean>;
/** @param {string} text @param {ReadonlyMap<string, boolean>} rows @param {{recoverIncomplete?: boolean, preserveUnchanged?: boolean}} [options] */
export function replaceMarketSkinState(text: string, rows: ReadonlyMap<string, boolean>, { recoverIncomplete, preserveUnchanged }?: {
    recoverIncomplete?: boolean;
    preserveUnchanged?: boolean;
}): string;
/** @param {string} text @param {Iterable<string>} ids */
export function appendDisabledMarketSkinRows(text: string, ids: Iterable<string>): string;
export const MARKET_SKIN_STATE_START: "# --- dsh-desktop skin state (auto-generated; do not edit) ---";
export const MARKET_SKIN_STATE_END: "# --- end dsh-desktop skin state ---";
