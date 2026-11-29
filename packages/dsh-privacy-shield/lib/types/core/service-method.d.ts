/** Decorate one live SDK service instance and restore its exact descriptor on disposal. */
export declare function decorateMethod<T extends object, K extends keyof T>(service: T, key: K, wrap: (original: T[K]) => T[K]): () => void;
//# sourceMappingURL=service-method.d.ts.map