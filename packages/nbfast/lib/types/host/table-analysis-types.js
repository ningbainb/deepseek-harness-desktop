export const MAX_TABLE_ROWS = 100_000;
export const MAX_TABLE_BYTES = 32 * 1024 * 1024;
export const MAX_TABLE_METRICS = 12;
export const MAX_TABLE_HEAD = 10;
export const MAX_TABLE_RESULT_GROUPS = 50;
export const MAX_TABLE_COLUMNS = 256;
export class TableInputError extends Error {
    column;
    constructor(message, column) {
        super(message);
        this.column = column;
    }
}
