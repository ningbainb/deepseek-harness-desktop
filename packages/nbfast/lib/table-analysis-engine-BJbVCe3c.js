import { Buffer, isUtf8 } from "node:buffer";
//#region src/host/delimited-rows.ts
/** CSV/TSV record scanner. Boundaries are always parsed, even for a skipped field. */
function* delimitedRows(text, delimiter, columnsForRow, decode = (start, end) => text.slice(start, end), maxColumns = Infinity) {
	const controls = /["\r\n]/g;
	const separator = delimiter.length === 1 ? delimiter.charCodeAt(0) : -1;
	const escaped = separator < 0 ? "" : "\\u" + separator.toString(16).padStart(4, "0");
	const tokens = new RegExp("[\"\r\n" + escaped + "]", "g");
	let row = 0;
	let cells = [];
	let column = 0;
	let columns = columnsForRow?.(row);
	let keep = columns?.has(column) ?? true;
	let start = 0;
	let prefix = "";
	let hasText = false;
	let quoted = false;
	let pos = 0;
	let recordStart = 0;
	while (pos < text.length) {
		if (column === 0 && pos === start && !quoted && !hasText && columns?.size === 0) {
			controls.lastIndex = pos;
			if (!controls.test(text)) {
				yield [];
				return;
			}
			const end = controls.lastIndex - 1;
			const boundary = text.charCodeAt(end);
			if (boundary !== 34) {
				yield [];
				row++;
				columns = columnsForRow?.(row);
				keep = columns?.has(0) ?? true;
				pos = end + (boundary === 13 && text.charCodeAt(end + 1) === 10 ? 2 : 1);
				start = pos;
				recordStart = pos;
				continue;
			}
		}
		tokens.lastIndex = pos;
		if (!tokens.test(text)) {
			hasText = true;
			break;
		}
		let i = tokens.lastIndex - 1;
		if (i > pos) hasText = true;
		const code = text.charCodeAt(i);
		if (quoted && code === 34) {
			if (keep) prefix += decode(start, i);
			if (text.charCodeAt(i + 1) === 34) {
				start = ++i;
				hasText = true;
			} else {
				quoted = false;
				start = i + 1;
			}
		} else if (!quoted && code === 34 && !hasText) {
			quoted = true;
			start = i + 1;
		} else if (!quoted && (code === separator || code === 13 || code === 10)) {
			if (keep) cells[column] = prefix + decode(start, i);
			if (code === separator) {
				column++;
				if (column >= maxColumns) throw new RangeError("table-column-limit");
			} else {
				if (code === 13 && text.charCodeAt(i + 1) === 10) i++;
				yield cells;
				cells = [];
				column = 0;
				recordStart = i + 1;
				row++;
				columns = columnsForRow?.(row);
			}
			start = i + 1;
			prefix = "";
			hasText = false;
			keep = columns?.has(column) ?? true;
		} else hasText = true;
		pos = i + 1;
	}
	if (hasText || pos > recordStart) {
		if (keep) cells[column] = prefix + decode(start, text.length);
		yield cells;
	}
}
const MAX_TABLE_BYTES = 32 * 1024 * 1024;
const MAX_TABLE_COLUMNS = 256;
const MAX_TABLE_GROUPS = 5e3;
const MAX_PREVIEW_COLUMNS = 16;
const MAX_HEADER_LENGTH = 128;
const MAX_CELL_PREVIEW = 120;
const MAX_GROUP_KEY_LENGTH = 256;
const numeric = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/iu;
const makeMetric = () => ({
	count: 0,
	numericCount: 0,
	sum: 0,
	correction: 0,
	min: Infinity,
	max: -Infinity
});
function readNumeric(text) {
	if (!numeric.test(text)) return null;
	const value = Number(text);
	return Number.isFinite(value) ? value : null;
}
function addMetric(metric, text, value) {
	if (text === "") return;
	metric.count++;
	if (value === null) return;
	metric.numericCount++;
	metric.min = Math.min(metric.min, value);
	metric.max = Math.max(metric.max, value);
	const next = metric.sum + value;
	metric.correction += Math.abs(metric.sum) >= Math.abs(value) ? metric.sum - next + value : value - next + metric.sum;
	metric.sum = next;
}
function report(metric, name, rows) {
	const total = metric.sum + metric.correction;
	const sum = metric.numericCount > 0 && Number.isFinite(total) ? total : null;
	return {
		name,
		count: metric.count,
		numericCount: metric.numericCount,
		blankCount: rows - metric.count,
		invalidCount: metric.count - metric.numericCount,
		sum,
		min: metric.numericCount > 0 ? metric.min : null,
		max: metric.numericCount > 0 ? metric.max : null,
		avg: sum === null ? null : sum / metric.numericCount
	};
}
function summarizeTable(bytes, delimiter, params) {
	let buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	if (!isUtf8(buf) || buf.includes(0)) return {
		ok: false,
		error: "invalid-table-encoding"
	};
	if (buf.length >= 3 && buf.readUIntBE(0, 3) === 15711167) buf = buf.subarray(3);
	const requested = Array.from(new Set(params.columns ?? []));
	if (requested.length > 12) return {
		ok: false,
		error: "table-metric-limit"
	};
	const headLimit = params.head ?? 3;
	const groupLimit = params.groupLimit ?? 20;
	const projected = /* @__PURE__ */ new Set();
	const preview = /* @__PURE__ */ new Set();
	const rows = delimitedRows(buf.toString("latin1"), delimiter, (row) => row === 0 ? void 0 : row <= headLimit ? preview : projected, (start, end) => buf.toString("utf8", start, end), MAX_TABLE_COLUMNS);
	const first = rows.next();
	const headers = first.done ? [] : first.value;
	if (headers.some((header) => header.length > MAX_HEADER_LENGTH)) return {
		ok: false,
		error: "table-header-limit"
	};
	const indices = /* @__PURE__ */ new Map();
	const duplicates = /* @__PURE__ */ new Set();
	headers.forEach((header, index) => {
		if (indices.has(header)) duplicates.add(header);
		else indices.set(header, index);
		if (index < MAX_PREVIEW_COLUMNS) preview.add(index);
	});
	for (const column of [...requested, ...params.groupBy === void 0 ? [] : [params.groupBy]]) {
		const index = indices.get(column);
		if (index === void 0) return {
			ok: false,
			error: "unknown-table-column",
			column
		};
		if (duplicates.has(column)) return {
			ok: false,
			error: "ambiguous-table-column",
			column
		};
		projected.add(index);
		preview.add(index);
	}
	const metricIndices = requested.map((name) => indices.get(name));
	const groupIndex = params.groupBy === void 0 ? void 0 : indices.get(params.groupBy);
	const groups = /* @__PURE__ */ new Map();
	const metrics = requested.map(makeMetric);
	const head = [];
	const outputHeaders = headers.slice(0, MAX_PREVIEW_COLUMNS);
	let previewTruncated = outputHeaders.length < headers.length;
	let totalRows = 0;
	for (const cells of rows) {
		if (++totalRows > 1e5) return {
			ok: false,
			error: "table-row-limit"
		};
		if (head.length < headLimit) head.push(outputHeaders.map((_name, index) => {
			const cell = cells[index] ?? "";
			if (cell.length <= MAX_CELL_PREVIEW) return cell;
			previewTruncated = true;
			return cell.slice(0, MAX_CELL_PREVIEW - 1).replace(/[\uD800-\uDBFF]$/u, "") + "…";
		}));
		let group;
		if (groupIndex !== void 0) {
			const key = cells[groupIndex] ?? "";
			if (key.length > MAX_GROUP_KEY_LENGTH) return {
				ok: false,
				error: "table-group-key-limit",
				column: params.groupBy
			};
			group = groups.get(key);
			if (group === void 0) {
				if (groups.size >= MAX_TABLE_GROUPS) return {
					ok: false,
					error: "table-group-cardinality-limit"
				};
				group = {
					rows: 0,
					metrics: requested.map(makeMetric)
				};
				groups.set(key, group);
			}
			group.rows++;
		}
		for (const [index, column] of metricIndices.entries()) {
			const text = (cells[column] ?? "").trim();
			const value = readNumeric(text);
			addMetric(metrics[index], text, value);
			if (group) addMetric(group.metrics[index], text, value);
		}
	}
	const columns = metrics.map((metric, index) => report(metric, requested[index], totalRows));
	const result = {
		ok: true,
		sourceIsUntrusted: true,
		totalRows,
		columnCount: headers.length,
		headers: outputHeaders,
		head,
		previewTruncated,
		columns
	};
	if (groupIndex !== void 0) {
		result.groupBy = params.groupBy;
		result.groupCount = groups.size;
		result.groups = [...groups].sort(([aValue, a], [bValue, b]) => b.rows - a.rows || (aValue < bValue ? -1 : aValue > bValue ? 1 : 0)).slice(0, groupLimit).map(([value, row]) => ({
			value,
			rows: row.rows,
			columns: row.metrics.map((metric, index) => report(metric, requested[index], row.rows))
		}));
	}
	return result;
}
//#endregion
export { summarizeTable as n, delimitedRows as r, MAX_TABLE_BYTES as t };
