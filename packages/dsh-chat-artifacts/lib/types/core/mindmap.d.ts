export declare const MINDMAP_MAX_SOURCE_LENGTH: number;
export declare const MINDMAP_RUNTIME_PATH = "/api/dsh-artifacts/markmap-runtime";
export declare function validMindmapSource(source: string): boolean;
/** Read an escaped Markdown payload without accepting an arbitrary HTML artifact. */
export declare function extractMindmapMarkup(html: string): string | undefined;
//# sourceMappingURL=mindmap.d.ts.map