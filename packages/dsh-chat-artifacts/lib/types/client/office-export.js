import { normalizeWorkbookDraft } from "../core/office-drafts.js";
import { escapeXml, OFFICE_RELS, officeArchive, officeContentTypes, officeRelationships, XML_HEADER } from "./ooxml-package.js";
export { officeFilename } from "./ooxml-package.js";
export const WORKBOOK_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const SPREADSHEET_NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
function columnLabel(index) {
    let label = '';
    for (let column = index + 1; column > 0; column = Math.floor((column - 1) / 26)) {
        label = String.fromCharCode(65 + (column - 1) % 26) + label;
    }
    return label;
}
function sheetText(value) {
    return escapeXml(value.replace(/_x[0-9a-f]{4}_/giu, match => '_x005F_' + match.slice(1))).replaceAll('\r', '&#13;');
}
function writeCell(ref, cell) {
    const start = '<c r="' + ref + '"';
    if ('formula' in cell)
        return start + '><f>' + escapeXml(cell.formula.slice(1)) + '</f></c>';
    if ('number' in cell)
        return start + '><v>' + cell.number + '</v></c>';
    if ('boolean' in cell)
        return start + ' t="b"><v>' + Number(cell.boolean) + '</v></c>';
    if ('text' in cell)
        return start + ' t="inlineStr"><is><t xml:space="preserve">' + sheetText(cell.text) + '</t></is></c>';
    return '';
}
export function exportWorkbook(input) {
    const { rows, validations } = normalizeWorkbookDraft(input);
    const rowXml = rows.map((row, index) => {
        const number = index + 1;
        return '<row r="' + number + '">' + row.map((cell, column) => writeCell(columnLabel(column) + number, cell)).join('') + '</row>';
    }).join('');
    const validationXml = !validations?.length ? '' : '<dataValidations count="' + validations.length + '">'
        + validations.map(({ range, choices }) => '<dataValidation type="list" allowBlank="1" showErrorMessage="1" sqref="' + range
            + '"><formula1>"' + sheetText(choices.join(',')) + '"</formula1></dataValidation>').join('')
        + '</dataValidations>';
    return officeArchive({
        '[Content_Types].xml': officeContentTypes({
            'xl/workbook.xml': WORKBOOK_MIME + '.main+xml',
            'xl/worksheets/sheet1.xml': 'application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml',
        }),
        '_rels/.rels': officeRelationships([['officeDocument', 'xl/workbook.xml']]),
        'xl/_rels/workbook.xml.rels': officeRelationships([['worksheet', 'worksheets/sheet1.xml']]),
        'xl/workbook.xml': XML_HEADER + '<workbook xmlns="' + SPREADSHEET_NS + '" xmlns:r="' + OFFICE_RELS + '">'
            + '<sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets><calcPr calcId="0" fullCalcOnLoad="1"/></workbook>',
        'xl/worksheets/sheet1.xml': XML_HEADER + '<worksheet xmlns="' + SPREADSHEET_NS + '"><sheetData>' + rowXml + '</sheetData>' + validationXml + '</worksheet>',
    });
}
