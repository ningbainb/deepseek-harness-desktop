import type { Context } from '@deepseek-ai/cordis';
import type { SessionId } from '@deepseek-ai/dsh-session';
import type { ToolExecution } from '@deepseek-ai/dsh-tools';
export declare const MAX_PLAY_STEPS = 8;
export declare const playId: RegExp;
export type PlayDriver = 'playwright' | 'cua-native' | 'cua-mcp';
export type PlayAction = 'click' | 'text' | 'choice' | 'set-value';
export type PlayStep = {
    group: string;
    control: string;
    action: PlayAction;
    slot?: number;
};
export type PlayDefinition = {
    version: 1;
    driver: PlayDriver;
    surface: string;
    status: string;
    steps: PlayStep[];
};
export type LocatorGroups = Record<string, Record<string, string>>;
export type Play = PlayDefinition & {
    locators: LocatorGroups;
};
export type PlaySyncRecord = {
    scope: string;
    id: string;
    play: Play;
};
export declare const playDigest: (scope: string, ...parts: unknown[]) => string;
export declare function playScope(ctx: Context, exec: Pick<ToolExecution, 'agent'>): string | undefined;
export declare function verifiedPlayScope(ctx: Context, owner: {
    principalId: string;
    source: string;
}, sessionId: SessionId): string | undefined;
export declare function parsePlaySyncRecords(value: unknown): PlaySyncRecord[];
export declare function identifyPlay(scope: string, play: PlayDefinition): string;
export declare class NingbaiusePlayStore {
    private readonly root;
    private readonly writes;
    constructor(root?: string);
    private folder;
    read(scope: string, id: string, forSync?: boolean): Promise<Play>;
    /** Validate existing sync directories while allowing an empty destination. */
    hasSyncStorage(scope: string): Promise<boolean>;
    exportSync(scope: string): Promise<PlaySyncRecord[]>;
    restoreSync(scope: string, records: unknown, allowed: () => boolean): Promise<{
        added: number;
        skipped: number;
    }>;
    write(scope: string, id: string, play: Play, allowed: () => boolean): Promise<void>;
    private save;
}
