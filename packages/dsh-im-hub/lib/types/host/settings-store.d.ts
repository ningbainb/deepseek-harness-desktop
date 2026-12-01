import { type ImHubSettings } from '../core/settings.ts';
import { resolveSettingsHome as resolveDshHome } from './private-settings-file.ts';
import { type DesktopCredentialStorage } from './desktop-credential-storage.ts';
export { resolveDshHome };
export declare function settingsFilePath(home?: string): string;
export declare function readSettings(home?: string): Promise<ImHubSettings>;
export declare function loadSettings(home: string, storage?: DesktopCredentialStorage): Promise<ImHubSettings>;
export declare function writeSettingsAtomic(input: unknown, home?: string, platform?: NodeJS.Platform, storage?: DesktopCredentialStorage): Promise<{
    settings: ImHubSettings;
    problems: string[];
}>;
//# sourceMappingURL=settings-store.d.ts.map