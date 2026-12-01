interface ProjectedTable {
    headLimit: number;
    previewColumns: ReadonlySet<number>;
    metricColumns: ReadonlySet<number>;
    setHeaders(headers: readonly string[]): void;
    addRow(row: readonly (string | undefined)[]): void;
}
export declare function readParquetRows(bytes: Uint8Array, table: ProjectedTable): Promise<void>;
export {};
//# sourceMappingURL=table-analysis-parquet.d.ts.map