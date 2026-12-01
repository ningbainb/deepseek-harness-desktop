import { Buffer } from 'node:buffer';
import { posix } from 'node:path';
import { TextDecoder } from 'node:util';
import { crc32 } from 'node:zlib';
import { SaxesParser } from 'saxes';
import { fromBufferPromise } from 'yauzl';
import { MAX_TABLE_BYTES, MAX_TABLE_COLUMNS, MAX_TABLE_ROWS, TableInputError } from "./table-analysis-types.js";
const SPREADSHEET_NS = new Set([
    'http://schemas.openxmlformats.org/spreadsheetml/2006/main',
    'http://purl.oclc.org/ooxml/spreadsheetml/main',
]);
const RELATION_NS = new Set([
    'http://schemas.openxmlformats.org/officeDocument/2006/relationships',
    'http://purl.oclc.org/ooxml/officeDocument/relationships',
]);
const PACKAGE_RELATION_NS = 'http://schemas.openxmlformats.org/package/2006/relationships';
const WORKBOOK = 'xl/workbook.xml';
const RELATIONSHIPS = 'xl/_rels/workbook.xml.rels';
const MAX_ARCHIVE_ENTRIES = 4096;
const MAX_SHARED_STRINGS = 200_000;
const MAX_CELL_LENGTH = 32_767;
function invalidExcel() {
    throw new TableInputError('invalid-excel-table');
}
function attribute(tag, name) {
    return Object.hasOwn(tag.attributes, name) ? tag.attributes[name].value : undefined;
}
function packagePart(target) {
    if (!/^[A-Za-z0-9_./-]+$/u.test(target))
        invalidExcel();
    const path = posix.normalize(target.startsWith('/') ? target.slice(1) : posix.join('xl', target));
    if (!path.startsWith('xl/') || !path.endsWith('.xml'))
        invalidExcel();
    return path;
}
async function parsePart(zip, entry, limit, root, namespaces, events) {
    if (!entry || !entry.canDecodeFileData())
        invalidExcel();
    if (entry.uncompressedSize > limit)
        throw new TableInputError('excel-expansion-limit');
    const parser = new SaxesParser({ xmlns: true });
    const ancestors = [];
    parser.on('error', invalidExcel);
    parser.on('doctype', invalidExcel);
    parser.on('opentag', tag => {
        if (ancestors.length >= 40 || (ancestors.length === 0 && (tag.local !== root || !namespaces.has(tag.uri))))
            invalidExcel();
        if (namespaces.has(tag.uri))
            events.open?.(tag, ancestors);
        ancestors.push(namespaces.has(tag.uri) ? tag.local : '');
    });
    parser.on('closetag', tag => {
        ancestors.pop();
        if (namespaces.has(tag.uri))
            events.close?.(tag, ancestors);
    });
    if (events.text) {
        parser.on('text', events.text);
        parser.on('cdata', events.text);
    }
    const stream = await zip.openReadStreamPromise(entry);
    let checksum = 0;
    let size = 0;
    let decoder;
    let firstByte;
    for await (const data of stream) {
        let chunk = data;
        size += chunk.byteLength;
        if (size > limit || size > entry.uncompressedSize)
            throw new TableInputError('excel-expansion-limit');
        checksum = crc32(chunk, checksum);
        if (!decoder) {
            if (firstByte)
                chunk = Buffer.concat([firstByte, chunk]);
            if (chunk.length < 2) {
                firstByte = chunk;
                continue;
            }
            const encoding = chunk[0] === 0xff && chunk[1] === 0xfe ? 'utf-16le'
                : chunk[0] === 0xfe && chunk[1] === 0xff ? 'utf-16be' : 'utf-8';
            decoder = new TextDecoder(encoding, { fatal: true });
            firstByte = undefined;
        }
        parser.write(decoder.decode(chunk, { stream: true }));
    }
    if (!decoder || size !== entry.uncompressedSize || checksum !== entry.crc32)
        invalidExcel();
    parser.write(decoder.decode()).close();
}
async function sharedStrings(zip, entry) {
    const strings = [];
    let current = '';
    let reading = false;
    if (entry)
        await parsePart(zip, entry, 16 * 1024 * 1024, 'sst', SPREADSHEET_NS, {
            open(tag, parents) {
                if (tag.local === 'si' && parents.length === 1)
                    current = '';
                if (tag.local === 't' && parents[1] === 'si' && (parents.length === 2 || (parents.length === 3 && parents[2] === 'r')))
                    reading = true;
            },
            text(value) {
                if (!reading)
                    return;
                current += value;
                if (current.length > MAX_CELL_LENGTH)
                    throw new TableInputError('excel-cell-limit');
            },
            close(tag, parents) {
                if (tag.local === 't')
                    reading = false;
                if (tag.local === 'si' && parents.length === 1) {
                    if (strings.length >= MAX_SHARED_STRINGS)
                        throw new TableInputError('excel-shared-string-limit');
                    strings.push(current);
                }
            },
        });
    return strings;
}
function worksheetIndex(address, next, row) {
    if (address === undefined)
        return next;
    const match = /^([A-Z]{1,3})([1-9]\d{0,6})$/u.exec(address);
    if (!match || Number(match[2]) !== row)
        invalidExcel();
    let col = 0;
    for (const ch of match[1])
        col = col * 26 + ch.charCodeAt(0) - 64;
    return col - 1;
}
async function readWorksheet(zip, entry, strings, table) {
    let header = false;
    let previousRow = 0;
    let rowNumber = 0;
    let row;
    let nextColumn = 0;
    let cell;
    let reading;
    await parsePart(zip, entry, MAX_TABLE_BYTES, 'worksheet', SPREADSHEET_NS, {
        open(tag, parents) {
            if (tag.local === 'row' && parents.length === 2 && parents[1] === 'sheetData') {
                rowNumber = Number(attribute(tag, 'r') ?? previousRow + 1);
                if (!Number.isSafeInteger(rowNumber) || rowNumber <= previousRow || rowNumber > 1_048_576)
                    invalidExcel();
                row = [];
                nextColumn = 0;
            }
            else if (row && tag.local === 'c' && parents.length === 3 && parents[2] === 'row') {
                const index = worksheetIndex(attribute(tag, 'r'), nextColumn, rowNumber);
                if (index < nextColumn)
                    invalidExcel();
                if (index >= MAX_TABLE_COLUMNS)
                    throw new TableInputError('table-column-limit');
                nextColumn = index + 1;
                cell = { index, kind: attribute(tag, 't'), value: '' };
            }
            else if (cell && parents[3] === 'c') {
                if (tag.local === 'v' && parents.length === 4)
                    reading = 'v';
                if (tag.local === 't' && parents[4] === 'is' && (parents.length === 5 || (parents.length === 6 && parents[5] === 'r')))
                    reading = 't';
            }
        },
        text(value) {
            if (!reading || !cell)
                return;
            cell.value += value;
            if (cell.value.length > MAX_CELL_LENGTH)
                throw new TableInputError('excel-cell-limit');
        },
        close(tag, parents) {
            if (tag.local === reading)
                reading = undefined;
            if (cell && row && tag.local === 'c' && parents.length === 3) {
                let { value } = cell;
                if (cell.kind === 's') {
                    if (!/^(?:0|[1-9]\d{0,5})$/u.test(value) || Number(value) >= strings.length)
                        invalidExcel();
                    value = strings[Number(value)];
                }
                else if (cell.kind === 'b') {
                    if (value)
                        value = value === '1' ? 'TRUE' : 'FALSE';
                }
                // Formula expressions are skipped. A cached value, when present, follows the normal cell type.
                row[cell.index] = value;
                cell = undefined;
            }
            if (row && tag.local === 'row' && parents.length === 2) {
                if (header) {
                    if (rowNumber - previousRow > MAX_TABLE_ROWS)
                        throw new TableInputError('table-row-limit');
                    for (let skipped = previousRow + 1; skipped < rowNumber; skipped++)
                        table.addRow([]);
                    table.addRow(row);
                }
                else if (row.some(value => value !== undefined && value !== '')) {
                    header = true;
                    table.setHeaders(row);
                }
                previousRow = rowNumber;
                row = undefined;
            }
        },
    });
    if (!header)
        table.setHeaders([]);
}
export async function readExcelRows(bytes, table) {
    const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let zip;
    try {
        zip = await fromBufferPromise(buffer, { autoClose: false, lazyEntries: true, validateEntrySizes: true, strictFileNames: true });
        if (zip.entryCount > MAX_ARCHIVE_ENTRIES)
            throw new TableInputError('excel-archive-entry-limit');
        const entries = new Map();
        const names = new Set();
        for await (const entry of zip.eachEntry()) {
            const key = entry.fileName.normalize('NFC').toLowerCase();
            if (names.has(key))
                invalidExcel();
            names.add(key);
            entries.set(entry.fileName, entry);
        }
        let sheetId;
        await parsePart(zip, entries.get(WORKBOOK), 1024 * 1024, 'workbook', SPREADSHEET_NS, {
            open(tag, parents) {
                if (sheetId !== undefined || tag.local !== 'sheet' || parents.length !== 2 || parents[1] !== 'sheets')
                    return;
                const id = Object.values(tag.attributes).find(attr => attr.local === 'id' && RELATION_NS.has(attr.uri));
                if (!id?.value)
                    invalidExcel();
                sheetId = id.value;
            },
        });
        if (!sheetId)
            invalidExcel();
        let worksheet;
        let stringsPart;
        await parsePart(zip, entries.get(RELATIONSHIPS), 1024 * 1024, 'Relationships', new Set([PACKAGE_RELATION_NS]), {
            open(tag, parents) {
                if (tag.local !== 'Relationship' || parents.length !== 1)
                    return;
                const id = attribute(tag, 'Id');
                const type = attribute(tag, 'Type');
                const isWorksheet = id === sheetId;
                const isStrings = [...RELATION_NS].some(ns => type === ns + '/sharedStrings');
                if (!isWorksheet && !isStrings)
                    return;
                const mode = attribute(tag, 'TargetMode');
                const target = attribute(tag, 'Target');
                if (!target || (mode !== undefined && mode !== 'Internal'))
                    invalidExcel();
                if (isWorksheet) {
                    if (worksheet || ![...RELATION_NS].some(ns => type === ns + '/worksheet'))
                        invalidExcel();
                    worksheet = packagePart(target);
                }
                else {
                    if (stringsPart)
                        invalidExcel();
                    stringsPart = packagePart(target);
                }
            },
        });
        if (!worksheet || (stringsPart && !entries.has(stringsPart)))
            invalidExcel();
        const strings = await sharedStrings(zip, stringsPart ? entries.get(stringsPart) : undefined);
        await readWorksheet(zip, entries.get(worksheet), strings, table);
    }
    catch (error) {
        if (error instanceof TableInputError)
            throw error;
        invalidExcel();
    }
    finally {
        zip?.close();
    }
}
