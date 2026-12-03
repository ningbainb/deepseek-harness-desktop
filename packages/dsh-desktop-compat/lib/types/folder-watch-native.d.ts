import { type FSWatcher } from 'node:fs';
type Change = (event: string, filename: string | null) => void;
type Spawn = (path: string, options: {
    recursive: true;
    persistent: false;
}, listener: (event: string, filename: string | Buffer | null) => void) => FSWatcher;
/** One non-persistent native handle per canonical workspace in this host. */
export declare class WorkspaceWatchRegistry {
    #private;
    private readonly spawn;
    constructor(spawn?: Spawn | undefined);
    subscribe(root: string, change: Change, fault: () => void): (() => void) | undefined;
}
export declare const nativeWorkspaceWatch: WorkspaceWatchRegistry;
export {};
