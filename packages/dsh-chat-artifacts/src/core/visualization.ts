import { asObject } from './mcp-apps.ts'

export const VISUALIZATION_RUNTIME = {
  echarts: '/api/dsh-artifacts/echarts-runtime',
  excalidraw: '/api/dsh-artifacts/excalidraw-runtime',
} as const
export type VisualizationKind = keyof typeof VISUALIZATION_RUNTIME
type ChartType = 'line' | 'bar' | 'pie' | 'scatter'
type ChartDatum = number | null | [number, number]

export interface ChartSpec {
  title: string
  type: ChartType
  labels: string[]
  xLabel?: string
  yLabel?: string
  series: Array<{ name: string; values: ChartDatum[] }>
}

export interface DiagramSpec {
  title: string
  nodes: Array<{
    id: string; label: string; shape: 'rectangle' | 'ellipse' | 'diamond'
    x: number; y: number; width: number; height: number; color?: string
  }>
  edges: Array<{ from: string; to: string; label: string }>
}

const chartTypes = new Set<ChartType>(['line', 'bar', 'pie', 'scatter'])
const absoluteLimit = 1_000_000_000_000
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= absoluteLimit
const text = (value: unknown, limit = 180) =>
  typeof value === 'string' && value.length <= limit && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value) ? value : undefined

function object(input: string): ReturnType<typeof asObject> {
  if (!input || input.length > 128 * 1024) return undefined
  try { return asObject(JSON.parse(input)) } catch { return undefined }
}

export function readChartSpec(input: string): ChartSpec | undefined {
  const raw = object(input)
  const type = raw?.type as ChartType
  const title = raw?.title === undefined ? '' : text(raw.title)
  if (!raw || !chartTypes.has(type) || title === undefined || !Array.isArray(raw.series) || raw.series.length < 1 || raw.series.length > 8) return
  const labels: string[] = []
  if (type !== 'scatter') {
    if (!Array.isArray(raw.labels) || raw.labels.length < 1 || raw.labels.length > 200) return
    for (const label of raw.labels) {
      const value = text(label, 120)
      if (value === undefined) return
      labels.push(value)
    }
  }
  if (type === 'pie' && raw.series.length !== 1) return
  const series: ChartSpec['series'] = []
  for (const item of raw.series) {
    const data = asObject(item)
    const name = text(data?.name, 80)
    if (!name || !Array.isArray(data?.values) || data.values.length > 200 || data.values.length < 1
      || type !== 'scatter' && data.values.length !== labels.length) return
    const values: ChartDatum[] = []
    for (const value of data.values) {
      if (type === 'scatter') {
        if (!Array.isArray(value) || value.length !== 2 || !finite(value[0]) || !finite(value[1])) return
        values.push([value[0], value[1]])
      } else {
        if (value !== null && (!finite(value) || type === 'pie' && value < 0)) return
        values.push(value)
      }
    }
    if (series.some(entry => entry.name === name)) return
    series.push({ name, values })
  }
  return { title, type, labels, xLabel: text(raw.xLabel, 80), yLabel: text(raw.yLabel, 80), series }
}

function dimension(value: unknown, fallback: number, min: number, max: number): number | undefined {
  if (value === undefined) return fallback
  return finite(value) && value >= min && value <= max ? value : undefined
}

export function readDiagramSpec(input: string): DiagramSpec | undefined {
  const raw = object(input)
  const title = raw?.title === undefined ? '' : text(raw.title)
  if (!raw || title === undefined || !Array.isArray(raw.nodes) || raw.nodes.length < 1 || raw.nodes.length > 64) return
  const nodes: DiagramSpec['nodes'] = []
  const ids = new Set<string>()
  for (const item of raw.nodes) {
    const node = asObject(item)
    const id = node?.id
    const label = text(node?.label, 110)
    const shape = node?.shape ?? 'rectangle'
    const x = dimension(node?.x, (nodes.length % 4) * 235, -16000, 16000)
    const y = dimension(node?.y, Math.floor(nodes.length / 4) * 150, -16000, 16000)
    const width = dimension(node?.width, 160, 70, 540)
    const height = dimension(node?.height, 76, 35, 330)
    if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,48}$/u.test(id) || ids.has(id) || !label
      || (shape !== 'rectangle' && shape !== 'ellipse' && shape !== 'diamond')
      || x === undefined || y === undefined || width === undefined || height === undefined) return
    const color = typeof node?.color === 'string' && /^#[a-f0-9]{6}$/iu.test(node.color) ? node.color : undefined
    ids.add(id)
    nodes.push({ id, label, shape, x, y, width, height, color })
  }
  const edges: DiagramSpec['edges'] = []
  if (raw.edges !== undefined) {
    if (!Array.isArray(raw.edges) || raw.edges.length > 128) return
    for (const item of raw.edges) {
      const edge = asObject(item)
      const label = edge?.label === undefined ? '' : text(edge.label, 70)
      if (typeof edge?.from !== 'string' || typeof edge.to !== 'string' || edge.from === edge.to
        || !ids.has(edge.from) || !ids.has(edge.to) || label === undefined) return
      edges.push({ from: edge.from, to: edge.to, label })
    }
  }
  return { title, nodes, edges }
}
