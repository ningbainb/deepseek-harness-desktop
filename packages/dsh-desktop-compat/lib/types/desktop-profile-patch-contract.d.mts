/** @param {unknown} name */
export function isDesktopProfileName(name: unknown): boolean;
/** @param {string | Uint8Array | undefined} bytes */
export function profilePatchDigest(bytes: string | Uint8Array | undefined): string | null;
/** @param {Buffer | undefined} bytes */
export function parseSkinCenterSelection(bytes: Buffer | undefined): Record<string, unknown> | undefined;
/** @param {Record<string, unknown> | undefined} state */
export function isSkinCenterStockSelection(state: Record<string, unknown> | undefined): boolean;
export const PROFILE_PATCH_FILENAME: "cordis.patch.yml";
export const HOME_PATCH_PUBLICATION_FILENAME: ".dsh-desktop-patch-publication.json";
export const SKIN_CENTER_ACTIVE_FILENAME: "skin-center-active.json";
