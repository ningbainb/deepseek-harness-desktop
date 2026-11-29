import type { PropsRenderSlots } from './sdk-adapter.ts';
export type { AppAdapterOwner } from './sdk-adapter.ts';
export declare const APP_ADAPTER_SLOT = "chat-artifacts.app.presentation";
export type AppRenderSlot = PropsRenderSlots<typeof APP_ADAPTER_SLOT>['renderSlot'];
export interface AppAdapterDirectory {
    forServer(server: string): string;
    subscribe(listener: () => void): () => void;
}
export declare function createAppAdapterDirectory(slots: {
    entriesOfSlot(name: typeof APP_ADAPTER_SLOT): readonly {
        options: {
            key?: string;
        };
    }[];
    subscribe(name: typeof APP_ADAPTER_SLOT, listener: () => void): () => void;
}): AppAdapterDirectory;
//# sourceMappingURL=app-adapter.d.ts.map