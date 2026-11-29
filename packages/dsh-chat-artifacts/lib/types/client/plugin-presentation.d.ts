/** Availability is supplied by the local container after its permission checks. */
export type PluginCoverage = 'full' | 'partial';
export type PluginPresentation = 'native' | 'schema' | 'island' | 'web' | 'unavailable';
export interface PluginSurfaces {
    native?: PluginCoverage;
    schema?: boolean;
    island?: boolean;
    web?: boolean;
}
export declare function selectPluginPresentation(available: PluginSurfaces): {
    primary: PluginPresentation;
    secondary?: Exclude<PluginPresentation, 'native'>;
};
//# sourceMappingURL=plugin-presentation.d.ts.map