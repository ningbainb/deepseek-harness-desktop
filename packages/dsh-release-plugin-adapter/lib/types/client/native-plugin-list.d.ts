export interface Store<T> {
    getSnapshot(): T;
    subscribe(listener: () => void): () => void;
}
export interface PackageCard {
    name: string;
    enabled: boolean;
    meta?: {
        description?: unknown;
    };
    description?: string;
    availability?: string;
    installTarget?: unknown;
    error?: {
        code?: string;
    };
    readOnlyReason?: string;
    rows: readonly {
        entryId?: string;
        rowId: string;
        moduleName: string;
        readOnlyReason?: string;
    }[];
}
export interface PanelState {
    packages: readonly PackageCard[];
    busy: readonly string[];
    status?: string;
}
export interface PanelFace {
    hooks: {
        pluginManager: Store<PanelState>;
    };
    resolveText?(text: unknown): string;
    setEnabled(name: string, enabled: boolean): void;
    setRowEnabled(entryId: string, enabled: boolean): void;
}
/** The 0.4 navigation rail renders titles only. Keep the row shortcut, but
 * delegate every change to the same SDK face as the native detail page. */
export declare function createPluginListControls(doc: Document): {
    update(projected: PanelFace): void;
    dispose(): void;
};
