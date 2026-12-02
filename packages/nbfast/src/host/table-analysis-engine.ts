import { Buffer, isUtf8 } from 'node:buffer'
import { createRequire } from 'node:module'
import { delimitedRows } from './delimited-rows.ts'
import {
  MAX_TABLE_BYTES, MAX_TABLE_COLUMNS, MAX_TABLE_ROWS, TableInputError,
  type MetricSummary, type TableAnalysisOptions, type TableAnalysisSuccess, type TableFormat,
} from './table-analysis-types.ts'

const MAX_TABLE_GROUPS = 5000
const MAX_PREVIEW_COLUMNS = 16
const MAX_HEADER_LENGTH = 128
const MAX_CELL_PREVIEW = 120
const MAX_GROUP_KEY_LENGTH = 256
const numeric = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/iu

type CellRow = readonly (string | undefined)[]
type AnalysisRow = Record<string, unknown>
interface DuckDBConnection {
  query(sql: string): { toArray(): AnalysisRow[] }
  insertArrowFromIPCStream(bytes: Uint8Array, options: { name: string; create: boolean }): void
  close(): void
}
interface DuckDBBindings {
  instantiate(): Promise<unknown>
  open(options: { path: string; maximumThreads: number; allowUnsignedExtensions: boolean }): void
  connect(): DuckDBConnection
}

async function openDuckDB(): Promise<DuckDBConnection> {
  // Resolve the blocking Node target and the local WASM from the same npm package.
  const require = createRequire(import.meta.url)
  const duckdb = require('@duckdb/duckdb-wasm/blocking') as {
    createDuckDB: (bundles: { mvp: { mainModule: string; mainWorker: string } }, logger: object, runtime: object) => Promise<DuckDBBindings>
    VoidLogger: new () => object
    NODE_RUNTIME: object
  }
  const db = await duckdb.createDuckDB({
    mvp: {
      mainModule: require.resolve('@duckdb/duckdb-wasm/dist/duckdb-mvp.wasm'),
      mainWorker: require.resolve('@duckdb/duckdb-wasm/dist/duckdb-node-mvp.worker.cjs'),
    },
  }, new duckdb.VoidLogger(), duckdb.NODE_RUNTIME)
  await db.instantiate()
  db.open({ path: ':memory:', maximumThreads: 1, allowUnsignedExtensions: false })
  const conn = db.connect()
  try {
    conn.query('SET autoinstall_known_extensions = false')
    conn.query('SET autoload_known_extensions = false')
    conn.query("SET memory_limit = '96 MiB'")
    conn.query("SET temp_directory = ''")
    conn.query('SET threads = 1')
    conn.query('SET enable_external_access = false')
    return conn
  } catch (error) {
    conn.close()
    throw error
  }
}

function readDelimited(bytes: Uint8Array, format: 'csv' | 'tsv', builder: TableBuilder): void {
  let buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (!isUtf8(buf) || buf.includes(0)) throw new TableInputError('invalid-table-encoding')
  if (buf.length >= 3 && buf.readUIntBE(0, 3) === 0xefbbbf) buf = buf.subarray(3)

  const rows = delimitedRows(buf.toString('latin1'), format === 'tsv' ? '\t' : ',',
    row => row === 0 ? undefined : row <= builder.headLimit ? builder.previewColumns : builder.metricColumns,
    (start, end) => buf.toString('utf8', start, end), { maxColumns: MAX_TABLE_COLUMNS, requireClosedQuotes: true })
  builder.setHeaders(rows.next().value ?? [])
  for (const row of rows) builder.addRow(row)
}

class TableBuilder {
  readonly headLimit: number
  readonly previewColumns = new Set<number>()
  readonly metricColumns = new Set<number>()
  readonly names: string[]
  readonly groupBy?: string
  readonly groupLimit: number
  readonly head: string[][] = []
  readonly groups = new Set<string>()
  readonly keys: string[] = []
  readonly values: Array<Array<number | null>>
  readonly present: boolean[][]
  headers: string[] = []
  columnCount = 0
  totalRows = 0
  previewTruncated = false
  private groupIndex?: number
  private metricIndices: number[] = []
  private remainingCellBytes = MAX_TABLE_BYTES

  constructor(params: TableAnalysisOptions) {
    this.headLimit = params.head ?? 3
    this.groupLimit = params.groupLimit ?? 20
    this.groupBy = params.groupBy
    this.names = [...new Set(params.columns ?? [])]
    this.values = this.names.map(() => [])
    this.present = this.names.map(() => [])
  }

  setHeaders(headers: CellRow): void {
    if (headers.length > MAX_TABLE_COLUMNS) throw new TableInputError('table-column-limit')
    const names = Array.from(headers, header => header ?? '')
    if (names.some(header => header.length > MAX_HEADER_LENGTH)) throw new TableInputError('table-header-limit')
    const resolve = (name: string): number => {
      const index = names.indexOf(name)
      if (index < 0) throw new TableInputError('unknown-table-column', name)
      if (index !== names.lastIndexOf(name)) throw new TableInputError('ambiguous-table-column', name)
      this.metricColumns.add(index)
      return index
    }
    this.metricIndices = this.names.map(resolve)
    if (this.groupBy !== undefined) this.groupIndex = resolve(this.groupBy)
    this.headers = names.slice(0, MAX_PREVIEW_COLUMNS)
    this.columnCount = names.length
    this.previewTruncated = names.length > this.headers.length
    this.headers.forEach((_name, index) => this.previewColumns.add(index))
    for (const index of this.metricColumns) this.previewColumns.add(index)
  }

