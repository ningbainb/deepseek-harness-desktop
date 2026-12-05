import { Service, type Context } from '@deepseek-ai/cordis';
export { MARKET_SKIN_STATE_START as SKIN_STATE_START, MARKET_SKIN_STATE_END as SKIN_STATE_END } from './desktop-market-skin-state.mjs';
export interface SkinLoaderEntry {
    options: {
        id?: string;
        name?: string;
    };
}
export interface DesktopSkinStateFace {
    migrateLegacy(disabledNames: Iterable<string>, entries: Iterable<SkinLoaderEntry>): Set<string>;
    disabledNames(themeNames: Iterable<string>, entries: Iterable<SkinLoaderEntry>): Set<string>;
    activateBundleTheme(name: string, themeNames: Iterable<string>, entries: Iterable<SkinLoaderEntry>): void;
}
export declare class DesktopSkinStateStore implements DesktopSkinStateFace {
    readonly home: string;
    readonly profile: string;
    private readonly pendingLockRecoveries;
    constructor(home?: string, profile?: string);
    private get profileDir();
    private get patchPath();
    private get manifestPath();
    private withProfileWrite;
    private wiredPackageNames;
    private loaderId;
    migrateLegacy(disabledNames: Iterable<string>, entries: Iterable<SkinLoaderEntry>): Set<string>;
    disabledNames(themeNames: Iterable<string>, entries: Iterable<SkinLoaderEntry>): Set<string>;
    activateBundleTheme(name: string, themeNames: Iterable<string>, entries: Iterable<SkinLoaderEntry>): void;
}
declare module '@deepseek-ai/cordis' {
    interface Context {
        desktopSkinState: DesktopSkinStateService;
    }
}
export declare class DesktopSkinStateService extends Service implements DesktopSkinStateFace {
    private readonly store;
    constructor(ctx: Context);
    migrateLegacy(disabledNames: Iterable<string>, entries: Iterable<SkinLoaderEntry>): Set<string>;
    disabledNames(themeNames: Iterable<string>, entries: Iterable<SkinLoaderEntry>): Set<string>;
    activateBundleTheme(name: string, themeNames: Iterable<string>, entries: Iterable<SkinLoaderEntry>): void;
}
