import { rename } from 'node:fs/promises';
/** These settings APIs preserve a literal DSH_HOME override, including relative and tilde paths. */
export declare function resolveSettingsHome(env?: NodeJS.ProcessEnv): string;
/** Include the caller's read/normalize step in the same process-local lane as its write. */
export declare function withSettingsFile<T>(filename: string, operation: (target: string) => Promise<T>): Promise<T>;
/** Read behind pending saves. Path, filesystem, parsing and schema failures use the plugin's defaults. */
export declare function readPrivateSettingsOrDefault<T>(filename: () => string, normalize: (input: unknown) => {
    settings: T;
}, defaults: () => T): Promise<T>;
export declare function updatePrivateSettings<T extends {
    settings: unknown;
}>(filename: string, platform: NodeJS.Platform, prepare: (target: string) => T | Promise<T>): Promise<T>;
/** Replace a settings file; a Windows filesystem can require moving the previous file aside. */
export declare function replacePrivateJson(target: string, value: unknown, platform: NodeJS.Platform, move?: typeof rename, { backupOnWindows }?: {
    backupOnWindows?: boolean | undefined;
}): Promise<void>;
//# sourceMappingURL=private-settings-file.d.ts.map