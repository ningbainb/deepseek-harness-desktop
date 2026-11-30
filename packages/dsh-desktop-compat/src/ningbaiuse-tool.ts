import type { Context } from '@deepseek-ai/cordis'
import type { UserMessage } from '@deepseek-ai/dsh-llm/types'
import { defineTool, type ToolDefinition, type ToolExecution, type ToolExecutionToken } from '@deepseek-ai/dsh-tools'
import { detachObservationText, hasNativeNotice, MAX_OBSERVATION_ROWS, NO_SELECTION, projectObservation, projectPlannedObservation, type ObservationOptions, type TargetView } from './ningbaiuse-observation.ts'
import { isTargetRequest } from './ningbaiuse-intent.ts'
import { planGoal, type GoalPlan } from './ningbaiuse-sequence.ts'
import { targetEvidence } from './ningbaiuse-targets.ts'
import { verifiedWindowText } from './ningbaiuse-window.ts'
import { nativeStatusChecks } from './ningbaiuse-verification.ts'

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

function nativeRequest(message: UserMessage): string | undefined {
  const blocks = message.content
  if (message.source.kind !== 'user' || blocks.length !== 1 || blocks[0]?.type !== 'text') return
  const goal = blocks[0].text.trim()
  return goal && !/ningbaiuse|手动(?:搜索|查找|筛选)|manual (?:search|filter)/i.test(goal) ? goal : undefined
}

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

function nativeCallHint(tool: ToolDefinition, options: ObservationOptions, matchUserGoal: boolean) {
  const args = suggestedArgs(tool, options)
  if (matchUserGoal) delete args.query
  const required = Array.isArray(tool.parameters.required)
    ? tool.parameters.required.filter((key): key is string => typeof key === 'string' && !(key in args))
    : []
  const target = tool.name.endsWith('__get_window_state')
    ? ' Use the current window target.' + (matchUserGoal ? '' : ' For later single-label searches, call this tool directly.') : ''
  const missing = required.length ? ' Supply ' + required.join(', ') + '.' : ''
  return 'Next call ' + tool.name + ' with ' + JSON.stringify(args) + '.' + missing + target
}

