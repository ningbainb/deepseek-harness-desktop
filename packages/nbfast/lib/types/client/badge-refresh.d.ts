/** Coalesce activity without losing the last change or accepting a stale snapshot. */
export declare function createBadgeRefresh<T>(read: () => Promise<T>, publish: (value: T) => void): {
    request: (interval?: number) => void;
    cancel: () => void;
};
//# sourceMappingURL=badge-refresh.d.ts.map