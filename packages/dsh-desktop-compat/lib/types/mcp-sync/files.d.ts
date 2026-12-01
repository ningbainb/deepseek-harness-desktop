export declare const MAX_FILE_BYTES: number;
export declare function containedPath(root: string, components: readonly string[], createParents?: boolean): Promise<string>;
export interface Snapshot {
    path: string;
    bytes?: Buffer;
    version?: string;
    mode?: number;
}
export declare function readContained(root: string, components: readonly string[]): Promise<Snapshot>;
export declare function replaceContained(root: string, components: readonly string[], expected: Snapshot, bytes: Buffer | undefined, authorize?: () => void): Promise<void>;
