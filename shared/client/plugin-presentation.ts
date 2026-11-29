/** Availability is supplied by the local container after its permission checks. */
export type PluginCoverage = 'full' | 'partial'
export type PluginPresentation = 'native' | 'schema' | 'island' | 'web' | 'unavailable'
export interface PluginSurfaces {
  native?: PluginCoverage
  schema?: boolean
  island?: boolean
  web?: boolean
}
export function selectPluginPresentation(available: PluginSurfaces): {
  primary: PluginPresentation
  secondary?: Exclude<PluginPresentation, 'native'>
} {
  if (available.native === 'full') return { primary: 'native' }
  const next = available.schema ? 'schema' : available.island ? 'island' : available.web ? 'web' : 'unavailable'
  return available.native === 'partial' ? { primary: 'native', secondary: next } : { primary: next }
}
