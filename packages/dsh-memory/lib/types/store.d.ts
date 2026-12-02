import { type MemoryItem, type MemorySnapshot } from './core/schema.ts';
import { type MemoryRecallMatch, type MemoryRecallQuery } from './core/recall.ts';
import type { MemoryQuery } from './core/rank.ts';
import type { PrincipalId } from '@ningbainb/dsh-user-scope';
export declare const MEMORY_DIR_MODE = 448;
export declare const MEMORY_FILE_MODE = 384;
export declare class MemoryStoreError extends Error {
    readonly code: 'corrupt' | 'unsupported-version' | 'io';
    readonly filename?: string | undefined;
    constructor(message: string, code: 'corrupt' | 'unsupported-version' | 'io', filename?: string | undefined);
}
export interface MemoryStoreOptions {
    rootDir?: string;
    lockWaitMs?: number;
    storage?: 'sqlite' | 'json';
}
/** One private database per principal with an independently readable legacy JSON source. */
export declare class MemoryStore {
    readonly rootDir: string;
    private readonly lockWaitMs;
    private readonly useSqlite;
    private readonly databases;
    constructor(options?: MemoryStoreOptions);
    filenameForPrincipal(principalId: PrincipalId): string;
    load(principalId: PrincipalId): Promise<MemorySnapshot>;
    recall(query: MemoryRecallQuery): Promise<MemoryRecallMatch[]>;
    readRecall(query: MemoryQuery, id: string, updatedAt: number): Promise<MemoryItem | undefined>;
    private readProjected;
    close(): Promise<void>;
    private sqlite;
    private loadUnlocked;
    save(principalId: PrincipalId, snapshot: MemorySnapshot): Promise<MemorySnapshot>;
    /** Return null from the callback to keep the locked snapshot without writing a new revision. */
    update(principalId: PrincipalId, update: (current: MemorySnapshot) => MemorySnapshot | null | Promise<MemorySnapshot | null>): Promise<MemorySnapshot>;
    private writeDatabase;
    private withLock;
    private ensureRoot;
    private ensureOwnerDirectory;
    private readRaw;
    /** Keep the first invalid snapshot for recovery without replacing the source file. */
    private backupCorruptFile;
    private writeJson;
}
//# sourceMappingURL=store.d.ts.map