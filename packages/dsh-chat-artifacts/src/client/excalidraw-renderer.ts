import { convertToExcalidrawElements, exportToSvg } from '@excalidraw/excalidraw'
import { readDiagramSpec, type DiagramSpec } from '../core/visualization.ts'
import { reportVisualization, visualizationFrameConfig, type VisualizationFrameConfig } from './visualization-frame.ts'

type Node = DiagramSpec['nodes'][number]
type Point = [number, number]
type Skeleton = NonNullable<Parameters<typeof convertToExcalidrawElements>[0]>[number]

function perimeter(node: Node, toward: Node): Point {
  const x = node.x + node.width / 2
  const y = node.y + node.height / 2
  const dx = toward.x + toward.width / 2 - x
  const dy = toward.y + toward.height / 2 - y
  const nx = Math.abs(dx * 2 / node.width)
  const ny = Math.abs(dy * 2 / node.height)
  const scale = node.shape === 'ellipse' ? Math.hypot(nx, ny)
    : node.shape === 'diamond' ? nx + ny : Math.max(nx, ny)
  return scale ? [x + dx / scale, y + dy / scale] : [x, y]
}

function drawElements(spec: DiagramSpec, dark: boolean) {
  const strokeColor = dark ? '#e8ecf2' : '#283345'
  const lookup = new Map(spec.nodes.map(node => [node.id, node]))
  const elements: Skeleton[] = spec.edges.flatMap((edge): Skeleton[] => {
    const source = lookup.get(edge.from)!
    const target = lookup.get(edge.to)!
    const [x, y] = perimeter(source, target)
    const [endX, endY] = perimeter(target, source)
    const arrow: Skeleton = {
      type: 'arrow', x, y, points: [[0, 0], [endX - x, endY - y]], strokeColor, roughness: 0,
      endArrowhead: 'arrow',
    }
    return edge.label ? [arrow, {
      type: 'text', x: (x + endX) / 2, y: (y + endY) / 2 - 20,
      text: edge.label, fontSize: 14, fontFamily: 2, strokeColor,
    }] : [arrow]
  })
  for (const node of spec.nodes) {
    elements.push({
      type: node.shape, x: node.x, y: node.y, width: node.width, height: node.height,
      fillStyle: 'solid', backgroundColor: node.color ?? (dark ? '#29384d' : '#eaf1fc'),
      strokeColor, roughness: 1, label: { text: node.label, fontFamily: 2, fontSize: 17, strokeColor },
    })
  }
  return convertToExcalidrawElements(elements)
}

function makeViewport(container: HTMLElement, svg: SVGSVGElement, config: VisualizationFrameConfig): void {
  svg.setAttribute('role', 'img')
  svg.setAttribute('aria-label', config.title)
  svg.setAttribute('preserveAspectRatio', 'xMidYMid meet')
  const initial = svg.viewBox.baseVal
  const fitBox = { x: initial.x, y: initial.y, width: initial.width, height: initial.height }
  let box = { ...fitBox }
  const show = () => svg.setAttribute('viewBox', [box.x, box.y, box.width, box.height].join(' '))
  const fit = () => { box = { ...fitBox }; show() }
  const zoom = (scale: number) => {
    const width = Math.min(fitBox.width * 5, Math.max(fitBox.width / 7, box.width * scale))
    const height = width * fitBox.height / fitBox.width
    box = { x: box.x + (box.width - width) / 2, y: box.y + (box.height - height) / 2, width, height }
    show()
  }
  const toolbar = document.createElement('nav')
  toolbar.setAttribute('aria-label', config.title)
  for (const [text, label, action] of [
    ['+', config.zoomIn, () => zoom(0.8)],
    ['−', config.zoomOut, () => zoom(1.25)],
    [config.fit, config.fit, fit],
  ] as const) {
    const button = document.createElement('button')
    button.type = 'button'
    button.textContent = text
    button.setAttribute('aria-label', label)
    button.addEventListener('click', action)
    toolbar.append(button)
  }
  let drag: { id: number; x: number; y: number } | undefined
  svg.style.cursor = 'grab'
  svg.addEventListener('pointerdown', event => {
    if (event.button !== 0) return
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY }
    svg.setPointerCapture(event.pointerId)
    svg.style.cursor = 'grabbing'
  })
  svg.addEventListener('pointermove', event => {
    if (drag?.id !== event.pointerId) return
    const matrix = svg.getScreenCTM()
    if (!matrix?.a || !matrix.d) return
    box.x -= (event.clientX - drag.x) / matrix.a
    box.y -= (event.clientY - drag.y) / matrix.d
    drag.x = event.clientX
    drag.y = event.clientY
    show()
  })
  svg.addEventListener('lostpointercapture', () => { drag = undefined; svg.style.cursor = 'grab' })
  container.append(svg, toolbar)
}

async function render(config: VisualizationFrameConfig): Promise<void> {
  const spec = readDiagramSpec(config.source)
  const container = document.querySelector<HTMLElement>('#dsh-visualization')
  if (!spec || !container) throw new Error('Invalid diagram')
  const svg = await exportToSvg({
    elements: drawElements(spec, config.dark),
    appState: { exportBackground: false },
    files: {},
    exportPadding: 28,
    skipInliningFonts: true,
  })
  for (const text of svg.querySelectorAll('text')) text.setAttribute('font-family', 'system-ui,sans-serif')
  makeViewport(container, svg, { ...config, title: spec.title || config.title })
}

const config = visualizationFrameConfig()
if (config) {
  void render(config).then(() => reportVisualization(config.token, true), () => reportVisualization(config.token, false))
}
