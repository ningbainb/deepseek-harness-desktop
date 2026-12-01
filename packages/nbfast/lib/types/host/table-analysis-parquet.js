import { Buffer } from 'node:buffer';
import { TextDecoder } from 'node:util';
import { MAX_TABLE_BYTES, MAX_TABLE_COLUMNS, MAX_TABLE_ROWS, TableInputError } from "./table-analysis-types.js";
const MAX_FOOTER_BYTES = 1024 * 1024;
const MAX_DECODED_BYTES = 64n * 1024n * 1024n;
const MAX_ROW_GROUPS = 1024;
const PARQUET_MAGIC = 0x31524150;
function cellText(value) {
    if (value == null)
        return '';
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'bigint' || typeof value === 'boolean')
        return String(value);
    if (value instanceof Date)
        return Number.isFinite(value.valueOf()) ? value.toISOString() : '';
    if (value instanceof Uint8Array) {
        if (value.byteLength > MAX_TABLE_BYTES / 2)
            throw new TableInputError('table-cell-budget');
        return Buffer.from(value.buffer, value.byteOffset, value.byteLength).toString('hex');
    }
    throw new TableInputError('unsupported-parquet-cell');
}
export async function readParquetRows(bytes, table) {
    const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (buf.length < 12 || buf.readUInt32LE(0) !== PARQUET_MAGIC || buf.readUInt32LE(buf.length - 4) !== PARQUET_MAGIC) {
        throw new TableInputError('invalid-parquet-table');
    }
    const footerSize = buf.readUInt32LE(buf.length - 8);
    if (footerSize > MAX_FOOTER_BYTES || footerSize > buf.length - 12)
        throw new TableInputError('parquet-footer-limit');
    const { parquetMetadata, parquetRead, parquetSchema } = await import('hyparquet');
    const { compressors } = await import('hyparquet-compressors');
    try {
        const decoder = new TextDecoder('utf-8', { ignoreBOM: true });
        const parsers = {
            jsonFromBytes: (data) => data && decoder.decode(data),
            geometryFromBytes: (data) => data,
            geographyFromBytes: (data) => data,
        };
        const metadata = parquetMetadata(bytes, { geoparquet: false, parsers });
        if (metadata.num_rows < 0n || metadata.num_rows > BigInt(MAX_TABLE_ROWS))
            throw new TableInputError('table-row-limit');
        if (metadata.row_groups.length > MAX_ROW_GROUPS || metadata.schema.length > MAX_TABLE_COLUMNS * 4) {
            throw new TableInputError('parquet-metadata-limit');
        }
        const schema = parquetSchema(metadata).children;
        const headers = schema.map(({ element }) => element.name);
        table.setHeaders(headers);
        if (new Set(headers).size !== headers.length)
            throw new TableInputError('invalid-parquet-table');
        const selected = new Set([...table.metricColumns, ...(table.headLimit ? table.previewColumns : [])].map(index => headers[index]));
        if (schema.some(({ element, children }) => selected.has(element.name) && (children.length > 0 || element.repetition_type === 'REPEATED'))) {
            throw new TableInputError('unsupported-parquet-cell');
        }
        let expanded = 0n;
        let rowsInGroups = 0n;
        for (const group of metadata.row_groups) {
            if (group.num_rows < 0n || group.columns.length > MAX_TABLE_COLUMNS * 4)
                throw new TableInputError('invalid-parquet-table');
            rowsInGroups += group.num_rows;
            for (const column of group.columns) {
                if (column.file_path)
                    throw new TableInputError('external-parquet-column');
                const info = column.meta_data;
                if (!info || info.total_uncompressed_size < 0n)
                    throw new TableInputError('invalid-parquet-table');
                if (selected.has(info.path_in_schema[0])) {
                    if (info.num_values !== group.num_rows || info.path_in_schema.length !== 1)
                        throw new TableInputError('invalid-parquet-table');
                    expanded += info.total_uncompressed_size;
                }
                if (expanded > MAX_DECODED_BYTES)
                    throw new TableInputError('parquet-expansion-limit');
            }
        }
        if (rowsInGroups !== metadata.num_rows)
            throw new TableInputError('invalid-parquet-table');
        let readBudget = buf.length * 2;
        const file = {
            byteLength: buf.byteLength,
            slice(start, end) {
                if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end < start || end > buf.length) {
                    throw new TableInputError('invalid-parquet-table');
                }
                readBudget -= end - start;
                if (readBudget < 0)
                    throw new TableInputError('parquet-read-budget');
                return Uint8Array.from(buf.subarray(start, end)).buffer;
            },
        };
        const totalRows = Number(metadata.num_rows);
        const previewEnd = Math.min(totalRows, table.headLimit);
        // A chunk's declared expansion and its pages' declared lengths are separate inputs.
        // Two projections can visit the same compressed pages for preview and metrics.
        let expansionBudget = Number(MAX_DECODED_BYTES) * 2;
        const boundedCompressors = {};
        for (const codec of Object.keys(compressors)) {
            const decompress = compressors[codec];
            if (!decompress)
                continue;
            boundedCompressors[codec] = (input, length) => {
                if (!Number.isSafeInteger(length) || length < 0 || length > Number(MAX_DECODED_BYTES) || length > expansionBudget) {
                    throw new TableInputError('parquet-expansion-limit');
                }
                expansionBudget -= length;
                return decompress(input, length);
            };
        }
        async function read(start, end, projection) {
            if (start === end)
                return;
            const indices = [...projection].sort((a, b) => a - b);
            if (indices.length === 0) {
                for (let row = start; row < end; row++)
                    table.addRow([]);
                return;
            }
            await parquetRead({
                file, metadata, compressors: boundedCompressors, parsers, rowFormat: 'array',
                rowStart: start, rowEnd: end, columns: indices.map(index => headers[index]),
                onComplete(rows) {
                    if (rows.length !== end - start)
                        throw new TableInputError('invalid-parquet-table');
                    for (const row of rows) {
                        const cells = [];
                        indices.forEach((column, index) => { cells[column] = cellText(row[index]); });
                        table.addRow(cells);
                    }
                },
            });
        }
        await read(0, previewEnd, table.previewColumns);
        await read(previewEnd, totalRows, table.metricColumns);
    }
    catch (error) {
        if (error instanceof TableInputError)
            throw error;
        throw new TableInputError('invalid-parquet-table');
    }
}
