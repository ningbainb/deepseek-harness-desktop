export declare const tableTypes: readonly ["text", "date", "number", "check"];
export declare const TABLE_FIELD_LIMIT = 12;
export declare const TABLE_CELL_LIMIT = 250;
export type TableField = {
    id: string;
    label: string;
    type: typeof tableTypes[number];
};
export type TableCells = Record<string, string | boolean>;
export type TableDraft = {
    key: string;
    value: TableCells;
};
export type TableRow = TableDraft & {
    revision: string;
};
export type TableVersion = Pick<TableRow, 'key' | 'revision'>;
export type TableBatch = {
    operation: 'append';
    entries: TableDraft[];
} | {
    operation: 'undo';
    entries: TableVersion[];
};
export declare function tableFields(input: unknown): TableField[];
export declare function keepsTableFields(previous: TableField[], next: TableField[]): boolean;
export declare function tableCells(fields: TableField[], input: unknown): TableCells;
export declare function tableRowKey(value: unknown): string;
export declare function newRowKey(uuid: string): string;
export declare function tableTotal(rows: readonly TableRow[], id: string): string;
//# sourceMappingURL=private-table.d.ts.map