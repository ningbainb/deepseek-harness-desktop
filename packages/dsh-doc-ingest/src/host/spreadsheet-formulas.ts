import { resolve } from 'node:path/posix'
import type { DOMParser, Element } from 'linkedom'
import { odsAttribute, odsElement, unsupportedOdsStructure } from './ods-names.ts'
import { OdsTableStyles } from './ods-table-styles.ts'

interface Formula {
  address: string
  expression: string
}

interface ArchiveParts {
  shouldRead(name: string): boolean
  readPart(name: string, data: Buffer): void
}
type OdsSheet = { name: string; hidden: boolean }

type XmlDocument = ReturnType<DOMParser['parseFromString']>

const MAX_FORMULAS = 5000
const MAX_EXPRESSION_LENGTH = 8192
const MAX_FORMULA_CHARS = 1024 * 1024

function selectChildren(node: Element, name: string): Element[] {
  return Array.from(node.children).filter(child => child.tagName.split(':').at(-1) === name)
}

function selectDescendants(node: XmlDocument | Element, name: string): Element[] {
  const elements = node.querySelectorAll('*') as Iterable<Element>
  return Array.from(elements).filter(child => child.tagName.split(':').at(-1) === name)
}

function utf8(bytes: Buffer): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes)
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes)
  return new TextDecoder().decode(bytes)
}

