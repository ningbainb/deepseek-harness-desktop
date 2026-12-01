export const MINDMAP_MAX_SOURCE_LENGTH = 32 * 1024
export const MINDMAP_RUNTIME_PATH = '/api/dsh-artifacts/markmap-runtime'

export function validMindmapSource(source: string): boolean {
  return source.length <= MINDMAP_MAX_SOURCE_LENGTH && !!source.trim() && !source.includes('\u0000')
}

/** Read an escaped Markdown payload without accepting an arbitrary HTML artifact. */
export function extractMindmapMarkup(html: string): string | undefined {
  if (html.length > MINDMAP_MAX_SOURCE_LENGTH + 64) return undefined
  const match = /^\s*<pre class=(['"])markmap\1>([^<]*)<\/pre>\s*$/iu.exec(html)
  const source = match?.[2]
  return source !== undefined && validMindmapSource(source) ? source : undefined
}
