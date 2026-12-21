import type { Context } from '@deepseek-ai/cordis'
import type { UserMessage } from '@deepseek-ai/dsh-llm/types'
import { defineTool, type ToolDefinition, type ToolExecution, type ToolExecutionToken } from '@deepseek-ai/dsh-tools'
import { detachObservationText, hasNativeNotice, MAX_OBSERVATION_ROWS, NO_SELECTION, projectObservation, projectPlannedObservation, type ObservationOptions, type TargetView } from './ningbaiuse-observation.ts'
import { isTargetRequest } from './ningbaiuse-intent.ts'
import { planGoal, type GoalPlan } from './ningbaiuse-sequence.ts'
import { targetEvidence } from './ningbaiuse-targets.ts'
import { verifiedWindowText } from './ningbaiuse-window.ts'
import { nativeStatusChecks, requestedStatus } from './ningbaiuse-verification.ts'
import { recordingGoal, semanticReplay } from './ningbaiuse-replay.ts'
import { playId } from './ningbaiuse-play-store.ts'
import { admittedTools, registerAgentTool, rootTools } from './ningbaiuse-registry.ts'

const snapshots = {
  browser: ['mcp__playwright-mcp__browser_snapshot', 'mcp__chrome-devtools-mcp__take_snapshot',
    'dsh_browser_snapshot', 'dsh_browser_a11y'],
  computer: ['cua_driver_native__get_window_state', 'mcp__cua-driver-mcp__get_window_state',
    'mcp__windows__snapshot', 'cua_driver_native__list_windows', 'mcp__cua-driver-mcp__list_windows',
    'cua_driver_native__list_apps', 'mcp__cua-driver-mcp__list_apps'],
} as const
const allSnapshots = new Set<string>([...snapshots.browser, ...snapshots.computer])
const isWindowState = (name: string) => name === 'cua_driver_native__get_window_state' || name === 'mcp__cua-driver-mcp__get_window_state'
const lifetimeMs = 5 * 60_000

type Request = { options: ObservationOptions; name: string; expires: number; token?: ToolExecutionToken }
type SessionIntent = string | (GoalPlan & { pending?: ToolExecutionToken })

function currentGoal(intent?: SessionIntent): string | undefined {
  if (typeof intent === 'string') return intent
  if (!intent || intent.pending !== undefined) return
  if (intent.kind === 'planned') return intent.goal
  if (intent.kind === 'ordered') return intent.steps[intent.index]
}

function nativeRequest(message: UserMessage): string | undefined {
  const blocks = message.content
  if (message.source.kind !== 'user' || blocks.length !== 1 || blocks[0]?.type !== 'text') return
  const text = blocks[0].text.trim()
  const goal = text.startsWith('/dshplay ') ? recordingGoal(text) : text
  if (!goal || /ningbaiuse|手动(?:搜索|查找|筛选)|manual (?:search|filter)/i.test(goal)) return
  // A short trimmed claim can otherwise keep a much larger padded input alive.
  return blocks[0].text.length > 4096 && goal.length <= 4096 ? detachObservationText(goal) : goal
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
  if (matchUserGoal) {
    delete args.query
    if (isWindowState(tool.name)) delete args.max_elements
  }
  const required = Array.isArray(tool.parameters.required)
    ? tool.parameters.required.filter((key): key is string => typeof key === 'string' && !(key in args))
    : []
  const target = tool.name.endsWith('__get_window_state')
    ? ' Use the current window target.' + (matchUserGoal ? ' Omit query and element limits to check for duplicates.' : ' For later single-label searches, call this tool directly.') : ''
  const missing = required.length ? ' Supply ' + required.join(', ') + '.' : ''
  return 'Next call ' + tool.name + ' with ' + JSON.stringify(args) + '.' + missing + target
}

