import { normalizeWorkbookDraft, type WorkbookCell, type WorkbookDraft } from '../core/office-drafts.ts'
import { escapeXml, OFFICE_RELS, officeArchive, officeContentTypes, officeRelationships, XML_HEADER } from './ooxml-package.ts'

export { officeFilename } from './ooxml-package.ts'

export const WORKBOOK_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
const SPREADSHEET_NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'

function columnLabel(index: number): string {
  let label = ''
  for (let column = index + 1; column > 0; column = Math.floor((column - 1) / 26)) {
    label = String.fromCharCode(65 + (column - 1) % 26) + label
  }
  return label
}

function sheetText(value: string): string {
  return escapeXml(value.replace(/_(?=x[0-9a-f]{4}_)/giu, '_x005F_')).replaceAll('\r', '&#13;')
}

function writeCell(ref: string, cell: WorkbookCell): string {
  const start = '<c r="' + ref + '"'
  if ('formula' in cell) return start + '><f>' + escapeXml(cell.formula.slice(1)) + '</f></c>'
  if ('number' in cell) return start + '><v>' + cell.number + '</v></c>'
  if ('boolean' in cell) return start + ' t="b"><v>' + Number(cell.boolean) + '</v></c>'
  if ('text' in cell) return start + ' t="inlineStr"><is><t xml:space="preserve">' + sheetText(cell.text) + '</t></is></c>'
  return ''
}

function worksheet(rows: WorkbookCell[][], validations = ''): string {
  const rowXml = rows.map((row, index) => {
    const number = index + 1
    return '<row r="' + number + '">' + row.map((cell, column) => writeCell(columnLabel(column) + number, cell)).join('') + '</row>'
  }).join('')
  return XML_HEADER + '<worksheet xmlns="' + SPREADSHEET_NS + '"><sheetData>' + rowXml + '</sheetData>' + validations + '</worksheet>'
}

export function exportWorkbook(input: WorkbookDraft): Uint8Array<ArrayBuffer> {
  const { rows, validations = [] } = normalizeWorkbookDraft(input)
  const choiceRows: WorkbookCell[][] = []
  const names: string[] = []
  const rules = validations.map(({ range, choices }) => {
    let formula = '"' + sheetText(choices.join(',')) + '"'
    // Inline lists can trim leading spaces or read OOXML escape sequences as ordinary formula text.
    if (choices.some(choice => choice !== choice.trim() || /_x[0-9a-f]{4}_/iu.test(choice))) {
      const row = choiceRows.push(choices.map(text => ({ text })))
      formula = 'Dropdown_' + row
      names.push('<definedName name="' + formula + '">Dropdowns!$A$' + row + ':$' + columnLabel(choices.length - 1) + '$' + row + '</definedName>')
    }
    return '<dataValidation type="list" allowBlank="1" showErrorMessage="1" sqref="' + range
      + '"><formula1>' + formula + '</formula1></dataValidation>'
  })
  const validationXml = rules.length ? '<dataValidations count="' + rules.length + '">' + rules.join('') + '</dataValidations>' : ''
  const worksheetType = 'application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml'
  const types: Record<string, string> = { 'xl/workbook.xml': WORKBOOK_MIME + '.main+xml', 'xl/worksheets/sheet1.xml': worksheetType }
  const sheets: Record<string, string> = { 'xl/worksheets/sheet1.xml': worksheet(rows, validationXml) }
  const relationships: [string, string][] = [['worksheet', 'worksheets/sheet1.xml']]
  if (choiceRows.length) {
    types['xl/worksheets/sheet2.xml'] = worksheetType
    sheets['xl/worksheets/sheet2.xml'] = worksheet(choiceRows)
    relationships.push(['worksheet', 'worksheets/sheet2.xml'])
  }
  return officeArchive({
    '[Content_Types].xml': officeContentTypes(types),
    '_rels/.rels': officeRelationships([['officeDocument', 'xl/workbook.xml']]),
    'xl/_rels/workbook.xml.rels': officeRelationships(relationships),
    'xl/workbook.xml': XML_HEADER + '<workbook xmlns="' + SPREADSHEET_NS + '" xmlns:r="' + OFFICE_RELS + '">'
      + '<sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/>'
      + (choiceRows.length ? '<sheet name="Dropdowns" sheetId="2" state="hidden" r:id="rId2"/>' : '')
      + '</sheets>' + (names.length ? '<definedNames>' + names.join('') + '</definedNames>' : '')
      + '<calcPr calcId="0" fullCalcOnLoad="1"/></workbook>',
    ...sheets,
  })
}
