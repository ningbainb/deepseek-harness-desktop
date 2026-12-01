interface ExcelTable {
    setHeaders(headers: readonly (string | undefined)[]): void;
    addRow(row: readonly (string | undefined)[]): void;
}
export declare function readExcelRows(bytes: Uint8Array, table: ExcelTable): Promise<void>;
export {};
//# sourceMappingURL=table-analysis-excel.d.ts.map