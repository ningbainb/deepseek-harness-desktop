import { asObject, McpAppError } from './mcp-apps.ts'

export const tableTypes = ['text', 'date', 'number', 'check'] as const
export const TABLE_FIELD_LIMIT = 12
export const TABLE_CELL_LIMIT = 250
export type TableField = { id: string; label: string; type: typeof tableTypes[number] }
export type TableCells = Record<string, string | boolean>
export type TableDraft = { key: string; value: TableCells }
export type TableRow = TableDraft & { revision: string }
export type TableVersion = Pick<TableRow, 'key' | 'revision'>
export type TableBatch = { operation: 'append'; entries: TableDraft[] } | { operation: 'undo'; entries: TableVersion[] }

function invalid(message: string): never {
  throw new McpAppError(-32602, message)
}

export function tableFields(input: unknown): TableField[] {
  if (!Array.isArray(input) || !input.length || input.length > TABLE_FIELD_LIMIT) invalid('Expected 1 to 12 fields')
  const ids = new Set<string>()
  const labels = new Set<string>()
  return input.map(item => {
    const field = asObject(item)
    const id = field?.id
    const type = tableTypes.find(value => value === field?.type)
    const label = typeof field?.label === 'string' ? field.label.trim() : ''
    if (!field || Object.keys(field).length !== 3 || typeof id !== 'string' || !/^[a-z][a-z0-9_]{0,31}$/u.test(id)
      || id in Object.prototype || id === 'prototype' || ids.has(id) || !type || !label || label.length > 40
      || /[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(label) || labels.has(label.toLowerCase())) {
      invalid('Use distinct field labels, stable lowercase IDs and supported field types')
    }
    ids.add(id)
    labels.add(label.toLowerCase())
    return { id, type, label }
  })
}

// Rows are sparse. Appending or reordering fields never rewrites a user's records.
export function keepsTableFields(previous: TableField[], next: TableField[]) {
  return previous.every(old => next.some(field => field.id === old.id && field.type === old.type))
}

export function tableCells(fields: TableField[], input: unknown): TableCells {
  const data = asObject(input)
  if (!data || Object.keys(data).some(id => !fields.some(field => field.id === id))) invalid('Unknown table field')
  const cells: TableCells = {}
  for (const { id, type } of fields) {
    if (!Object.hasOwn(data, id)) continue
    const raw = data[id]
    if (type === 'check') {
      if (typeof raw !== 'boolean') invalid('Expected a checkbox value')
      cells[id] = raw
      continue
    }
    if (typeof raw !== 'string' && !(type === 'number' && typeof raw === 'number')) invalid('Invalid cell')
    const source = String(raw)
    // Keep cell-internal spreadsheet whitespace, including blank lines, through
    // paste, editing and .dshapp round trips. Retain the single-line trim policy.
    const text = type === 'text' && /[\r\n\t]/u.test(source) ? source.replace(/\r\n?/gu, '\n') : source.trim()
    if (!text.trim()) continue
    if (text.length > TABLE_CELL_LIMIT || /[\u0000-\u0008\u000b-\u001f\u007f]/u.test(text)) invalid('Invalid text')
    if (type === 'date' && (!/^(?!0000)\d{4}-\d{2}-\d{2}$/u.test(text)
      || !Number.isFinite(Date.parse(text)) || new Date(text).toISOString().slice(0, 10) !== text)) invalid('Expected YYYY-MM-DD')
    // At most 512 rows of 10 digits and 2 decimal places fit safely in integer hundredths.
    if (type === 'number' && !/^-?\d{1,10}(?:\.\d{1,2})?$/u.test(text)) invalid('Expected a number with at most two decimal places')
    cells[id] = text
  }
  if (!Object.keys(cells).length) invalid('Enter at least one value')
  return cells
}

export function tableRowKey(value: unknown): string {
  if (typeof value !== 'string' || !/^row:\d{13}:[a-f0-9]{32}$/u.test(value)) invalid('Invalid row ID')
  return value
}

export function newRowKey(uuid: string): string {
  return tableRowKey('row:' + Date.now() + ':' + uuid.replaceAll('-', ''))
}

export function tableTotal(rows: readonly TableRow[], id: string): string {
  let hundredths = 0
  for (const row of rows) hundredths += Math.round(Number(row.value[id] ?? 0) * 100)
  return (hundredths / 100).toFixed(2)
}
