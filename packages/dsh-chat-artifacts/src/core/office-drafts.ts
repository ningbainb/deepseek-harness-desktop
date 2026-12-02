import {
  normalizeSheetRange,
  normalizeSpreadsheetFormula,
  WORKBOOK_COLUMN_LIMIT,
  WORKBOOK_ROW_LIMIT,
} from './spreadsheet-formula.ts'

const INVALID_XML_TEXT = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/u
const WORKBOOK_BYTE_LIMIT = 512 * 1024
const WORKBOOK_CELL_LIMIT = 30_000

export type WorkbookCell = { text: string } | { number: number } | { boolean: boolean } | { formula: string } | Record<string, never>

export interface WorkbookDraft {
  title: string
  rows: WorkbookCell[][]
  validations?: { range: string; choices: string[] }[]
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function text(value: unknown, max: number, label: string, multiline = false): string {
  if (typeof value !== 'string' || value.length > max || !value.isWellFormed() || INVALID_XML_TEXT.test(value)
    || (!multiline && /[\r\n\t]/u.test(value))) {
    throw new Error(label + ' must contain at most ' + max + ' characters of valid text.')
  }
  return value
}

function nonemptyLine(value: unknown, max: number, label: string): string {
  const line = text(value, max, label)
  if (!line.trim()) throw new Error(label + ' cannot be empty.')
  return line
}

function normalizeCell(value: unknown): WorkbookCell {
  if (!isObject(value)) throw new Error('Each Excel cell must be an object.')
  const keys = Object.keys(value)
  if (keys.length === 0) return {}
  if (keys.length !== 1) throw new Error('Each Excel cell requires one value type.')
  switch (keys[0]) {
    case 'text': return { text: text(value.text, 4096, 'Cell text', true) }
    case 'number':
      if (typeof value.number === 'number' && Number.isFinite(value.number)) return { number: value.number }
      break
    case 'boolean':
      if (typeof value.boolean === 'boolean') return { boolean: value.boolean }
      break
    case 'formula':
      if (typeof value.formula === 'string') return { formula: normalizeSpreadsheetFormula(value.formula) }
      break
  }
  throw new Error('Use text, a finite number, a boolean or a supported formula in an Excel cell.')
}

function normalizeValidation(value: unknown) {
  if (!isObject(value) || typeof value.range !== 'string' || value.range.length > 32 || !Array.isArray(value.choices)
    || value.choices.length < 1 || value.choices.length > 32) {
    throw new Error('An Excel dropdown requires one A1 range and 1 to 32 choices.')
  }
  const range = normalizeSheetRange(value.range)
  const choices = value.choices.map(choice => nonemptyLine(choice, 80, 'Dropdown choice'))
  if (choices.some(choice => /[",]/u.test(choice)) || choices.join(',').length > 253) {
    throw new Error('Excel dropdown choices must fit within 253 characters and exclude quotes and commas.')
  }
  return { range, choices }
}

export function normalizeWorkbookDraft(value: unknown): WorkbookDraft {
  if (!isObject(value) || !Array.isArray(value.rows) || value.rows.length < 1 || value.rows.length > WORKBOOK_ROW_LIMIT) {
    throw new Error('An Excel workbook requires 1 to 2000 rows.')
  }
  const title = nonemptyLine(value.title, 160, 'Workbook title').trim()
  let cells = 0
  let bytes = 0
  const encoder = new TextEncoder()
  const rows = value.rows.map(row => {
    if (!Array.isArray(row) || row.length > WORKBOOK_COLUMN_LIMIT) throw new Error('Excel rows may have up to 64 columns.')
    cells += row.length
    if (cells > WORKBOOK_CELL_LIMIT) throw new Error('An Excel workbook may contain up to 30000 cells.')
    const normalized = row.map(normalizeCell)
    bytes += encoder.encode(JSON.stringify(normalized)).byteLength
    if (bytes > WORKBOOK_BYTE_LIMIT) throw new Error('Excel row data exceeds 512 KiB.')
    return normalized
  })
  if (value.validations === undefined) return { title, rows }
  if (!Array.isArray(value.validations) || value.validations.length > 32) throw new Error('Use at most 32 Excel dropdown rules.')
  return { title, rows, validations: value.validations.map(normalizeValidation) }
}


