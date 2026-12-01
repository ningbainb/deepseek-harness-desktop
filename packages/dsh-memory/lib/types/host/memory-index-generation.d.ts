import type { MemorySnapshot } from '../core/schema.ts';
export declare function memoryIndexGeneration(snapshot: MemorySnapshot): {
    docs: {
        id: string;
        scope: import("../index.ts").MemoryScope;
        workspaceId: import("@ningbainb/dsh-user-scope").WorkspaceId | undefined;
        sessionId: import("@ningbainb/dsh-user-scope").SessionId | undefined;
        title: string;
        text: string;
        tags: string[];
        updatedAt: number;
        expiresAt: number | undefined;
        pinned: boolean;
    }[];
    revision: string;
};
//# sourceMappingURL=memory-index-generation.d.ts.map