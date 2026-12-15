import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import type { ToolCallId } from '@deepseek-ai/dsh-llm'
import { ToolNotFoundError, type ToolExecution, type ToolExecutionToken } from '@deepseek-ai/dsh-tools'
import { ToolExecutionPipeline, type ToolExecutionSource } from '@deepseek-ai/dsh-tools/pipeline'
import { ToolStep, type ToolRunContext } from './ningbaiuse-registry.ts'
import { matchesField, type FieldRequest } from './ningbaiuse-form.ts'
import { findSemanticControl, hasNativeNotice, type SemanticControl, type TargetView } from './ningbaiuse-observation.ts'
import { identifyPlay, MAX_PLAY_STEPS, NingbaiusePlayStore, playDigest, playScope, type LocatorGroups,
  type Play, type PlayAction, type PlayDriver, type PlayStep } from './ningbaiuse-play-store.ts'
import { nativeStatusMatches } from './ningbaiuse-verification.ts'
import { verifiedWindowText } from './ningbaiuse-window.ts'

const MAX_ROWS = 20
const MAX_MUTATIONS = 64
const MAX_SNAPSHOT = 256_000
const drivers = {
  playwright: { observe: 'mcp__playwright-mcp__browser_snapshot', click: 'mcp__playwright-mcp__browser_click',
    text: 'mcp__playwright-mcp__browser_type', choice: 'mcp__playwright-mcp__browser_select_option', 'set-value': '' },
  'cua-native': { observe: 'cua_driver_native__get_window_state', click: 'cua_driver_native__click',
    text: 'cua_driver_native__type_text', choice: '', 'set-value': 'cua_driver_native__set_value' },
  'cua-mcp': { observe: 'mcp__cua-driver-mcp__get_window_state', click: 'mcp__cua-driver-mcp__click',
    text: 'mcp__cua-driver-mcp__type_text', choice: '', 'set-value': 'mcp__cua-driver-mcp__set_value' },
} satisfies Record<PlayDriver, Record<'observe' | PlayAction, string>>

const driverIds = Object.keys(drivers) as PlayDriver[]
const sensitive = /\b(?:password|passcode|passphrase|credentials?|tokens?|secrets?|otp|mfa|2fa|log[ -]?in|sign[ -]?in|authentication|security|permissions?|api[ -]key|share|publish|send|delete|remove|pay|payment|purchase|checkout|transfer|terminal|powershell|command prompt|execute code)\b|密码|口令|凭证|密钥|令牌|验证码|登录|身份验证|权限|共享|发布|发送|删除|移除|支付|转账|终端|命令提示符|执行代码/iu

type Agent = NonNullable<ToolExecution['agent']>
type Session = Agent['session']
type WindowIdentity = { window_id: number; pid: number }
type NativeView = { driver: PlayDriver; text: string; surface: string; window?: WindowIdentity & { snapshot_id: string } }
type ReplayCommand = { id: string; rows: string[][]; window?: WindowIdentity; expires: number }
type Grounded = { ref: string; view: TargetView; group: string; control: string; locator: string }

type Recording = {
  count: number; status: string; steps: PlayStep[]; locators: LocatorGroups; slots: number
  owner?: Agent; scope?: string; surface?: string; driver?: PlayDriver; window?: WindowIdentity
  observation?: Grounded & { token: ToolExecutionToken; ready: boolean; native: Omit<NativeView, 'text'>; statusAlreadyVisible: boolean }
  action?: { token: ToolExecutionToken; step: PlayStep; locator: string }
  verification?: { token: ToolExecutionToken; id: string; play: Play }
  lastSnapshot?: string
}

type ReplayObservation = { kind: 'step'; step: PlayStep; value?: string } | { kind: 'verify' }
type ReplayCall = { id: ToolCallId; name: string; observation?: ReplayObservation; view?: NativeView; grounded?: Grounded; verified?: boolean; statusAlreadyVisible?: boolean }
type Running = { owner: Agent; scope: string; signal: AbortSignal; abort: AbortController; play?: Play; call?: ReplayCall; window?: WindowIdentity }

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

