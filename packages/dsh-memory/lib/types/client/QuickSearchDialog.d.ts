import type { MemoryLocaleKey } from './locales.ts';
type Translate = (key: MemoryLocaleKey) => string;
export declare function openQuickSearch(): void;
export declare function toggleQuickSearch(): void;
type Destination = {
    kind: 'project' | 'session' | 'feature' | 'draft' | 'restore';
    id: string;
    title: string;
    detail: string;
    open(active: () => boolean): Promise<boolean>;
};
/** Optional Cordis service. The memory plugin still works without the desktop workspace UI. */
export interface WorkspaceSearch {
    find(query: string, workspaceId: string, draftsOnly: boolean): Destination[];
    getSnapshot(): number;
    subscribe(listener: () => void): () => void;
}
export declare function QuickSearchDialog({ t, onOpenSession, getWorkspaceSearch }: {
    t: Translate;
    onOpenSession?: (sessionId: string) => void;
    getWorkspaceSearch?: () => WorkspaceSearch | undefined;
}): import("react").JSX.Element | null;
export declare function QuickSearchSidebarEntry({ wide, t, onOpenSession }: {
    wide: boolean;
    t: Translate;
    onOpenSession?: (sessionId: string) => void;
}): import("react").JSX.Element;
export {};
//# sourceMappingURL=QuickSearchDialog.d.ts.map