/** Prepare one rendering of a native observation. Permission, capture and actions stay with its owning tool. */
export function installNingbaiuse(ctx: Context): void {
  const requests = new WeakMap<NonNullable<ToolExecution['agent']>, Request>()
  const goals = new WeakMap<object, string>()
  const plans = new WeakMap<object, GoalPlan>()
  const inFlight = new WeakMap<object, ToolExecutionToken>()
  const automaticOnly = new WeakSet<object>()
  const reading = new WeakMap<NonNullable<ToolExecution['agent']>, { token: ToolExecutionToken; goal: string }>()
  const targets = targetEvidence()
  const status = nativeStatusChecks()
  function guardMode(exec: ToolExecution) {
    if (!exec.agent) return
    const session = exec.agent.session
    const plan = plans.get(session)
    if (!plan) return
    return inFlight.has(session) ? 'blocked' : plan.kind
  }
  // The SDK resolves tool schemas after claim, before it commits the eventual admitted user message.
  // This early signal controls only the optional helper advertisement; matching needs durable admission below.
  ctx.on('agent/inbox/claimed', ({ agent, message }) => {
    if (message.source.kind !== 'user') return
    const goal = nativeRequest(message)
    if (goal && planGoal(goal)?.kind !== 'planned') automaticOnly.add(agent.session)
    else automaticOnly.delete(agent.session)
  })
  ctx.on('session/event', (session, event) => {
    if (event.type === 'turn/start' || event.type === 'turn/end' || (event.type === 'user/message' && event.data.source.kind === 'user')) {
      goals.delete(session)
      plans.delete(session)
      inFlight.delete(session)
      automaticOnly.delete(session)
      targets.revoke(session)
      status.clear(session)
    }
    if (event.type !== 'user/message' || event.data.source.kind !== 'user') return
    const goal = nativeRequest(event.data)
    if (goal) {
      const plan = planGoal(goal)
      if (plan) plans.set(session, plan)
      if (plan?.kind !== 'planned') automaticOnly.add(session)
      if (plan?.kind === 'ordered') {
        plan.steps = plan.steps.map(detachObservationText)
        goals.set(session, plan.steps[0]!)
      } else if (plan?.kind === 'planned') {
        plan.goal = detachObservationText(plan.goal)
        goals.set(session, plan.goal)
      } else if (!plan && isTargetRequest(goal)) goals.set(session, detachObservationText(goal))
    }
  })
  ctx.tools.guard(exec => targets.check(exec, false, guardMode(exec)))
  ctx.on('tools/pre-execute', async (exec, next) => {
    const reason = targets.check(exec, false, guardMode(exec))
    return reason ? { kind: 'deny', reason } : next()
  }, { prepend: true })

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
      return nativeCallHint(selected, options, goals.has(agent.session)) + other
    },
  }), { when: ({ agent, signal }) => !signal.aborted && !automaticOnly.has(agent.session)
    && ctx.tools.definitions(agent).some(def => allSnapshots.has(def.name.toLowerCase())) })

  // Claim by invocation token at dispatch, after normal approval and guards. Parallel observations cannot share a query.
  ctx.on('tools/execute', async (exec, next) => {
    const agent = exec.agent
    status.start(exec)
    const request = agent && requests.get(agent)
    if (agent && request && request.name === exec.name && request.token === undefined) {
      if (request.expires <= Date.now() || exec.signal.aborted) requests.delete(agent)
      else request.token = exec.token
    }
    if (allSnapshots.has(exec.name.toLowerCase())) {
      const goal = agent && goals.get(agent.session)
      const prepared = request?.token === exec.token
      if (goal && agent) reading.set(agent, { goal, token: exec.token })
      targets.start(exec, !!goal || !!(prepared && request.options.query))
    } else {
      const reason = targets.check(exec, true, guardMode(exec))
      if (reason) return { isError: true, content: [{ type: 'text', text: reason }], error: { message: reason } }
      if (agent && agent.session && targets.consumed(exec)) {
        const session = agent.session
        const goal = goals.get(session)
        if (goal) {
          const plan = plans.get(session)
          if (!plan) status.arm(exec, goal)
          if (plan?.kind === 'ordered' && plan.index === plan.steps.length - 1 && plan.verification) {
            const then = /^(?:确认|验证|检查|确保)/u.test(plan.verification) ? '，然后' : ' then '
            status.arm(exec, goal + then + plan.verification)
          }
          // Single-action requests need no extra plan until an action actually starts.
          if (!plan) plans.set(session, { kind: 'ordered', steps: [goal], index: 0 })
          inFlight.set(session, exec.token)
          targets.revoke(session)
          goals.delete(session)
        }
      }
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
    const automatic = reading.get(agent)
    const goal = automatic?.token === exec.token && goals.get(agent.session) === automatic.goal ? automatic.goal : undefined
    if (automatic?.token === exec.token) reading.delete(agent)
    const windowState = exec.name === 'cua_driver_native__get_window_state' || exec.name === 'mcp__cua-driver-mcp__get_window_state'
    if (exec.signal.aborted || result.isError || decision.kind !== 'accept' || decision.content !== undefined
      || decision.value !== undefined || !result.content.every(block => block.type === 'text')) return decision
    // A model-selected subtree can hide an equally named sibling. Use the
    // full native view to validate intent before granting one-action evidence.
    const scopeKey = windowState ? 'query' : exec.name === 'mcp__playwright-mcp__browser_snapshot' ? 'target' : undefined
    if (goal && scopeKey && exec.arguments && typeof exec.arguments === 'object' && Reflect.get(exec.arguments, scopeKey)) {
      targets.finish(exec, { state: 'none', refs: [], selectors: [] })
      automaticOnly.delete(agent.session)
      if (result.content.some(block => hasNativeNotice(block.text))) return decision
      return { ...decision, content: [{ type: 'text', text: NO_SELECTION + '. Read the current page or window without a target or query.' }] }
    }
    if (!options && !goal && result.content.length === 1) {
      const checked = status.read(exec, result.content[0]!.text, result.value)
      if (checked !== undefined) {
        targets.finish(exec, { state: 'none', refs: [], selectors: [] })
        return { ...decision, content: [{ type: 'text', text: checked }] }
      }
    }
    if (!options && !goal && allSnapshots.has(exec.name.toLowerCase()) && result.content.some(block => block.text.length > 1200)) {
      automaticOnly.delete(agent.session)
    }
    if (!options && !goal && !windowState) {
      if (allSnapshots.has(exec.name.toLowerCase())) targets.finish(exec)
      return decision
    }
    let changed = false
    let selection: TargetView | undefined, source: string | undefined
    const content = result.content.map(block => {
      const native = windowState ? verifiedWindowText(block.text, result.value) : block.text
      if (native === undefined) return block
      const capture = result.content.length === 1 && (goal || options?.query)
        ? (view: TargetView) => { selection = view; source = native } : undefined
      const planned = plans.get(agent.session)?.kind === 'planned'
      const text = planned && goal
        ? capture ? projectPlannedObservation(native, options, capture, goal) : native
        : options || goal ? projectObservation(native, options, capture, goal) : native
      if (text === block.text) return block
      changed = true
      return { ...block, text }
    })
    if (allSnapshots.has(exec.name.toLowerCase())) {
      if (goal && selection?.state !== 'ready') automaticOnly.delete(agent.session)
      targets.finish(exec, selection ?? (goal || options?.query ? { state: 'none', refs: [], selectors: [] } : undefined), source, result.value)
    }
    return changed ? { ...decision, content } : decision
  }, { prepend: true })
  ctx.on('tools/result', (exec, result) => {
    status.finish(exec, result.isError === true)
    const agent = exec.agent
    const session = agent?.session
    if (session && inFlight.get(session) === exec.token) {
      inFlight.delete(session)
      targets.revoke(session)
      const plan = plans.get(session)
      if (plan?.kind === 'ordered') {
        if (result.isError === false && !exec.signal.aborted) plan.index++
        const next = plan.steps[plan.index]
        if (next) goals.set(session, next)
        else plans.set(session, { kind: 'blocked' })
      } else if (plan?.kind === 'planned') goals.set(session, plan.goal)
    }
    const request = agent && requests.get(agent)
    // Pre-dispatch refusals and policy short circuits can skip either waterfall above.
    if (agent && request?.name === exec.name && (request.token === exec.token || (!request.token && result.isError))) requests.delete(agent)
    if (agent && result.isError && allSnapshots.has(exec.name.toLowerCase())) {
      targets.start(exec, false)
      if (agent.session) automaticOnly.delete(agent.session)
    }
  })
}
