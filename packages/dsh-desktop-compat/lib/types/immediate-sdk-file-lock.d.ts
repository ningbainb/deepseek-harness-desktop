/** Acquire the SDK-compatible lock paths in caller order and release them in reverse. */
export declare function withImmediateSdkFileLocks<T>(paths: readonly string[], perform: () => T, { recoverOnContention }?: {
    recoverOnContention?: boolean | undefined;
}): T;
