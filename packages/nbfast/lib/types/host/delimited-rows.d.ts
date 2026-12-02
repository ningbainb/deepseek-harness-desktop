/** CSV/TSV record scanner. Boundaries are always parsed, even for a skipped field. */
export declare function delimitedRows(text: string, delimiter: string, columnsForRow?: (row: number) => ReadonlySet<number> | undefined, decode?: (start: number, end: number) => string, { maxColumns, requireClosedQuotes }?: {
    maxColumns?: number | undefined;
    requireClosedQuotes?: boolean | undefined;
}): Generator<string[], void>;
//# sourceMappingURL=delimited-rows.d.ts.map