  addRow(cells: CellRow): void {
    if (++this.totalRows > MAX_TABLE_ROWS) throw new TableInputError('table-row-limit')
    for (const index of this.metricColumns) this.remainingCellBytes -= Buffer.byteLength(cells[index] ?? '')
    if (this.remainingCellBytes < 0) throw new TableInputError('table-cell-budget')
    if (this.head.length < this.headLimit) {
      this.head.push(this.headers.map((_name, index) => {
        const text = cells[index] ?? ''
        if (text.length <= MAX_CELL_PREVIEW) return text
        this.previewTruncated = true
        return text.slice(0, MAX_CELL_PREVIEW - 1).replace(/[\uD800-\uDBFF]$/u, '') + '…'
      }))
    }
    if (this.groupIndex !== undefined) {
      const key = cells[this.groupIndex] ?? ''
      if (key.length > MAX_GROUP_KEY_LENGTH) throw new TableInputError('table-group-key-limit', this.groupBy)
      this.groups.add(key)
      if (this.groups.size > MAX_TABLE_GROUPS) throw new TableInputError('table-group-cardinality-limit')
      this.keys.push(key)
    }
    for (const [metric, index] of this.metricIndices.entries()) {
      const text = (cells[index] ?? '').trim()
      const number = numeric.test(text) ? Number(text) : NaN
      this.present[metric].push(text !== '')
      this.values[metric].push(Number.isFinite(number) ? number : null)
    }
  }

  async aggregate(): Promise<TableAnalysisSuccess> {
    const arrow = await import('apache-arrow')
    const conn = await openDuckDB()
    try {
      const fields: Record<string, import('apache-arrow').Vector> = {}
      this.names.forEach((_name, index) => {
        fields[`p${index}`] = arrow.vectorFromArray(this.present[index], new arrow.Bool())
        fields[`v${index}`] = arrow.vectorFromArray(this.values[index], new arrow.Float64())
      })
      if (this.groupBy !== undefined) fields.group_key = arrow.vectorFromArray(this.keys, new arrow.Utf8())
      if (!Object.keys(fields).length) fields.marker = arrow.makeVector(new Uint8Array(this.totalRows))
      const batch = new arrow.Table(fields)
      // Empty Arrow tables have no record batch to supply a schema to DuckDB's insert API.
      if (this.totalRows > 0) {
        conn.insertArrowFromIPCStream(arrow.tableToIPC(batch, 'stream'), { name: 'input_rows', create: true })
      }
      else conn.query(`CREATE TABLE input_rows (${Object.keys(fields).map(name =>
        `${name} ${name === 'group_key' ? 'VARCHAR' : name.startsWith('v') ? 'DOUBLE' : 'BOOLEAN'}`).join(', ')})`)

      // Only generated positional field names enter SQL. Headers and all values are data.
      const aggregates = ['count(*) AS row_count', ...this.names.flatMap((_name, index) => [
        `count(*) FILTER (WHERE p${index}) AS present${index}`,
        `count(v${index}) AS numeric${index}`,
        `fsum(v${index}) AS sum${index}`,
        `min(v${index}) AS min${index}`,
        `max(v${index}) AS max${index}`,
      ])].join(', ')
      const [total] = conn.query(`SELECT ${aggregates} FROM input_rows`).toArray()
      const result: TableAnalysisSuccess = {
        ok: true, sourceIsUntrusted: true, totalRows: Number(total.row_count),
        columnCount: this.columnCount, headers: this.headers, head: this.head,
        previewTruncated: this.previewTruncated, columns: this.metricReport(total),
      }
      if (this.groupBy !== undefined) {
        const groups = conn.query(`SELECT group_key, ${aggregates} FROM input_rows GROUP BY group_key`).toArray()
          .map(row => ({ value: String(row.group_key), rows: Number(row.row_count), row }))
          .sort((a, b) => b.rows - a.rows || (a.value < b.value ? -1 : a.value > b.value ? 1 : 0))
        result.groupBy = this.groupBy
        result.groupCount = groups.length
        result.groups = groups.slice(0, this.groupLimit).map(({ value, rows, row }) => ({
          value, rows, columns: this.metricReport(row),
        }))
      }
      return result
    } finally {
      conn.close()
    }
  }

  private metricReport(row: AnalysisRow): MetricSummary[] {
    return this.names.map((name, index) => {
      const count = Number(row[`present${index}`])
      const numericCount = Number(row[`numeric${index}`])
      const sumValue = row[`sum${index}`]
      const sum = typeof sumValue === 'number' && Number.isFinite(sumValue) ? sumValue : null
      return {
        name, count, numericCount, blankCount: Number(row.row_count) - count, invalidCount: count - numericCount,
        sum, min: row[`min${index}`] as number | null, max: row[`max${index}`] as number | null,
        avg: sum === null ? null : sum / numericCount,
      }
    })
  }
}

export async function summarizeTable(bytes: Uint8Array, format: TableFormat, params: TableAnalysisOptions): Promise<TableAnalysisSuccess> {
  const builder = new TableBuilder(params)
  switch (format) {
    case 'xlsx': {
      const { readExcelRows } = await import('./table-analysis-excel.ts')
      await readExcelRows(bytes, builder)
      break
    }
    case 'parquet': {
      const { readParquetRows } = await import('./table-analysis-parquet.ts')
      await readParquetRows(bytes, builder)
      break
    }
    default:
      readDelimited(bytes, format, builder)
  }
  return builder.aggregate()
}
