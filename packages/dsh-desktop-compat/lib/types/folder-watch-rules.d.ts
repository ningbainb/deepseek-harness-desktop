import type { WorkspaceWatchRegistry } from './folder-watch-native.ts';
interface WatchRule {
    id: string;
    owner: string;
    workspaceId: string;
    source: string;
    archive: string;
    sourceIdentity: string;
    archiveIdentity: string;
    ignored: string[];
}
type ResolveWorkspace = (owner: string, workspaceId: string) => Promise<string | undefined>;
type RuleSummary = Pick<WatchRule, 'id' | 'workspaceId' | 'source' | 'archive'> & {
    problem?: string;
};
type ApproveRule = (folders: {
    source: string;
    archive: string;
}) => Promise<boolean>;
interface WatchOptions {
    subscribe: WorkspaceWatchRegistry['subscribe'];
    onError?: () => void;
}
export declare class FolderWatchRules {
    private readonly file;
    private readonly resolveWorkspace;
    private readonly watch?;
    private rules;
    private queue;
    private readonly pending;
    private readonly problems;
    private readonly scanOffsets;
    private readonly observations;
    private startupTimer?;
    private started;
    private stopped;
    constructor(file: string, resolveWorkspace: ResolveWorkspace, watch?: WatchOptions | undefined);
    start(): void;
    stop(): void;
    create(owner: string, workspaceId: string, sourceInput: string, archiveInput: string, signal: AbortSignal, approve?: ApproveRule): Promise<RuleSummary>;
    list(owner: string): Promise<RuleSummary[]>;
    remove(owner: string, id: string, signal?: AbortSignal): Promise<boolean>;
    scan(): Promise<void>;
    private schedule;
    private observe;
    private dropObservation;
    private inspect;
    private scanRule;
    private moveStableFile;
    private boundDirectories;
    private authorizedRoot;
    private load;
    private save;
    private enqueue;
    private summary;
}
export {};
