import type { IslandLocation } from '../../core/island.ts';
import type { trackComposer } from './return-to-chat.ts';
export type ComposerHistory = ReturnType<typeof trackComposer>;
export interface ChatOrigin {
    id: string;
    workspaceId: string;
    view: ReturnType<ComposerHistory['bookmark']>;
}
export interface IslandReturn {
    sessionId: string;
    location?: IslandLocation;
    /** If absent the shortcut belongs to the island. Never store a message or a Session binding here. */
    chat?: ChatOrigin;
}
/** Only one return link per window. It contains no gameplay clock, canvas, or conversation content. */
export declare class ReturnPath {
    private link?;
    private listeners;
    getSnapshot: () => IslandReturn | undefined;
    subscribe: (fn: () => void) => () => void;
    set(link?: IslandReturn): void;
    dispose(): void;
}
