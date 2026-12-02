import { TableInputError } from "./table-analysis-types.js";
/** CSV/TSV record scanner. Boundaries are always parsed, even for a skipped field. */
export function* delimitedRows(text, delimiter, columnsForRow, decode = (start, end) => text.slice(start, end), { maxColumns = Infinity, requireClosedQuotes = false } = {}) {
    const controls = /["\r\n]/g;
    // Use an escaped code unit so callers of the generic parser can supply a
    // punctuation separator. Separators match one code unit.
    const separator = delimiter.length === 1 ? delimiter.charCodeAt(0) : -1;
    const escaped = separator < 0 ? '' : '\\u' + separator.toString(16).padStart(4, '0');
    const tokens = new RegExp('["\r\n' + escaped + ']', 'g');
    let row = 0;
    let cells = [];
    let column = 0;
    let columns = columnsForRow?.(row);
    let keep = columns?.has(column) ?? true;
    let start = 0;
    let prefix = '';
    let hasText = false;
    let quoted = false;
    let pos = 0;
    let recordStart = 0;
    while (pos < text.length) {
        if (maxColumns === Infinity && column === 0 && pos === start && !quoted && !hasText && columns?.size === 0) {
            // Jump over unselected records only when their width does not need validation.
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
        if (i > pos)
            hasText = true;
        const code = text.charCodeAt(i);
        if (quoted && code === 34) {
            if (keep)
                prefix += decode(start, i);
            if (text.charCodeAt(i + 1) === 34) {
                start = ++i; // The second quote becomes part of the next literal span.
                hasText = true;
            }
            else {
                quoted = false;
                start = i + 1;
            }
        }
        else if (!quoted && code === 34 && !hasText) {
            quoted = true;
            start = i + 1;
        }
        else if (!quoted && (code === separator || code === 13 || code === 10)) {
            if (keep)
                cells[column] = prefix + decode(start, i);
            if (code === separator) {
                column++;
                if (column >= maxColumns)
                    throw new RangeError('table-column-limit');
            }
            else {
                if (code === 13 && text.charCodeAt(i + 1) === 10)
                    i++;
                yield cells;
                cells = [];
                column = 0;
                recordStart = i + 1;
                row++;
                columns = columnsForRow?.(row);
            }
            start = i + 1;
            prefix = '';
            hasText = false;
            keep = columns?.has(column) ?? true;
        }
        else {
            hasText = true;
        }
        pos = i + 1;
    }
    if (quoted && requireClosedQuotes)
        throw new TableInputError('unclosed-table-quote');
    if (hasText || pos > recordStart) {
        if (keep)
            cells[column] = prefix + decode(start, text.length);
        yield cells;
    }
}
