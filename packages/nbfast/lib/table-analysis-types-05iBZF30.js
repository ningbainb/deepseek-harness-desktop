//#region src/host/table-analysis-types.ts
const MAX_TABLE_ROWS = 1e5;
const MAX_TABLE_BYTES = 32 * 1024 * 1024;
var TableInputError = class extends Error {
	column;
	constructor(message, column) {
		super(message);
		this.column = column;
	}
};
//#endregion
export { MAX_TABLE_ROWS as n, TableInputError as r, MAX_TABLE_BYTES as t };
