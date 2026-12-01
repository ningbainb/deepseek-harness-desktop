export interface VisualizationFrameConfig {
    source: string;
    token: string;
    title: string;
    fit: string;
    zoomIn: string;
    zoomOut: string;
    dark: boolean;
}
export declare function visualizationFrameConfig(): VisualizationFrameConfig | undefined;
export declare function reportVisualization(token: string, ready: boolean): void;
//# sourceMappingURL=visualization-frame.d.ts.map