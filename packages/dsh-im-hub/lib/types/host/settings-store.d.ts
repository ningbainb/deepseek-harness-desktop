import { type ImHubSettings } from '../core/settings.ts';
import { resolveSettingsHome as resolveDshHome } from './private-settings-file.ts';
export { resolveDshHome };
export declare function settingsFilePath(home?: string): string;
export declare function readSettings(home?: string): Promise<ImHubSettings>;
export declare function loadSettings(home: string): Promise<ImHubSettings>;
export declare function writeSettingsAtomic(input: unknown, home?: string, platform?: NodeJS.Platform): Promise<{
    settings: ImHubSettings;
    problems: string[];
}>;
//# sourceMappingURL=settings-store.d.ts.map