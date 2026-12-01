export const MAX_TABLE_ROWS = 100_000
export const MAX_TABLE_BYTES = 32 * 1024 * 1024
export const MAX_TABLE_METRICS = 12
export const MAX_TABLE_HEAD = 10
export const MAX_TABLE_RESULT_GROUPS = 50
export const MAX_TABLE_COLUMNS = 256

export type TableFormat = 'csv' | 'tsv' | 'parquet' | 'xlsx'

export interface TableAnalysisParams {
  path: string
  columns?: readonly string[]
  groupBy?: string
  head?: number
  groupLimit?: number
}

export type TableAnalysisOptions = Omit<TableAnalysisParams, 'path'>
export type TableAnalysisError = { ok: false; error: string; column?: string }

export interface MetricSummary {
  name: string
  count: number
  numericCount: number
  blankCount: number
  invalidCount: number
  sum: number | null
  min: number | null
  max: number | null
  avg: number | null
}

export interface TableAnalysisSuccess {
  ok: true
  sourceIsUntrusted: true
  totalRows: number
  columnCount: number
  headers: string[]
  head: string[][]
  previewTruncated: boolean
  columns: MetricSummary[]
  groupBy?: string
  groupCount?: number
  groups?: Array<{ value: string; rows: number; columns: MetricSummary[] }>
}

export class TableInputError extends Error {
  readonly column?: string

  constructor(message: string, column?: string) {
    super(message)
    this.column = column
  }
}
