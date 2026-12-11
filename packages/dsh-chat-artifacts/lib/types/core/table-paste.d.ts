import { type TableCells, type TableField } from './private-table.ts';
export declare function previewTablePaste(text: string, fields: TableField[], available: number, header?: boolean): {
    header: boolean;
    columns: TableField[];
    total: number;
    errors: number[];
    rows: TableCells[];
    issue: "header" | "capacity" | undefined;
};
//# sourceMappingURL=table-paste.d.ts.map