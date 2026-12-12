import { APP_ENTRY_LIMIT, APP_STORAGE_QUOTA } from './private-app.ts'
import { TABLE_CELL_LIMIT, TABLE_FIELD_LIMIT, tableCells, type TableCells, type TableField } from './private-table.ts'

// Spreadsheet TSV quotes cells containing tabs and line breaks. Scan logical
// records before unescaping, keeping only enough rows/columns to detect overflow.
function records(text: string): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let start = 0
  let leading = true
  let quoted = false
  for (let i = 0; i <= text.length; i++) {
    const char = text[i]
    if (i === text.length || !quoted && (char === '\t' || char === '\n')) {
      if (row.length <= TABLE_FIELD_LIMIT) row.push(text.slice(start, i))
      if (char !== '\t') {
        rows.push(row)
        if (rows.length >= APP_ENTRY_LIMIT + 2) break
        row = []
      }
      start = i + 1
      leading = true
    } else if (quoted) {
      if (char === '"') {
        if (text[i + 1] === '"') i++
        else quoted = false
      }
    } else if (leading && char.trim()) {
      leading = false
      quoted = char === '"'
    }
  }
  return rows
}

function cells(row: string[]): string[] {
  return row.map(raw => {
    const text = raw.trim()
    if (!text.startsWith('"')) return text
    if (text.length > TABLE_CELL_LIMIT * 2 + 2 || !/^"(?:[^"]|"")*"$/u.test(text)) throw new Error('Invalid quoted cell')
    return text.slice(1, -1).replaceAll('""', '"')
  })
}

export function previewTablePaste(text: string, fields: TableField[], available: number, header?: boolean) {
  const result = {
    header: header ?? false, columns: [] as TableField[], total: 0, errors: [] as number[],
    rows: [] as TableCells[], issue: undefined as 'header' | 'capacity' | undefined,
  }
  if (!text) return result
  if (text.length > APP_STORAGE_QUOTA) return { ...result, issue: 'capacity' as const }
  const lines = records(text.replace(/^\uFEFF/u, '').replace(/\r\n?/gu, '\n').replace(/\n$/u, ''))
  let first: string[]
  try { first = cells(lines[0]) } catch { return { ...result, errors: [1] } }
  const labels = new Map(fields.map(field => [field.label.toLowerCase(), field]))
  const named = first.map(label => labels.get(label.toLowerCase()))
  result.header = header ?? named.some(Boolean)
  result.total = lines.length - Number(result.header)
  if (result.total > available) return { ...result, issue: 'capacity' as const }
  if (result.header) {
    if (named.some(field => !field) || new Set(named).size !== named.length) return { ...result, issue: 'header' as const }
    result.columns = named as TableField[]
  } else result.columns = fields.slice(0, first.length)
  for (let index = Number(result.header); index < lines.length; index++) {
    try {
      const values = cells(lines[index])
      if (values.length !== result.columns.length) throw new Error('Mismatched column count')
      const input: TableCells = {}
      result.columns.forEach(({ id, type }, i) => {
        const value = values[i]
        if (!value) return
        if (type !== 'check') input[id] = value
        else if (/^(?:true|yes|1|是)$/iu.test(value)) input[id] = true
        else if (/^(?:false|no|0|否)$/iu.test(value)) input[id] = false
        else throw new Error('Invalid check value')
      })
      result.rows.push(tableCells(fields, input))
    } catch { result.errors.push(index + 1) }
  }
  // Never expose a partially valid set as ready for insertion.
  if (result.errors.length) result.rows = []
  return result
}
