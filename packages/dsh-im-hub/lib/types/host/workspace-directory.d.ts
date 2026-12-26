export interface WorkspaceLocation {
    readonly defaultEnvironmentId?: string;
    readonly path?: string;
}
export interface WorkspaceDirectories {
    readonly environments?: {
        mainDirectory(id: string): string;
    };
}
/**
 * Resolve the primary directory at the moment of use. DSH 0.4 stores that
 * authority on the environment. Neither a stale path nor another resource
 * can authorize access when the environment has been removed or changed.
 */
export declare function workspaceDirectory(registry: WorkspaceDirectories | undefined, workspace: WorkspaceLocation | undefined): string | undefined;
//# sourceMappingURL=workspace-directory.d.ts.map