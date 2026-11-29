export interface PathContext {
    home: string;
    dshHome: string;
    cwd: string;
    windows?: boolean;
}
export declare function absoluteInput(path: string, scope: PathContext): string;
/** Return only a rule identifier, suitable for the audit ring. */
export declare function sensitivePath(path: string, scope: PathContext): string | undefined;
//# sourceMappingURL=sensitive-paths.d.ts.map