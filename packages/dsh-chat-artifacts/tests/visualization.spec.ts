import { readFile } from 'node:fs/promises'
import { describe, expect, it } from 'vitest'
import { readChartSpec, readDiagramSpec } from '../src/core/visualization.ts'

describe('conversation visualization data', () => {
  it('ships the offline diagram renderer without the upstream Firebase configuration', async () => {
    const renderer = await readFile(new URL('../lib/excalidraw-renderer.js', import.meta.url), 'utf8')
    expect(/VITE_APP_FIREBASE_CONFIG|\bAIza[A-Za-z0-9_-]{35}\b/u.test(renderer)).toBe(false)
  })

  it('projects bounded numeric chart data and discards renderer options', () => {
    const chart = readChartSpec(JSON.stringify({
      type: 'bar',
      labels: ['一月', '二月'],
      series: [{ name: '金额', values: [24, null], label: { formatter: 'untrusted' } }],
      tooltip: { renderMode: 'html', formatter: '<img src="https://example.invalid">' },
    }))
    expect(chart).toMatchObject({ type: 'bar', labels: ['一月', '二月'], series: [{ name: '金额', values: [24, null] }] })
    expect(chart?.series[0]).not.toHaveProperty('label')
    expect(chart).not.toHaveProperty('tooltip')
    expect(readChartSpec('{"type":"scatter","series":[{"name":"xy","values":[[2,3]]}]}')?.series[0].values).toEqual([[2, 3]])
    expect(readChartSpec('{"type":"line","labels":["A","B"],"series":[{"name":"broken","values":[1]}]}')).toBeUndefined()
    expect(readChartSpec('{"type":"pie","labels":["A"],"series":[{"name":"broken","values":[-1]}]}')).toBeUndefined()
  })

  it('rejects unresolved diagram links and excludes raw SVG and remote picture properties', () => {
    const nodes = [
      { id: 'one', label: '入口', url: 'https://example.invalid/render', svg: '<script>throw 0</script>' },
      { id: 'two', label: '处理', shape: 'diamond', color: 'url(https://example.invalid/background)' },
    ]
    const valid = readDiagramSpec(JSON.stringify({ nodes, edges: [{ from: 'one', to: 'two', label: '数据' }] }))
    expect(valid?.nodes[0]).toMatchObject({ shape: 'rectangle', x: 0, y: 0 })
    expect(valid?.nodes[0]).not.toHaveProperty('url')
    expect(valid?.nodes[0]).not.toHaveProperty('svg')
    expect(valid?.nodes[1].color).toBeUndefined()
    expect(readDiagramSpec(JSON.stringify({ nodes, edges: [{ from: 'one', to: 'missing' }] }))).toBeUndefined()
    expect(readDiagramSpec(JSON.stringify({ nodes: [...nodes, nodes[0]] }))).toBeUndefined()
  })
})