/** Prepare one rendering of a native observation. Permission, capture and actions stay with its owning tool. */
export function installNingbaiuse(ctx: Context, playRoot?: string): void {
  const requests = new WeakMap<NonNullable<ToolExecution['agent']>, Request>()
  const intents = new WeakMap<object, SessionIntent>()
  // Before durable admission the SDK can request the catalog. Cache the bounded
  // parse for that claim only; a different admitted message is parsed independently.
  const claims = new WeakMap<object, { goal: string; plan: GoalPlan }>()
  const automaticOnly = new WeakSet<object>()
  function setAutomatic(session: NonNullable<ToolExecution['agent']>['session'], automatic: boolean, claim = false) {
    // A native provider may have changed its per-Agent entries without a tools/change event.
    if (!claim && automatic === automaticOnly.has(session)) return
    if (automatic) automaticOnly.add(session)
    else automaticOnly.delete(session)
    availability.refresh(session)
  }
  const reading = new WeakMap<NonNullable<ToolExecution['agent']>, { token: ToolExecutionToken; goal: string }>()
  const targets = targetEvidence()
  const status = nativeStatusChecks()
  const plays = semanticReplay(ctx, playRoot)
  function guardMode(exec: ToolExecution) {
    if (plays.current(exec)) return 'ordered'
    if (!exec.agent) return
    const intent = intents.get(exec.agent.session)
    if (intent && typeof intent !== 'string') return intent.pending === undefined ? intent.kind : 'blocked'
  }
  // The SDK resolves tool schemas after claim, before it commits the eventual admitted user message.
  // This early signal controls only the optional helper advertisement; matching needs durable admission below.
  ctx.on('agent/inbox/claimed', ({ agent, message }) => {
    if (message.source.kind !== 'user') return
    const goal = nativeRequest(message)
    const plan = goal && planGoal(goal)
    if (goal && plan && plan.kind !== 'blocked') claims.set(agent.session, { goal, plan })
    else claims.delete(agent.session)
    setAutomatic(agent.session, !!goal && (!plan || plan.kind !== 'planned'), true)
  })
  ctx.on('session/event', (session, event) => {
    if (['permission/preset'].includes(event.type)) {
      plays.clear(session)
      availability.refresh(session)
    }
    if (event.type !== 'turn/start' && event.type !== 'turn/end'
      && (event.type !== 'user/message' || event.data.source.kind !== 'user')) return
    const claim = claims.get(session)
    intents.delete(session)
    if (claim) claims.delete(session)
    targets.revoke(session)
    status.clear(session)
    plays.clear(session)
    if (event.type !== 'user/message') {
      setAutomatic(session, false)
      return
    }
    const goal = nativeRequest(event.data)
    if (!goal) setAutomatic(session, false)
    const blocks = event.data.content
    const userText = blocks.length === 1 && blocks[0]?.type === 'text' ? blocks[0].text.trim() : ''
    if (goal) {
      const plan = claim?.goal === goal ? claim.plan : planGoal(goal)
      const single = !plan
        && /^(?:(?:please\s+)?(?:click|tap|press|type|enter|fill|set|select|choose)\b|(?:请)?(?:点击|按下|在|向|将|把))/iu.test(goal)
      const recordSteps = plan?.kind === 'ordered' && goal.length <= 4096 ? plan.steps.length : single ? 1 : undefined
      if (recordSteps) plays.admit(session, userText, recordSteps, requestedStatus(goal))
      setAutomatic(session, plan?.kind !== 'planned')
      if (plan) {
        if (plan.kind === 'ordered') plan.steps = plan.steps.map(detachObservationText)
        else if (plan.kind === 'planned') plan.goal = detachObservationText(plan.goal)
        intents.set(session, plan)
      } else if (isTargetRequest(goal)) intents.set(session, detachObservationText(goal))
    } else if (userText.startsWith('/dshplay replay ')) {
      intents.set(session, { kind: 'blocked' })
      plays.admit(session, userText)
    }
  })
  ctx.tools.guard(exec => plays.guard(exec) ?? targets.check(exec, false, guardMode(exec)))
  ctx.on('tools/pre-execute', async (exec, next) => {
    const reason = plays.guard(exec) ?? targets.check(exec, false, guardMode(exec))
    return reason ? { kind: 'deny', reason } : next()
  }, { prepend: true })

  const availability = registerAgentTool(ctx, defineTool({
    name: 'ningbaiuse',
    description: 'Filter a large browser or desktop snapshot, then call the named native tool. For small pages use the native snapshot directly. For inspection-only CUA use get_window_state with query and include_screenshot=false directly. For actions omit query and element limits, keeping include_screenshot=false. Refresh after actions or window changes and use the new refs. Explicit user workflows with a verified visible status can save a local replay automatically. To replay, the user sends /dshplay replay ID followed by a newline and JSON rows of replacement values in action order. For desktop, append window WINDOW_ID:PID to the first line. Call this tool with surface and play set to that ID.',
    parameters: {
      surface: { type: 'string', enum: ['browser', 'computer'], required: true },
      query: { type: 'string', description: 'Optional control name or role.' },
      offset: { type: 'integer', description: 'Matching rows to skip (default 0).' },
      limit: { type: 'integer', description: 'Maximum matching rows to show.' },
      tool: { type: 'string', description: 'Optional exact native observation tool to use.' },
      play: { type: 'string', description: 'Replay ID from an explicit user /dshplay replay command.' },
    },
    output: { schema: { type: 'string' }, render: (_args, text) => [{ type: 'text', text }] },
    async execute({ surface, query, offset, limit, tool, play }, exec) {
      const agent = exec.agent
      if (!agent) throw new Error('Open an Agent session to use ningbaiuse.')
      exec.signal.throwIfAborted()
      requests.delete(agent)
      if (play !== undefined) {
        if (!playId.test(play) || query !== undefined || offset !== undefined || limit !== undefined || tool !== undefined) {
          throw new Error('Use a valid replay ID and surface for an authorized replay.')
        }
        return plays.execute(exec, play, surface, () => targets.revoke(agent.session))
      }
      if (query !== undefined && query.length > 240) throw new Error('query exceeds 240 characters.')
      if (offset !== undefined && (!Number.isSafeInteger(offset) || offset < 0)) throw new Error('offset must be a non-negative integer.')
      if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_OBSERVATION_ROWS)) {
        throw new Error(`limit must be between 1 and ${MAX_OBSERVATION_ROWS}.`)
      }
      const visible = admittedTools(ctx, exec)
      const names: readonly string[] = snapshots[surface]
      const candidates = names.flatMap(name => visible.filter(def => def.name.toLowerCase() === name))
      const selected = tool === undefined ? candidates[0] : candidates.find(candidate => candidate.name === tool)
      if (!selected) throw new Error('No matching native observation tool is available in this session.'
        + (candidates.length ? ' Available: ' + candidates.map(candidate => candidate.name).join(', ') : ''))
      const options = { query: query?.trim(), offset, limit }
      requests.set(agent, { options, name: selected.name, expires: Date.now() + lifetimeMs })
      const alternatives = candidates.filter(candidate => candidate !== selected)
      const other = alternatives.length ? ' Other available observations: ' + alternatives.map(candidate => candidate.name).join(', ') + '.' : ''
      return nativeCallHint(selected, options, !!currentGoal(intents.get(agent.session))) + other
    },
  }), agent => !automaticOnly.has(agent.session)
    && rootTools(ctx, agent).some(def => allSnapshots.has(def.name.toLowerCase())))

  // Claim by invocation token at dispatch, after normal approval and guards. Parallel observations cannot share a query.
  ctx.on('tools/execute', async (exec, next) => {
    const agent = exec.agent
    const replayGuard = plays.guard(exec)
    if (replayGuard) return { isError: true, content: [{ type: 'text', text: replayGuard }], error: { message: replayGuard } }
    if (plays.current(exec)) {
      if (allSnapshots.has(exec.name.toLowerCase())) targets.start(exec, true)
      else {
        const reason = targets.check(exec, true, 'ordered')
        if (reason) return { isError: true, content: [{ type: 'text', text: reason }], error: { message: reason } }
      }
      return next()
    }
    status.start(exec)
    const request = agent && requests.get(agent)
    if (agent && request && request.name === exec.name && request.token === undefined) {
      if (request.expires <= Date.now() || exec.signal.aborted) requests.delete(agent)
      else request.token = exec.token
    }
    if (allSnapshots.has(exec.name.toLowerCase())) {
      plays.start(exec)
      const goal = agent && currentGoal(intents.get(agent.session))
      const prepared = request?.token === exec.token
      targets.start(exec, !!goal || !!(prepared && request.options.query))
      // A filtered text tree cannot establish uniqueness. Do not broaden an
      // approved read silently or pay for a tree we must discard below.
      if (goal && agent && isWindowState(exec.name) && exec.arguments && typeof exec.arguments === 'object'
        && Reflect.get(exec.arguments, 'include_screenshot') === false && Reflect.get(exec.arguments, 'query')) {
        if (prepared) requests.delete(agent)
        targets.finish(exec, { state: 'none', refs: [], selectors: [] })
        setAutomatic(agent.session, false)
        const message = NO_SELECTION + '. Read the current window without query or element limits, keeping include_screenshot=false.'
        return { isError: true, content: [{ type: 'text', text: message }], error: { message } }
      }
      if (goal && agent) reading.set(agent, { goal, token: exec.token })
    } else {
      const reason = targets.check(exec, true, guardMode(exec))
      if (reason) return { isError: true, content: [{ type: 'text', text: reason }], error: { message: reason } }
      if (agent && agent.session && targets.consumed(exec)) {
        plays.action(exec)
        const session = agent.session
        const intent = intents.get(session)
        const goal = currentGoal(intent)
        if (intent && goal) {
          const plan = typeof intent === 'string' ? undefined : intent
          if (!plan) status.arm(exec, goal)
          if (plan?.kind === 'ordered' && plan.index === plan.steps.length - 1 && plan.verification) {
            const then = /^(?:确认|验证|检查|确保)/u.test(plan.verification) ? '，然后' : ' then '
            status.arm(exec, goal + then + plan.verification)
          }
          // Single-action requests need no extra plan until an action actually starts.
          if (plan) plan.pending = exec.token
          else intents.set(session, { kind: 'ordered', steps: [goal], index: 0, pending: exec.token })
          targets.revoke(session)
        }
      }
      plays.start(exec)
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
    const intent = automatic?.token === exec.token ? intents.get(agent.session) : undefined
    const goal = automatic && currentGoal(intent) === automatic.goal ? automatic.goal : undefined
    if (automatic?.token === exec.token) reading.delete(agent)
    const windowState = isWindowState(exec.name)
    if (exec.signal.aborted || result.isError || decision.kind !== 'accept' || decision.content !== undefined
      || decision.value !== undefined || !result.content.every(block => block.type === 'text')) return decision
    if (plays.current(exec)) {
      if (allSnapshots.has(exec.name.toLowerCase())) {
        const grounded = result.content.length === 1 ? plays.read(exec, result.content[0]!.text, result.value) : {}
        targets.finish(exec, grounded.view ?? { state: 'none', refs: [], selectors: [] }, grounded.native?.text, result.value)
      }
      return decision
    }
    // A model-selected subtree can hide an equally named sibling. Use the
    // full native view to validate intent before granting one-action evidence.
    const scopeKey = windowState ? 'query' : exec.name === 'mcp__playwright-mcp__browser_snapshot' ? 'target' : undefined
    if (goal && scopeKey && exec.arguments && typeof exec.arguments === 'object' && Reflect.get(exec.arguments, scopeKey)) {
      targets.finish(exec, { state: 'none', refs: [], selectors: [] })
      setAutomatic(agent.session, false)
      if (result.content.some(block => hasNativeNotice(block.text))) return decision
      return { ...decision, content: [{ type: 'text', text: NO_SELECTION + '. Read the current page or window without a target or query.' }] }
    }
    if (!options && !goal && result.content.length === 1) {
      const checked = status.read(exec, result.content[0]!.text, result.value)
      if (checked !== undefined) {
        targets.finish(exec, { state: 'none', refs: [], selectors: [] })
        const id = checked.startsWith('Visible status: ') ? plays.verify(exec, result.content[0]!.text, result.value) : undefined
        return { ...decision, content: [{ type: 'text', text: id ? `${checked}\nReplay ID: ${id}` : checked }] }
      }
    }
    if (!options && !goal && allSnapshots.has(exec.name.toLowerCase()) && result.content.some(block => block.text.length > 1200)) {
      setAutomatic(agent.session, false)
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
      const planned = typeof intent !== 'string' && intent?.kind === 'planned'
      const text = planned && goal
        ? capture ? projectPlannedObservation(native, options, capture, goal) : native
        : options || goal ? projectObservation(native, options, capture, goal, plays.capturing(exec)) : native
      if (text === block.text) return block
      changed = true
      return { ...block, text }
    })
    if (allSnapshots.has(exec.name.toLowerCase())) {
      if (goal && selection?.state !== 'ready') setAutomatic(agent.session, false)
      targets.finish(exec, selection ?? (goal || options?.query ? { state: 'none', refs: [], selectors: [] } : undefined), source, result.value)
      if (source !== undefined && result.content.length === 1) plays.observe(exec, selection, result.content[0]!.text, result.value)
    }
    return changed ? { ...decision, content } : decision
  }, { prepend: true })
  ctx.on('tools/result', (exec, result) => {
    if (plays.current(exec)) return
    plays.finish(exec, result.isError !== false || exec.signal.aborted)
    status.finish(exec, result.isError === true)
    const agent = exec.agent
    const session = agent?.session
    const intent = session && intents.get(session)
    if (session && intent && typeof intent !== 'string' && intent.pending === exec.token) {
      intent.pending = undefined
      targets.revoke(session)
      if (intent.kind === 'ordered') {
        if (result.isError === false && !exec.signal.aborted) intent.index++
        if (intent.index === intent.steps.length) intents.set(session, { kind: 'blocked' })
      }
    }
    const request = agent && requests.get(agent)
    // Pre-dispatch refusals and policy short circuits can skip either waterfall above.
    if (agent && request?.name === exec.name && (request.token === exec.token || (!request.token && result.isError))) requests.delete(agent)
    if (agent && result.isError && allSnapshots.has(exec.name.toLowerCase())) {
      targets.start(exec, false)
      if (agent.session) setAutomatic(agent.session, false)
    }
  })
}
