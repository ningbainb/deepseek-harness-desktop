import { type TableAnalysisError, type TableAnalysisParams, type TableAnalysisSuccess } from './table-analysis-types.ts';
export declare function analyzeTableFile(root: string, params: TableAnalysisParams, signal?: AbortSignal): Promise<TableAnalysisError | (TableAnalysisSuccess & {
    path: string;
})>;
//# sourceMappingURL=table-analysis.d.ts.map