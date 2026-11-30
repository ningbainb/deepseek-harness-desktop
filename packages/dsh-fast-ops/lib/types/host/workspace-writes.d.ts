/** Reserve all paths together so batches that share a target observe each other in invocation order. */
export declare function withWorkspaceWrite<T>(targets: readonly string[], write: () => Promise<T>): Promise<T>;
//# sourceMappingURL=workspace-writes.d.ts.map