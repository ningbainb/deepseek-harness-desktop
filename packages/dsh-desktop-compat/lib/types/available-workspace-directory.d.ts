import { type WorkspaceDirectories, type WorkspaceLocation } from './workspace-directory.ts';
/** Scheduled work and session imports must still have a live directory at dispatch. */
export declare function availableWorkspaceDirectory(registry: WorkspaceDirectories, workspace: (WorkspaceLocation & {
    status?(): Promise<string>;
}) | undefined): Promise<string | undefined>;
/** DSH 0.4 checks session ownership, but allows attaching sessions from other
 * directories. Desktop imports must also keep their original project boundary. */
export declare function attachProjectSession<Id extends string>(registry: WorkspaceDirectories, workspace: WorkspaceLocation & {
    attachSession(id: Id): Promise<void>;
}, id: Id, cwd: string | undefined): Promise<void>;
