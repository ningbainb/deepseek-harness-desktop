export const PLUGIN_IDS = ['prompt-pilot', 'dafeiyu-pet', 'builtin-browser'] as const
export type PluginId = typeof PLUGIN_IDS[number]
export const STATUS_PATH = '/api/desktop-release-plugins'

// These names are read from the reviewed vendor entries and official SDK declarations.
export const REQUIREMENTS: Record<PluginId, readonly string[]> = {
  'prompt-pilot': ['connection.fetch.register', 'agents.get', 'tools.register', 'llm.resolveModelInfo', 'llm.stream',
    'sessionProjections.register', 'sessionProjections.stateOf', 'sessionController.resolveAgent', 'modelController.catalog'],
  'dafeiyu-pet': ['webServer.register', 'webServer.tapIndex', 'credentials.resolve', 'credentials.set', 'connection.requestRejection'],
  'builtin-browser': ['browser.registerBrowserProvider', 'tools.register', 'systemPrompt.section'],
}
export interface PluginAssessment { id: PluginId; status: 'waiting' | 'contracts-present'; missing: string[] }

function methodAt(services: Record<string, unknown>, path: string): boolean {
  let value: unknown = services
  try {
    for (const key of path.split('.')) {
      if (value === null || (typeof value !== 'object' && typeof value !== 'function')) return false
      value = (value as Record<string, unknown>)[key]
    }
    return typeof value === 'function'
  } catch { return false }
}

/** Read capability shape only: never call a model, tool, credential or session method. */
export function assessPlugin(id: PluginId, services: Record<string, unknown>): PluginAssessment {
  const missing = REQUIREMENTS[id].filter(path => !methodAt(services, path)
    && !(path === 'modelController.catalog' && methodAt(services, 'sessionController.modelCatalog')))
  return { id, status: missing.length ? 'waiting' : 'contracts-present', missing }
}
