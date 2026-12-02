import { strToU8, zipSync } from 'fflate'

export function workbookWithSheets(sheets: Array<{ name: string; rows: string; hidden?: boolean }>): Uint8Array {
  const ns = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
  const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
  const packageNs = 'http://schemas.openxmlformats.org/package/2006'
  const types = 'application/vnd.openxmlformats-officedocument.spreadsheetml'
  const parts: Record<string, Uint8Array> = {}
  const sheetNames: string[] = [], relationships: string[] = [], contentTypes: string[] = []
  for (const [index, sheet] of sheets.entries()) {
    const id = index + 1, part = `worksheets/sheet${id}.xml`
    sheetNames.push(`<sheet name="${sheet.name}" sheetId="${id}" r:id="rId${id}"${sheet.hidden ? ' state="hidden"' : ''}/>`)
    relationships.push(`<Relationship Id="rId${id}" Type="${rel}/worksheet" Target="${part}"/>`)
    contentTypes.push(`<Override PartName="/xl/${part}" ContentType="${types}.worksheet+xml"/>`)
    parts['xl/' + part] = strToU8(`<worksheet xmlns="${ns}"><sheetData>${sheet.rows}</sheetData></worksheet>`)
  }
  // Worksheet data can legally precede the relationship index in the ZIP.
  parts['[Content_Types].xml'] = strToU8(`<Types xmlns="${packageNs}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/xl/workbook.xml" ContentType="${types}.sheet.main+xml"/>${contentTypes.join('')}</Types>`)
  parts['_rels/.rels'] = strToU8(`<Relationships xmlns="${packageNs}/relationships"><Relationship Id="doc" Type="${rel}/officeDocument" Target="xl/workbook.xml"/></Relationships>`)
  parts['xl/workbook.xml'] = strToU8(`<workbook xmlns="${ns}" xmlns:r="${rel}"><sheets>${sheetNames.join('')}</sheets></workbook>`)
  parts['xl/_rels/workbook.xml.rels'] = strToU8(`<Relationships xmlns="${packageNs}/relationships">${relationships.join('')}</Relationships>`)
  return zipSync(parts, { level: 0 })
}
