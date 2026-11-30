/** Recheck standing Host permission before staging or publishing queued changes. */
export type WorkspaceWriteCheck = (purpose?: 'rollback') => string | undefined;
/** Reserve all paths together so batches that share a target observe each other in invocation order. */
export declare function withWorkspaceWrite<T>(targets: readonly string[], write: () => Promise<T>): Promise<T>;
//# sourceMappingURL=workspace-writes.d.ts.map