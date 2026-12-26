import { type Store, type PanelFace } from './native-plugin-list.ts';
interface FeatureRow {
    entryId: string;
    rowId: string;
    enabled: boolean;
    phase?: string | null;
    readOnlyReason?: string;
}
export interface FeatureInventory extends Store<Readonly<Record<string, FeatureRow | null>>> {
    has(name: string): boolean;
}
/** The package manager still owns configuration, operation feedback and persistence. Only
 * its native page presents Desktop's composed rows as the switches for shipped features. */
export declare function featurePanelFace(face: PanelFace, inventory: FeatureInventory): PanelFace;
interface NativeSlotEntry {
    options: {
        key?: string;
    };
    locale?: string;
    module?: string;
    inject?: (...args: never[]) => Record<string, unknown>;
}
type SlotRegistry = {
    entriesOfSlot(key: string): readonly NativeSlotEntry[];
    subscribe(key: string, listener: () => void): () => void;
};
export interface PluginManagerObserver {
    document?: Document;
    onPackagesSnapshot?: (packages: readonly {
        name: string;
        enabled: boolean;
    }[]) => void;
}
/** Scope the adapter to the official Plugins main panel. External SDK consumers retain the
 * top-level bundle semantics. The registration is replaced on HMR and restored on disposal. */
export declare function bindNativeFeatureSwitches(slots: SlotRegistry, inventory: FeatureInventory, observer?: PluginManagerObserver): () => void;
export {};
