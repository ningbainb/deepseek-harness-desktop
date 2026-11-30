import type { Context } from '@deepseek-ai/cordis'
import { defineTool, type ToolDefinition, type ToolExecution, type ToolExecutionToken } from '@deepseek-ai/dsh-tools'
import { MAX_OBSERVATION_ROWS, projectObservation, type ObservationOptions } from './ningbaiuse-observation.ts'
import { addWindowSnapshotId } from './ningbaiuse-window.ts'

const snapshots = {
  browser: ['mcp__playwright-mcp__browser_snapshot', 'mcp__chrome-devtools-mcp__take_snapshot',
    'dsh_browser_snapshot', 'dsh_browser_a11y'],
  computer: ['cua_driver_native__get_window_state', 'mcp__cua-driver-mcp__get_window_state',
    'mcp__windows__snapshot', 'cua_driver_native__list_windows', 'mcp__cua-driver-mcp__list_windows',
    'cua_driver_native__list_apps', 'mcp__cua-driver-mcp__list_apps'],
} as const
const allSnapshots = new Set<string>([...snapshots.browser, ...snapshots.computer])
const lifetimeMs = 5 * 60_000

type Request = { options: ObservationOptions; name: string; expires: number; token?: ToolExecutionToken }

function suggestedArgs(tool: ToolDefinition, options: ObservationOptions) {
  const properties = tool.parameters.properties
  const result: Record<string, string | number | boolean> = {}
  if (!properties || typeof properties !== 'object') return result
  if ('include_screenshot' in properties) result.include_screenshot = false
  if ('use_vision' in properties) result.use_vision = false
  // Native substring matching cannot implement a multi-word query across a window and its child.
  if ('query' in properties && options.query && !/\s/u.test(options.query)) result.query = options.query
  // Allow a later page to reach beyond the first viewport of the source tree.
  if ('max_elements' in properties && !options.offset && (!options.query || result.query)) {
    result.max_elements = Math.max(20, options.limit ?? 32)
  }
  return result
}

function nativeCallHint(tool: ToolDefinition, options: ObservationOptions) {
  const args = suggestedArgs(tool, options)
  const required = Array.isArray(tool.parameters.required)
    ? tool.parameters.required.filter((key): key is string => typeof key === 'string' && !(key in args))
    : []
  const target = tool.name.endsWith('__get_window_state')
    ? ' Use the current window target. For later single-label searches, call this tool directly.' : ''
  const missing = required.length ? ' Supply ' + required.join(', ') + '.' : ''
  return 'Next call ' + tool.name + ' with ' + JSON.stringify(args) + '.' + missing + target
}

/** Prepare one rendering of a native observation. Permission, capture and actions stay with its owning tool. */
export function installNingbaiuse(ctx: Context): void {
  const requests = new WeakMap<NonNullable<ToolExecution['agent']>, Request>()

  ctx.tools.register(defineTool({
    name: 'ningbaiuse',
    description: 'Filter a large browser or desktop snapshot, then call the named native tool. For small pages use the native snapshot directly. For CUA use get_window_state with query and include_screenshot=false directly. Refresh after actions or window changes and use the new refs.',
    parameters: {
      surface: { type: 'string', enum: ['browser', 'computer'], required: true },
      query: { type: 'string', description: 'Optional control name or role.' },
      offset: { type: 'integer', description: 'Matching rows to skip (default 0).' },
      limit: { type: 'integer', description: 'Maximum matching rows to show.' },
      tool: { type: 'string', description: 'Optional exact native observation tool to use.' },
    },
    output: { schema: { type: 'string' }, render: (_args, text) => [{ type: 'text', text }] },
    async execute({ surface, query, offset, limit, tool }, exec) {
      const agent = exec.agent
      if (!agent) throw new Error('Open an Agent session to use ningbaiuse.')
      exec.signal.throwIfAborted()
      requests.delete(agent)
      if (query !== undefined && query.length > 240) throw new Error('query exceeds 240 characters.')
      if (offset !== undefined && (!Number.isSafeInteger(offset) || offset < 0)) throw new Error('offset must be a non-negative integer.')
      if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_OBSERVATION_ROWS)) {
        throw new Error(`limit must be between 1 and ${MAX_OBSERVATION_ROWS}.`)
      }
      const visible = ctx.tools.definitions(agent, exec.toolSet)
      const names: readonly string[] = snapshots[surface]
      const candidates = names.flatMap(name => visible.filter(def => def.name.toLowerCase() === name))
      const selected = tool === undefined ? candidates[0] : candidates.find(candidate => candidate.name === tool)
      if (!selected) throw new Error('No matching native observation tool is available in this session.'
        + (candidates.length ? ' Available: ' + candidates.map(candidate => candidate.name).join(', ') : ''))
      const options = { query: query?.trim(), offset, limit }
      requests.set(agent, { options, name: selected.name, expires: Date.now() + lifetimeMs })
      const alternatives = candidates.filter(candidate => candidate !== selected)
      const other = alternatives.length ? ' Other available observations: ' + alternatives.map(candidate => candidate.name).join(', ') + '.' : ''
      return nativeCallHint(selected, options) + other
    },
  }), { when: ({ agent, signal }) => !signal.aborted && ctx.tools.definitions(agent).some(def => allSnapshots.has(def.name.toLowerCase())) })

  // Claim by invocation token at dispatch, after normal approval and guards. Parallel observations cannot share a query.
  ctx.on('tools/execute', async (exec, next) => {
    const agent = exec.agent
    const request = agent && requests.get(agent)
    if (agent && request && request.name === exec.name && request.token === undefined) {
      if (request.expires <= Date.now() || exec.signal.aborted) requests.delete(agent)
      else request.token = exec.token
    }
    return next()
  })
  ctx.on('tools/post-execute', async (exec, result, next) => {
    const decision = await next()
    const agent = exec.agent
    if (!agent) return decision
    const request = requests.get(agent)
    const prepared = request?.name === exec.name && request.token === exec.token
    if (prepared) requests.delete(agent)
    const options = prepared && request.expires > Date.now() ? request.options : undefined
    const windowState = exec.name === 'cua_driver_native__get_window_state' || exec.name === 'mcp__cua-driver-mcp__get_window_state'
    if ((!windowState && !options) || exec.signal.aborted || result.isError || decision.kind !== 'accept' || decision.content !== undefined
      || decision.value !== undefined || !result.content.every(block => block.type === 'text')) return decision
    let changed = false
    const content = result.content.map(block => {
      const native = windowState ? addWindowSnapshotId(block.text, result.value) : block.text
      const text = options ? projectObservation(native, options) : native
      if (text === block.text) return block
      changed = true
      return { ...block, text }
    })
    return changed ? { ...decision, content } : decision
  }, { prepend: true })
  ctx.on('tools/result', (exec, result) => {
    const agent = exec.agent
    const request = agent && requests.get(agent)
    // Pre-dispatch refusals and policy short circuits can skip either waterfall above.
    if (agent && request?.name === exec.name && (request.token === exec.token || (!request.token && result.isError))) requests.delete(agent)
  })
}
