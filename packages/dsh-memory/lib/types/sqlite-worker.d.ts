export declare class SqliteWorkerError extends Error {
    readonly code: string;
    constructor(code?: string);
}
/** One lazily opened connection group in the process-wide SQLite Worker. */
export declare class SqliteWorkerClient {
    private readonly channel;
    private used;
    private closed;
    private runtime;
    private endpoint;
    private options;
    constructor(runtime: URL, endpoint: URL, options: unknown);
    call<T>(operation: string, ...args: readonly unknown[]): Promise<T>;
    close(): Promise<void>;
}
//# sourceMappingURL=sqlite-worker.d.ts.map