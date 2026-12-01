export declare const CLI_TARGETS: readonly ["claude-code", "codex", "opencode"];
export type CliTarget = typeof CLI_TARGETS[number];
export type PortableServer = {
    name: string;
    url: string;
};
export type Insertion = {
    offset: number;
    text: string;
};
export declare class McpSyncError extends Error {
    readonly code: string;
    constructor(code: string);
}
export declare function isServerName(value: unknown): value is string;
export declare function readPortableServer(source: string, target: CliTarget, name: string, jsonc: boolean): PortableServer;
export declare function planInsertion(source: string | undefined, target: CliTarget, server: PortableServer, jsonc: boolean): Insertion | undefined;
