export declare function updateAcpFile<T>(path: string, update: (path: string) => Promise<T>, options?: {
    dirMode?: number;
    existingOnly?: boolean;
}): Promise<T | undefined>;
