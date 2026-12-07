import type { DatabaseSync } from 'node:sqlite';
export declare function openPrivateSqlite(path: string): DatabaseSync;
export declare function transaction<T>(db: DatabaseSync, operation: () => T): T;
//# sourceMappingURL=private-sqlite.d.ts.map