import { APP_ENTRY_LIMIT, APP_STORAGE_QUOTA } from "./private-app.js";
import { TABLE_FIELD_LIMIT, tableCells } from "./private-table.js";
// TSV copied from a spreadsheet can quote cells and double literal quotes.
// Our single-line text fields reject embedded tabs and newlines rather than
// interpreting a fragment of a quoted cell as a separate record.
function cells(line) {
    return line.split('\t', TABLE_FIELD_LIMIT + 1).map(raw => {
        const text = raw.trim();
        if (!text.startsWith('"'))
            return text;
        if (!/^"(?:[^"]|"")*"$/u.test(text))
            throw new Error('Invalid quoted cell');
        return text.slice(1, -1).replaceAll('""', '"');
    });
}
export function previewTablePaste(text, fields, available, header) {
    const result = {
        header: header ?? false, columns: [], total: 0, errors: [],
        rows: [], issue: undefined,
    };
    if (!text)
        return result;
    if (text.length > APP_STORAGE_QUOTA)
        return { ...result, issue: 'capacity' };
    const lines = text.replace(/^\uFEFF/u, '').replace(/\r\n?/gu, '\n').replace(/\n$/u, '').split('\n', APP_ENTRY_LIMIT + 2);
    let first;
    try {
        first = cells(lines[0]);
    }
    catch {
        return { ...result, errors: [1] };
    }
    const labels = new Map(fields.map(field => [field.label.toLowerCase(), field]));
    const named = first.map(label => labels.get(label.toLowerCase()));
    result.header = header ?? named.some(Boolean);
    result.total = lines.length - Number(result.header);
    if (result.total > available)
        return { ...result, issue: 'capacity' };
    if (result.header) {
        if (named.some(field => !field) || new Set(named).size !== named.length)
            return { ...result, issue: 'header' };
        result.columns = named;
    }
    else
        result.columns = fields.slice(0, first.length);
    for (let index = Number(result.header); index < lines.length; index++) {
        try {
            const values = cells(lines[index]);
            if (values.length !== result.columns.length)
                throw new Error('Mismatched column count');
            const input = {};
            result.columns.forEach(({ id, type }, i) => {
                const value = values[i];
                if (!value)
                    return;
                if (type !== 'check')
                    input[id] = value;
                else if (/^(?:true|yes|1|是)$/iu.test(value))
                    input[id] = true;
                else if (/^(?:false|no|0|否)$/iu.test(value))
                    input[id] = false;
                else
                    throw new Error('Invalid check value');
            });
            result.rows.push(tableCells(fields, input));
        }
        catch {
            result.errors.push(index + 1);
        }
    }
    // Never expose a partially valid set as ready for insertion.
    if (result.errors.length)
        result.rows = [];
    return result;
}