function codeFence(text: string, minimum: number): string {
  let length = minimum
  for (const run of text.matchAll(/`+/gu)) length = Math.max(length, run[0].length + 1)
  return '`'.repeat(length)
}

function markdownLiteral(text: string): string {
  const inline = text.replace(/[\r\n]/gu, ' ')
  const fence = codeFence(inline, 1)
  return fence + ' ' + inline + ' ' + fence
}

function formulaLine({ address, expression }: Formula): string {
  if (!/[\r\n]/u.test(expression)) return '- ' + address + ' ' + markdownLiteral(expression)
  const fence = codeFence(expression, 3)
  const lines = expression.replace(/\r\n?/gu, '\n').split('\n')
  return ['- ' + address, '', ...[fence, ...lines, fence].map(line => '  ' + line)].join('\n')
}

function columnName(index: number): string {
  let position = index
  let result = ''
  while (position > 0) {
    position--
    result = String.fromCharCode(65 + position % 26) + result
    position = Math.floor(position / 26)
  }
  return result
}

function repeatLength(node: Element, attribute: string): number {
  const count = Number(odsAttribute(node, 'table', attribute) ?? 1)
  return Number.isSafeInteger(count) && count > 0 ? Math.min(count, 1_048_576) : 1
}

export async function createSpreadsheetFormulaReader(format: 'xlsx' | 'ods'): Promise<{
  odsSheets: ReadonlyMap<string, OdsSheet>
  index: ArchiveParts
  select(sheetNames: readonly string[], allOdsSheets?: boolean): ArchiveParts
  markdown(sheetNames: readonly string[]): string
}> {
  const { DOMParser } = await import('linkedom')
  const odsStyles = new OdsTableStyles()
  const odsSheets = new Map<string, OdsSheet>()
  const worksheetFormulas = new Map<string, Formula[]>()
  const idToPart = new Map<string, string>()
  const sheetToId = new Map<string, string>()
  let formulasCount = 0
  let formulaChars = 0

  const pushFormula = (formulas: Formula[], address: string, expression: string | null | undefined): void => {
    if (!expression) return
    formulasCount++
    formulaChars += expression.length
    if (formulasCount > MAX_FORMULAS || expression.length > MAX_EXPRESSION_LENGTH || formulaChars > MAX_FORMULA_CHARS) {
      throw new Error('Spreadsheet formula data exceeds the document extraction limit.')
    }
    formulas.push({ address, expression })
  }

  function readXlsxPart(name: string, xml: XmlDocument): void {
    if (name === 'xl/workbook.xml') {
      for (const sheet of selectDescendants(xml, 'sheet')) {
        const sheetName = sheet.getAttribute('name')
        const id = sheet.getAttribute('r:id')
        if (sheetName && id) sheetToId.set(sheetName, id)
      }
    } else if (name === 'xl/_rels/workbook.xml.rels') {
      for (const rel of selectDescendants(xml, 'Relationship')) {
        const id = rel.getAttribute('Id')
        const path = rel.getAttribute('Target')
        const relation = rel.getAttribute('Type')
        if (id && path && relation?.endsWith('/worksheet') && rel.getAttribute('TargetMode') !== 'External') {
          idToPart.set(id, resolve('/xl', path).slice(1))
        }
      }
    } else {
      const formulas: Formula[] = []
      for (const cell of selectDescendants(xml, 'c')) {
        const address = cell.getAttribute('r')
        const formula = selectChildren(cell, 'f')[0]
        if (!address || !formula || !/^[A-Z]{1,3}[1-9]\d{0,6}$/iu.test(address)) continue
        const text = formula.textContent?.trim()
        if (text) pushFormula(formulas, address, `=${text}`)
        else if (formula.getAttribute('t') === 'shared') {
          const sharedGroup = formula.getAttribute('si') ?? ''
          if (/^\d{1,8}$/u.test(sharedGroup)) pushFormula(formulas, address, `Shared formula group ${sharedGroup}`)
        }
      }
      if (formulas.length) worksheetFormulas.set(name, formulas)
    }
  }

  function readOdsPart(xml: XmlDocument, selected: ReadonlySet<string>, all: boolean): void {
    const root: Element | null = xml.querySelector('*')
    if (!root) return
    odsStyles.load(root, false)
    const body = Array.from(root.children).find(child => odsElement(child, 'office', 'body'))
    const spreadsheet = body && Array.from(body.children).find(child => odsElement(child, 'office', 'spreadsheet'))
    if (!spreadsheet || body?.tagName !== 'office:body' || spreadsheet.tagName !== 'office:spreadsheet') unsupportedOdsStructure()
    const sourceNames = new Set<string>()
    for (const sheet of spreadsheet.children) {
      const isSheet = odsElement(sheet, 'table', 'table')
      if (isSheet !== (sheet.tagName === 'table:table')) unsupportedOdsStructure()
      if (!isSheet) continue
      // OfficeParser generates SheetN for a name attribute using a different prefix.
      // Only bind a unique AST label to a unique name in the source workbook.
      const fallback = `Sheet${odsSheets.size + 1}`
      const name = odsAttribute(sheet, 'table', 'name') || fallback
      const parserName = sheet.getAttribute('table:name') || fallback
      if (sourceNames.has(name) || odsSheets.has(parserName)) unsupportedOdsStructure()
      sourceNames.add(name)
      const hidden = odsStyles.isHidden(odsAttribute(sheet, 'table', 'style-name'))
      odsSheets.set(parserName, { name, hidden })
      if (hidden || !(all || selected.has(name))) continue
      const formulas: Formula[] = []
      let row = 1
      for (const record of selectDescendants(sheet, 'table-row')) {
        const isRow = odsElement(record, 'table', 'table-row')
        if (isRow !== (record.tagName === 'table:table-row')) unsupportedOdsStructure()
        if (!isRow) continue
        let column = 1
        const rowCount = repeatLength(record, 'number-rows-repeated')
        for (const cell of Array.from(record.children)) {
          const tag = cell.tagName.split(':').at(-1)
          if (tag !== 'table-cell' && tag !== 'covered-table-cell') continue
          const isCell = odsElement(cell, 'table', tag)
          if (isCell !== (cell.tagName === 'table:' + tag)) unsupportedOdsStructure()
          if (!isCell) continue
          const columns = repeatLength(cell, 'number-columns-repeated')
          const first = `${columnName(column)}${row}`
          const address = rowCount + columns === 2 ? first : `${first}:${columnName(column + columns - 1)}${row + rowCount - 1}`
          pushFormula(formulas, address, odsAttribute(cell, 'table', 'formula'))
          column += columns
        }
        row += rowCount
      }
      if (formulas.length) worksheetFormulas.set(name, formulas)
    }
  }

  return {
    odsSheets,
    index: format === 'xlsx' ? {
      shouldRead: name => name === 'xl/workbook.xml' || name === 'xl/_rels/workbook.xml.rels',
      readPart(name, data) { readXlsxPart(name, new DOMParser().parseFromString(utf8(data), 'text/xml')) },
    } : {
      shouldRead: name => name === 'styles.xml',
      readPart(_name, data) {
        const root = new DOMParser().parseFromString(utf8(data), 'text/xml').querySelector('*')
        if (root) odsStyles.load(root, true)
      },
    },
    select(sheetNames, allOdsSheets = false) {
      const selected = new Set(sheetNames)
      const parts = new Set(sheetNames.map(name => idToPart.get(sheetToId.get(name) ?? '')))
      return {
        shouldRead: name => format === 'ods' ? name === 'content.xml' : parts.has(name),
        readPart(name, data) {
          const xml = new DOMParser().parseFromString(utf8(data), 'text/xml')
          if (format === 'xlsx') readXlsxPart(name, xml)
          else readOdsPart(xml, selected, allOdsSheets)
        },
      }
    },
    markdown(sheetNames) {
      const sections = sheetNames.flatMap(name => {
        const key = format === 'ods' ? name : idToPart.get(sheetToId.get(name) ?? '') ?? ''
        const entries = worksheetFormulas.get(key) ?? []
        if (!entries.length) return []
        return [`\n\n### Formulas in ${markdownLiteral(name)}\n\n${entries.map(formulaLine).join('\n')}`]
      })
      return sections.join('')
    },
  }
}
