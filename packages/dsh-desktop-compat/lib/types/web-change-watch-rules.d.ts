import { type WatchDifference } from './web-change-watch-content.ts';
export interface PublicWebWatchFetch {
    /** The provider must enforce this HTTPS origin and public address policy before every request. */
    fetch(url: string, signal: AbortSignal): Promise<{
        html: string;
        url: string;
    }>;
}
interface ChangeRecord extends WatchDifference {
    at: number;
    previousHash: string;
    currentHash: string;
}
interface RuleSummary {
    id: string;
    url: string;
    intervalMinutes: number;
    nextCheckAt: number;
    lastCheckedAt?: number;
    lastChangedAt?: number;
    baselineReady: boolean;
    problem?: string;
}
export declare class WebChangeWatchRules {
    private readonly fetcher;
    private readonly ownerAllowed;
    private readonly now;
    private readonly onChange?;
    private readonly store;
    private work?;
    private active?;
    private stopped;
    constructor(file: string, fetcher: PublicWebWatchFetch, ownerAllowed: (owner: string) => boolean, now?: () => number, onChange?: ((event: {
        url: string;
        at: number;
    }) => void) | undefined);
    stop(): void;
    create(owner: string, input: string, intervalMinutes: number, signal: AbortSignal, approve: (url: string, intervalMinutes: number) => Promise<boolean>): Promise<RuleSummary>;
    list(owner: string): Promise<RuleSummary[]>;
    history(owner: string, id: string): Promise<{
        rule: RuleSummary;
        changes: ChangeRecord[];
    }>;
    remove(owner: string, id: string, signal: AbortSignal): Promise<boolean>;
    tick(): Promise<void>;
    private checkDue;
    private readPage;
    private requireOwner;
}
export {};
