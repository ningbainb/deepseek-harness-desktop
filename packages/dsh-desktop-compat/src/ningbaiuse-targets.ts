import type { ToolExecution, ToolExecutionToken } from '@deepseek-ai/dsh-tools'
import { detachObservationText, type TargetView } from './ningbaiuse-observation.ts'
import { permitsField } from './ningbaiuse-form.ts'
import { allowsPlannedAction } from './ningbaiuse-planned-controls.ts'

type Surface = 'browser' | 'computer'
type Agent = NonNullable<ToolExecution['agent']>
const families: readonly [string, Surface][] = [
  ['mcp__playwright-mcp__', 'browser'], ['mcp__chrome-devtools-mcp__', 'browser'], ['dsh_browser_', 'browser'],
  ['cua_driver_native__', 'computer'], ['mcp__cua-driver-mcp__', 'computer'], ['mcp__windows__', 'computer'],
]
const mutation = /^(?:browser_)?(?:click|double_click|right_click|hover|type|type_text|drag|fill(?:_form)?|select(?:_option)?|check|clear|set_value|press_key|hotkey|scroll)$/i
const observation = /^(?:browser_)?(?:snapshot|a11y|take_snapshot|take_screenshot|screenshot|find|wait_for|console_messages|network_requests?|list_pages|list_console_messages|list_network_requests|get_window_state|list_windows|list_apps|verify_state|get_desktop_state|health_report|check_permissions)$/i
const navigates = /^(?:browser_)?(?:navigate(?:_back)?|open|back|forward|refresh|switch_tab|close_tab|tabs|select_page|new_page|close_page|navigate_page|switch_window|focus_window|launch_app)$/i
const stale = 'Target expired. Read the native snapshot again before acting.'
const outside = 'Target was not shown for this task. Read the native snapshot or refine the search.'
const none = 'No confirmed target. Stop and refine the search before acting.'
function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}
type Locators = string | readonly string[] | undefined
type Cursor =
  | { kind: 'reading'; token: ToolExecutionToken; epoch: number }
  | { kind: 'none'; epoch: number; expires: number }
  | { kind: 'spent'; token?: ToolExecutionToken }
  | { kind: 'ready'; epoch: number; expires: number; provider: string; locators: Locators;
      field?: TargetView['field']; checked?: boolean; plannedGoal?: string; window?: readonly string[]; page?: unknown; session?: unknown }
const expired: Cursor = { kind: 'spent' }

// Most native refs are small. Keep a multi-control view in one detached string
// with exact boundaries; retain arbitrary native selectors verbatim on collision.
const boundary = '\0'
function retainLocators(values: readonly string[]): Locators {
  if (values.length === 0) return
  if (values.length === 1 && !values[0]!.startsWith(boundary)) return detachObservationText(values[0]!)
  if (values.some(value => value.includes(boundary))) return values.map(detachObservationText)
  return detachObservationText(boundary + values.join(boundary) + boundary)
}
function wasShown(locators: Locators, value: string): boolean {
  if (typeof locators !== 'string') return locators?.includes(value) === true
  if (!locators.startsWith(boundary)) return locators === value
  return !value.includes(boundary) && locators.includes(boundary + value + boundary)
}

