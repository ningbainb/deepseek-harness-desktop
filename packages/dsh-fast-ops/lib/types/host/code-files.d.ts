export interface CodeSelection {
    path?: string;
    include?: readonly string[];
}
interface DiscoveryOptions {
    includeHidden?: boolean;
    literalPath?: boolean;
    requireFile?: boolean;
    onSkip?: (path: string, reason: string) => void;
}
export interface WorkspaceCodeFile {
    path: string;
    absolutePath: string;
    readonly revision: string;
    readonly byteLength: number;
    mode: number;
    text: string;
}
export declare function protectedPath(path: string): boolean;
export declare function selectCodeFiles(root: string, selection: CodeSelection, maxFiles: number, signal?: AbortSignal, options?: DiscoveryOptions): Promise<{
    paths: string[];
    bounded: boolean;
    error?: string;
}>;
export declare function readWorkspaceCodeFile(root: string, path: string, maxBytes?: number): Promise<WorkspaceCodeFile | undefined>;
export {};
//# sourceMappingURL=code-files.d.ts.map