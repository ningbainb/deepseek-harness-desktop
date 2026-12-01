export declare const VISUALIZATION_RUNTIME: {
    readonly echarts: "/api/dsh-artifacts/echarts-runtime";
    readonly excalidraw: "/api/dsh-artifacts/excalidraw-runtime";
};
export type VisualizationKind = keyof typeof VISUALIZATION_RUNTIME;
type ChartType = 'line' | 'bar' | 'pie' | 'scatter';
type ChartDatum = number | null | [number, number];
export interface ChartSpec {
    title: string;
    type: ChartType;
    labels: string[];
    xLabel?: string;
    yLabel?: string;
    series: Array<{
        name: string;
        values: ChartDatum[];
    }>;
}
export interface DiagramSpec {
    title: string;
    nodes: Array<{
        id: string;
        label: string;
        shape: 'rectangle' | 'ellipse' | 'diamond';
        x: number;
        y: number;
        width: number;
        height: number;
        color?: string;
    }>;
    edges: Array<{
        from: string;
        to: string;
        label: string;
    }>;
}
export declare function readChartSpec(input: string): ChartSpec | undefined;
export declare function readDiagramSpec(input: string): DiagramSpec | undefined;
export {};
//# sourceMappingURL=visualization.d.ts.map