/** Scoped, one-action authority. Retain only the displayed native locators, never page contents. */
export function targetEvidence() {
  const scopes = { browser: new WeakMap<Agent, Cursor>(), computer: new WeakMap<Agent, Cursor>() }
  const epochs = new WeakMap<object, number>()
  function revoke(session: object) {
    const epoch = epochs.get(session)
    if (epoch !== undefined) epochs.set(session, epoch + 1)
  }
  function start(exec: ToolExecution, focused: boolean) {
    const family = families.find(([prefix]) => exec.name.startsWith(prefix))
    if (!exec.agent || !family) return
    const scope = scopes[family[1]]
    if (!focused && !scope.has(exec.agent)) return
    const session = exec.agent.session
    const epoch = epochs.get(session) ?? 0
    if (session && !epochs.has(session)) epochs.set(session, epoch)
    scope.set(exec.agent, { kind: 'reading', token: exec.token, epoch })
  }
  function finish(exec: ToolExecution, view?: TargetView, nativeText?: string, resultValue?: unknown) {
    const family = families.find(([prefix]) => exec.name.startsWith(prefix))
    if (!exec.agent || !family) return
    const scope = scopes[family[1]]
    const cursor = scope.get(exec.agent)
    if (cursor?.kind !== 'reading' || cursor.token !== exec.token || cursor.epoch !== (epochs.get(exec.agent.session) ?? 0)) return
    if (!view) { scope.delete(exec.agent); return }
    const expires = Date.now() + 300_000
    if (view.state !== 'ready') {
      scope.set(exec.agent, { kind: 'none', epoch: cursor.epoch, expires })
      return
    }
    const window = nativeText && /^window_id=(\d+) pid=(\d+) elements=\d+\r?\nsnapshot_id=(s[\da-f]{8})\b/m.exec(nativeText)
    const args = record(exec.arguments)
    let checked = view.checked
    let refs = view.refs
    if (window && view.plannedGoal) {
      const elements = record(record(resultValue).structuredContent).elements
      if (Array.isArray(elements)) {
        let disabled: Set<string> | undefined
        for (const item of elements) {
          if (item?.enabled === false) (disabled ??= new Set()).add(String(item.element_index))
        }
        if (disabled) refs = refs.filter(ref => !disabled.has(ref))
      }
    }
    if (window && view.field) {
      const elements = record(record(resultValue).structuredContent).elements
      const id = view.refs[0]
      const control = Array.isArray(elements) && elements.find(item => String(item?.element_index) === id)
      if (control?.enabled === false) {
        scope.set(exec.agent, { kind: 'none', epoch: cursor.epoch, expires })
        return
      }
      if (typeof control?.selected === 'boolean' && /^(?:checkbox|radiobutton)$/iu.test(control.role)) checked = control.selected
    }
    // Each driver accepts one locator family. End the read here so duplicate completions
    // cannot re-arm a spent cursor, and release the invocation token immediately.
    scope.set(exec.agent, { kind: 'ready', epoch: cursor.epoch, expires, provider: family[0],
      locators: retainLocators(family[0] === 'dsh_browser_' ? view.selectors : refs),
      ...(view.plannedGoal ? { plannedGoal: view.plannedGoal } : {}),
      field: view.field, checked, window: window ? window.slice(1).map(detachObservationText) : undefined,
      page: args.pageId, session: args.session })
  }
  function check(exec: ToolExecution, dispatch = false, plan?: 'ordered' | 'planned' | 'blocked'): string | undefined {
    const family = families.find(([prefix]) => exec.name.startsWith(prefix))
    if (!family || !exec.agent) return
    const scope = scopes[family[1]]
    const cursor = scope.get(exec.agent)
    const method = exec.name.slice(family[0].length)
    if (!cursor && !plan) return
    if (observation.test(method)) return
    if (plan === 'blocked') return none
    if (!cursor) return stale
    if (navigates.test(method)) {
      if (plan) return outside
      if (dispatch) scope.set(exec.agent, expired)
      return
    }
    if (!mutation.test(method)) return outside
    if (cursor.kind === 'reading' || cursor.kind === 'spent') return stale
    if (cursor.epoch !== (epochs.get(exec.agent.session) ?? 0) || Date.now() >= cursor.expires) return stale
    if (cursor.kind === 'none') return none
    const focus = cursor
    if (focus.provider !== family[0]) return outside
    const args = record(exec.arguments)
    if (args.pageId !== focus.page) return outside
    if (plan === 'planned' && (!focus.plannedGoal || !allowsPlannedAction(focus.plannedGoal, method.toLowerCase(), args, family[0]))) return outside
    if (plan === 'ordered' && !focus.field && (!/^(?:browser_)?click$/u.test(method)
      || (args.button !== undefined && args.button !== 'left') || args.doubleClick === true
      || (args.count !== undefined && args.count !== 1) || args.modifier !== undefined
      || (args.modifiers !== undefined && (!Array.isArray(args.modifiers) || args.modifiers.length !== 0))
      || args.x !== undefined || args.y !== undefined)) return outside
    if (focus.field && !permitsField(focus.field, method.toLowerCase(), args)) return outside
    if ((method === 'click' || method === 'browser_click') && focus.field?.kind === 'checkbox' && focus.field.value !== undefined) {
      if (focus.checked === undefined) return 'Checkbox state unavailable. Use a native checked-state setter or read its state before toggling.'
      if (focus.checked === (focus.field.value === 'true')) return 'The checkbox already has the requested state. No click is needed.'
    }
    if (family[1] === 'computer') {
      const explicit = args.target === undefined ? undefined : record(args.target)
      if (!focus.window || String(args.window_id) !== focus.window[0] || String(args.pid) !== focus.window[1]
        || args.snapshot_id !== focus.window[2] || !Number.isSafeInteger(args.element_index)
        || !wasShown(focus.locators, String(args.element_index)) || args.element_token !== undefined
        || args.x !== undefined || args.y !== undefined || args.from_zoom !== undefined || args.session !== focus.session
        || (args.scope !== undefined && args.scope !== 'window')
        || (explicit && (explicit.kind !== 'window' || explicit.window_id !== args.window_id || explicit.pid !== args.pid))) return outside
    } else if (family[0] === 'dsh_browser_') {
      const locator = record(args.target)
      if ((locator.by ?? 'css') !== 'css' || typeof locator.value !== 'string' || !wasShown(focus.locators, locator.value)
        || (locator.index !== undefined && locator.index !== 0) || args.x !== undefined || args.y !== undefined) return outside
    } else {
      // Check every endpoint of a drag or form fill, including the secondary endpoint.
      const keys = ['target', 'ref', 'uid', 'from_uid', 'to_uid', 'startTarget', 'endTarget', 'startRef', 'endRef']
      const ids = keys.filter(key => args[key] !== undefined).map(key => args[key])
      if (Array.isArray(args.fields)) for (const field of args.fields) {
        const item = record(field)
        ids.push(item.target ?? item.ref ?? item.uid)
      }
      if (ids.length === 0 || ids.some(id => typeof id !== 'string' || !wasShown(focus.locators, id))) return outside
    }
    if (dispatch) scope.set(exec.agent, { kind: 'spent', token: exec.token })
  }
  function consumed(exec: ToolExecution): boolean {
    const family = families.find(([prefix]) => exec.name.startsWith(prefix))
    const cursor = family && exec.agent && scopes[family[1]].get(exec.agent)
    return cursor?.kind === 'spent' && cursor.token === exec.token
  }
  return { start, finish, check, consumed, revoke }
}