function isRowValue(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 2048 && !/[\u0000-\u001f\u007f-\u009f]/u.test(value)
}

export function recordingGoal(text: string): string | undefined {
  return /^\/dshplay record\r?\n([\s\S]{1,4096})$/u.exec(text)?.[1]?.trim()
}

function parseReplay(text: string): ReplayCommand | undefined {
  if (text.length > 96_000) return
  const command = /^\/dshplay replay ([a-f0-9]{32})(?: window ([1-9]\d{0,15}):([1-9]\d{0,9}))?\r?\n([\s\S]+)$/u.exec(text)
  if (!command) return
  const window = command[2] ? { window_id: Number(command[2]), pid: Number(command[3]) } : undefined
  if (window && !Number.isSafeInteger(window.window_id)) return
  try {
    const rows: unknown = JSON.parse(command[4]!)
    if (!Array.isArray(rows) || !rows.length || rows.length > MAX_ROWS
      || !rows.every(row => Array.isArray(row) && row.length <= MAX_PLAY_STEPS && row.every(isRowValue))) return
    return { id: command[1]!, rows, window, expires: Date.now() + 5 * 60_000 }
  } catch { return undefined }
}

function sameWindow(a?: WindowIdentity, b?: WindowIdentity): boolean {
  return a?.window_id === b?.window_id && a?.pid === b?.pid
}

