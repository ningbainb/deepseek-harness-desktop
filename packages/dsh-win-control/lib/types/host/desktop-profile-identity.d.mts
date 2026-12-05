/** @param {string} home @param {string} [name] */
export function desktopProfileDirectory(home: string, name?: string): string;
/** @param {string} fingerprint */
export function desktopCandidateProfileName(fingerprint: string): string;
/** @param {unknown} name */
export function isDesktopProfileName(name: unknown): boolean;
export const MANAGED_DESKTOP_PROFILE_NAMES: Readonly<{
    full: "desktop";
    builtins: "desktop-builtins";
    repair: "desktop-repair";
}>;
export const DESKTOP_PROFILE_NAME: "desktop";
//# sourceMappingURL=desktop-profile-identity.d.mts.map