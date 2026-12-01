export interface VisualizationFrameConfig {
  source: string
  token: string
  title: string
  fit: string
  zoomIn: string
  zoomOut: string
  dark: boolean
}

export function visualizationFrameConfig(): VisualizationFrameConfig | undefined {
  const data = document.querySelector('#dsh-visualization-data')?.textContent
  if (!data) return undefined
  try {
    return JSON.parse(data) as VisualizationFrameConfig
  } catch { return undefined }
}

export function reportVisualization(token: string, ready: boolean): void {
  window.parent.postMessage({ token, ready }, '*')
}
