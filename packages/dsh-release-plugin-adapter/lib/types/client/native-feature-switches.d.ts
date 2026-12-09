interface Store<T> {
    getSnapshot(): T;
    subscribe(listener: () => void): () => void;
}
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
interface PackageCard {
    name: string;
    enabled: boolean;
    readOnlyReason?: string;
    rows: readonly {
        entryId?: string;
        rowId: string;
        moduleName: string;
        readOnlyReason?: string;
    }[];
}
interface PanelState {
    packages: readonly PackageCard[];
    busy: readonly string[];
}
interface PanelFace {
    hooks: {
        pluginManager: Store<PanelState>;
    };
    setEnabled(name: string, enabled: boolean): void;
    setRowEnabled(entryId: string, enabled: boolean): void;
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
    onPackagesSnapshot?: (packages: readonly {
        name: string;
        enabled: boolean;
    }[]) => void;
}
/** Scope the adapter to the official Plugins main panel. External SDK consumers retain the
 * top-level bundle semantics. The registration is replaced on HMR and restored on disposal. */
export declare function bindNativeFeatureSwitches(slots: SlotRegistry, inventory: FeatureInventory, observer?: PluginManagerObserver): () => void;
export {};