function nativeView(scope: string, exec: ToolExecution, text: string, value: unknown): NativeView | undefined {
  const driver = driverIds.find(key => drivers[key].observe === exec.name)
  if (!driver || text.length > MAX_SNAPSHOT || hasNativeNotice(text) || /\btruncated\b|\b(?:CHALLENGE|OVERSIZE):/iu.test(text)) return
  const args = record(exec.arguments)
  if (driver === 'playwright') {
    if (Object.keys(args).length || !/^### (?:Page|Snapshot)\r?$/mu.test(text)) return
    const section = /^### Snapshot\r?\n(?:```(?:yaml|yml)?\r?\n)?/mu.exec(text)
    if (!section) return
    const pageInfo = text.slice(0, section.index)
    const pages = [...pageInfo.matchAll(/^- Page URL: (https?:\/\/\S{1,2048})\r?$/gmu)]
    if (pages.length !== 1) return
    const url = URL.parse(pages[0]![1]!)
    if (!url || url.username || url.password) return
    const lines = text.slice(section.index + section[0].length).split(/^(?:### |```)/mu, 1)[0]!
    return { driver, surface: playDigest(scope, 'page', url.href), text: '### Snapshot\n' + lines }
  }
  if (Object.keys(args).some(key => !['window_id', 'pid', 'include_screenshot'].includes(key)) || args.include_screenshot === true) return
  const native = verifiedWindowText(text, value)
  const identity = /^window_id=(\d+) pid=(\d+) elements=\d+\r?\nsnapshot_id=(s[\da-f]{8})\r?$/mu.exec(native ?? '')
  const windows = [...(native ?? '').matchAll(/^- Window "([^\r\n]{1,512})"(?:[ \t]+\[[^\r\n]*\])?\r?$/gmu)]
  if (!native || !identity || windows.length !== 1 || String(args.window_id) !== identity[1] || String(args.pid) !== identity[2]) return
  const window = { window_id: Number(identity[1]), pid: Number(identity[2]), snapshot_id: identity[3]! }
  return { driver, surface: playDigest(scope, 'window', windows[0]![1]), window, text: native }
}

function allowedControl(control: SemanticControl): boolean {
  return control.label.length <= 512 && control.group.length <= 2048 && !sensitive.test(control.label + ' ' + control.group)
}

function ground(scope: string, native: NativeView, view: TargetView, value: unknown): Grounded | undefined {
  const semantic = view.semantic
  const ref = view.refs.length === 1 ? view.refs[0] : undefined
  if (!semantic || !ref || !allowedControl(semantic) || !(native.window ? /^\d{1,8}$/u : /^(?:f\d{1,8})?e\d{1,8}$/u).test(ref)) return
  if (native.window) {
    const controls = record(record(value).structuredContent).elements
    const element = Array.isArray(controls) && controls.find(item => String(record(item).element_index) === ref)
    const fields = record(element)
    if (fields.enabled === false || fields.is_password === true || fields.isPassword === true) return
  }
  return { ref, view, group: playDigest(scope, 'group', semantic.group), control: playDigest(scope, 'control', semantic.label),
    locator: playDigest(scope, 'locator', ref) }
}

function fieldFor(step: PlayStep, control: SemanticControl, value?: string): FieldRequest | undefined {
  if (step.action === 'click' || value === undefined) return
  const match = /^[\w-]+(?: "((?:\\.|[^"\\])*)"|:\s*(.+))$/u.exec(control.label)
  const label = (match?.[1] ?? match?.[2])?.replace(/\\(["\\])/gu, '$1').normalize('NFKC').trim().toLowerCase()
  if (!label) return
  const field: FieldRequest = { kind: step.action === 'choice' ? 'choice' : 'text', label, value }
  return matchesField(field, control.label) ? field : undefined
}

function replayArguments(native: Omit<NativeView, 'text'>, ref: string, action: PlayAction, value?: string): Record<string, unknown> {
  const target = native.window ? { ...native.window, element_index: Number(ref) } : { target: ref }
  const delivery = native.window ? { delivery_mode: 'background' } : {}
  if (action === 'text') return { ...target, ...delivery, text: value }
  if (action === 'choice') return { ...target, values: [value] }
  if (action === 'set-value') return { ...target, value }
  return { ...target, ...delivery }
}

function sameAction(exec: ToolExecution, native: Omit<NativeView, 'text'>, focus: Grounded): PlayAction | undefined {
  const kind = (['click', 'text', 'choice', 'set-value'] as const).find(action => drivers[native.driver][action] === exec.name)
  if (!kind || (kind === 'click' ? !!focus.view.field : !isRowValue(focus.view.field?.value)
    || ((kind === 'choice') !== (focus.view.field?.kind === 'choice'))
    || (kind !== 'choice' && focus.view.field?.kind !== 'text'))) return
  const expected = replayArguments(native, focus.ref, kind, focus.view.field?.value)
  const args = record(exec.arguments)
  // Omitted background mode is not a dependency of the recorded operation.
  if (args.delivery_mode === undefined) delete expected.delivery_mode
  if (Object.keys(args).some(key => !(key in expected) && !(key === 'element' && !native.window && typeof args[key] === 'string'))) return
  return Object.keys(expected).every(key => JSON.stringify(args[key]) === JSON.stringify(expected[key])) ? kind : undefined
}

export function semanticReplay(ctx: Context, root?: string) {
  const store = new NingbaiusePlayStore(root)
  // Resolve through the selected root on every preparation and dispatch. A private
  // program binding, a replacement, or a tool removed since admission is never callable.
  const get: ToolExecutionSource['get'] = (name, agent, step) => {
    if (!step || step.agent !== agent) return
    const entry = ctx.tools.get(name, agent)
    return entry && step.declares(entry) ? entry : undefined
  }
  const pipeline = new ToolExecutionPipeline(ctx, {
    get,
    reject: input => get(input.name, input.agent, input.toolStep) ? undefined : new ToolNotFoundError(input.name),
  })
  const recordings = new WeakMap<Session, Recording>()
  const authorizations = new WeakMap<Session, ReplayCommand>()
  const running = new WeakMap<Session, Running>()

  function current(exec: ToolExecution): Running | undefined {
    const active = exec.agent && running.get(exec.agent.session)
    return active && active.owner === exec.agent && active.call?.id === exec.callId && active.call?.name === exec.name ? active : undefined
  }

  function guard(exec: ToolExecution): string | undefined {
    const active = exec.agent && running.get(exec.agent.session)
    if (active && (!current(exec) || active.signal.aborted || playScope(ctx, exec) !== active.scope)) {
      return 'This session has a running replay or its authorization has expired.'
    }
  }

  function clear(session: Session) {
    recordings.delete(session)
    authorizations.delete(session)
    // Keep the lock until the SDK has finished draining its current child call.
    running.get(session)?.abort.abort()
  }

  function admit(session: Session, message: string, count?: number, status?: string) {
    const command = parseReplay(message)
    if (command) authorizations.set(session, command)
    if (status && count && count <= MAX_PLAY_STEPS) {
      recordings.set(session, { count, status, steps: [], locators: {}, slots: 0 })
    }
  }

  function capturing(exec: ToolExecution): boolean { return !!(exec.agent && recordings.has(exec.agent.session)) }

  function start(exec: ToolExecution) {
    const capture = exec.agent && recordings.get(exec.agent.session)
    if (!capture || !exec.agent) return
    if (driverIds.some(driver => drivers[driver].observe === exec.name)) capture.observation = undefined
    else if (capture.action?.token !== exec.token) recordings.delete(exec.agent.session)
  }

  function observe(exec: ToolExecution, view: TargetView | undefined, text: string, value: unknown) {
    if (!exec.agent) return
    const session = exec.agent.session
    const capture = recordings.get(session)
    if (!capture || capture.action || capture.steps.length >= capture.count) return
    const scope = playScope(ctx, exec)
    const native = scope && nativeView(scope, exec, text, value)
    const expected = view?.semantic
    const groundedView = native && expected && findSemanticControl(native.text,
      control => control.label === expected.label && control.group === expected.group, view.field)
    const chosen = scope && native && groundedView && groundedView.refs[0] === view?.refs[0] && ground(scope, native, groundedView, value)
    if (!chosen || !scope || !native) return
    if (capture.owner && (capture.owner !== exec.agent || capture.scope !== scope || capture.driver !== native.driver
      || capture.surface !== native.surface || !sameWindow(capture.window, native.window)
      || (native.window && capture.lastSnapshot === native.window.snapshot_id))) {
      recordings.delete(session)
      return
    }
    Object.assign(capture, { owner: exec.agent, scope, driver: native.driver, surface: native.surface, window: native.window })
    capture.observation = { ...chosen, token: exec.token, ready: false,
      native: { driver: native.driver, surface: native.surface, window: native.window },
      statusAlreadyVisible: nativeStatusMatches(native.text, !!native.window, label => label === capture.status) }
  }

  function action(exec: ToolExecution) {
    if (!exec.agent) return
    const session = exec.agent.session
    const capture = recordings.get(session)
    const focus = capture?.observation
    if (!capture || !focus?.ready || capture.owner !== exec.agent || capture.scope !== playScope(ctx, exec)) return
    capture.observation = undefined
    const method = sameAction(exec, focus.native, focus)
    if (!method || (capture.steps.length + 1 === capture.count && focus.statusAlreadyVisible)) {
      recordings.delete(session)
      return
    }
    capture.lastSnapshot = focus.native.window?.snapshot_id
    const step: PlayStep = { group: focus.group, control: focus.control, action: method,
      ...(method === 'click' ? {} : { slot: capture.slots++ }) }
    capture.action = { token: exec.token, step, locator: focus.locator }
  }

  function verify(exec: ToolExecution, text: string, value: unknown): string | undefined {
    const capture = exec.agent && recordings.get(exec.agent.session)
    if (!capture || capture.count !== capture.steps.length || !capture.scope || !capture.surface || !capture.driver
      || capture.owner !== exec.agent || capture.scope !== playScope(ctx, exec)) return
    const native = nativeView(capture.scope, exec, text, value)
    if (!native || capture.driver !== native.driver || capture.surface !== native.surface || !sameWindow(capture.window, native.window)
      || (native.window && capture.lastSnapshot === native.window.snapshot_id)
      || !nativeStatusMatches(native.text, !!native.window, label => label === capture.status)) return
    const play: Play = { version: 1, driver: capture.driver, surface: capture.surface, steps: capture.steps,
      status: playDigest(capture.scope, 'status', capture.status), locators: capture.locators }
    const id = identifyPlay(capture.scope, play)
    capture.verification = { token: exec.token, id, play }
    return id
  }

  function finish(exec: ToolExecution, failed: boolean) {
    if (!exec.agent) return
    const session = exec.agent.session
    const capture = recordings.get(session)
    if (!capture) return
    if (capture.observation?.token === exec.token) {
      if (failed) capture.observation = undefined
      else capture.observation.ready = true
    } else if (capture.action?.token === exec.token) {
      const { step, locator } = capture.action
      capture.action = undefined
      if (failed) { recordings.delete(session); return }
      capture.steps.push(step)
      const group = capture.locators[step.group] ??= {}
      group[step.control] = locator
    } else if (capture.verification?.token === exec.token) {
      recordings.delete(session)
      if (!failed && capture.scope) {
        const { id, play } = capture.verification
        void store.write(capture.scope, id, play, () => playScope(ctx, exec) === capture.scope)
          .catch(() => ctx.logger?.warn?.('ningbaiuse: verified replay could not be saved'))
      }
    }
  }

  function read(exec: ToolExecution, text: string, value: unknown): { view?: TargetView; native?: NativeView } {
    const active = current(exec)
    const call = active?.call
    const wanted = call?.observation
    const play = active?.play
    if (!active || !call || !wanted || !play || guard(exec)) return {}
    const native = nativeView(active.scope, exec, text, value)
    if (!native || native.surface !== play.surface || native.driver !== play.driver || !sameWindow(native.window, active.window)) return {}
    const status = nativeStatusMatches(native.text, !!native.window, label => playDigest(active.scope, 'status', label) === play.status)
    call.view = { ...native, text: '' }
    if (wanted.kind === 'verify') { call.verified = status; return {} }
    const step = wanted.step
    let field: FieldRequest | undefined
    const view = findSemanticControl(native.text, control => {
      if (!allowedControl(control) || playDigest(active.scope, 'group', control.group) !== step.group
        || playDigest(active.scope, 'control', control.label) !== step.control) return false
      field = fieldFor(step, control, wanted.value)
      return step.action === 'click' || !!field
    })
    if (!view) return {}
    if (field) view.field = field
    const grounded = ground(active.scope, native, view, value)
    if (!grounded) return {}
    call.grounded = grounded
    call.statusAlreadyVisible = status
    return { view, native }
  }

  async function execute(exec: ToolRunContext, id: string, surface: 'browser' | 'computer', revoke: () => void): Promise<string> {
    const agent = exec.agent
    const scope = playScope(ctx, exec)
    const command = agent && authorizations.get(agent.session)
    if (!agent || exec.parent || !command || command.id !== id || running.has(agent.session)) {
      throw new Error('Replay requires an authorized user command in this session and workspace.')
    }
    authorizations.delete(agent.session)
    if (!scope || command.expires <= Date.now()) throw new Error('Replay authorization expired for this session or workspace.')
    const toolStep = exec.toolStep ?? ToolStep.capture(ctx.tools, agent)
    const abort = new AbortController()
    const signal = AbortSignal.any([exec.signal, abort.signal, AbortSignal.timeout(120_000)])
    const active: Running = { owner: agent, scope, signal, abort, window: command.window }
    running.set(agent.session, active)
    revoke()
    try {
      const play = await store.read(scope, id).catch(() => { throw new Error('Replay is unavailable in this session and workspace.') })
      active.play = play
      const desktop = play.driver !== 'playwright'
      const slotCount = play.steps.filter(step => step.slot !== undefined).length
      if (desktop !== !!command.window || (desktop ? 'computer' : 'browser') !== surface
        || command.rows.length * play.steps.length > MAX_MUTATIONS || command.rows.some(row => row.length !== slotCount)) {
        throw new Error('Replay rows, surface or window do not match the verified workflow.')
      }
      const tools = drivers[play.driver]
      const observationArgs = command.window ? { ...command.window, include_screenshot: false } : {}
      if (!get(tools.observe, agent, toolStep) || play.steps.some(step => !get(tools[step.action], agent, toolStep))) {
        throw new Error('Replay native tools are unavailable in this step.')
      }

      async function dispatch(name: string, args: Record<string, unknown>, observation?: ReplayObservation): Promise<ReplayCall | undefined> {
        if (signal.aborted || playScope(ctx, exec) !== scope) return
        const call: ReplayCall = { id: randomUUID() as ToolCallId, name, observation }
        active.call = call
        try {
          // As a composite tool, keep the admitted registry, parent token and normal SDK policy pipeline.
          const prepared = await pipeline.prepare({ agent, toolStep, signal, name, arguments: args,
            callId: call.id, rootCallId: exec.rootCallId, parent: { token: exec.token, host: exec.host } })
          const outcome = prepared.kind === 'dispatch' ? await pipeline.dispatch(prepared.exec) : prepared
          const result = await pipeline.complete(prepared.exec, outcome)
          for (const context of result.additionalContexts ?? []) exec.deferContext(context)
          if (result.concludesTurn) exec.concludeTurn()
          return !result.concludesTurn && !signal.aborted && result.isError === false ? call : undefined
        } catch { return undefined }
        finally { active.call = undefined }
      }

      let completed = 0, cached = 0, healed = 0
      const snapshots = new Set<string>()
      function freshSnapshot(id?: string): boolean {
        if (!desktop) return true
        if (!id || snapshots.has(id)) return false
        snapshots.add(id)
        return true
      }
      const report = () => `Replay ${completed}/${command.rows.length} rows verified. ${cached} cached, ${healed} healed.`
      const partial = ' Steps already dispatched for the stopped row may have applied.'
      for (const row of command.rows) {
        const replacements: { step: PlayStep; locator: string }[] = []
        let hits = 0
        for (let index = 0; index < play.steps.length; index++) {
          const step = play.steps[index]!
          const value = step.slot === undefined ? undefined : row[step.slot]
          const observation = await dispatch(tools.observe, observationArgs, { kind: 'step', step, value })
          if (!observation?.view || !observation.grounded || !freshSnapshot(observation.view.window?.snapshot_id)
            || (index === play.steps.length - 1 && observation.statusAlreadyVisible)) {
            return report() + ` Stopped before row ${completed + 1}, step ${index + 1}: fresh target or status transition unavailable.`
              + (index ? partial : '')
          }
          const { ref, locator } = observation.grounded
          const group = play.locators[step.group]!
          if (group[step.control] === locator) hits++
          else replacements.push({ step, locator })
          if (!await dispatch(tools[step.action], replayArguments(observation.view, ref, step.action, value))) {
            return report() + ` Stopped at row ${completed + 1}, step ${index + 1}: native action did not confirm success.` + partial
          }
        }
        const verified = await dispatch(tools.observe, observationArgs, { kind: 'verify' })
        if (!verified?.verified || !freshSnapshot(verified.view?.window?.snapshot_id)) {
          return report() + ` Stopped at row ${completed + 1}: result verification unavailable.` + partial
        }
        completed++
        cached += hits
        if (!replacements.length) continue
        for (const { step, locator } of replacements) play.locators[step.group]![step.control] = locator
        try { await store.write(scope, id, play, () => !signal.aborted && playScope(ctx, exec) === scope) }
        catch { return report() + ' Verified locator replacements could not be saved.' }
        healed += replacements.length
      }
      return report()
    } finally {
      revoke()
      running.delete(agent.session)
    }
  }

  return { clear, admit, capturing, start, action, observe, verify, finish, current, guard, read, execute }
}
