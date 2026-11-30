import type { ToolExecution, ToolExecutionToken } from '@deepseek-ai/dsh-tools'
import { detachObservationText, type TargetView } from './ningbaiuse-observation.ts'
import { permitsField } from './ningbaiuse-form.ts'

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
type Focus = TargetView & { provider: string; expires: number; window?: readonly string[]; page?: unknown; session?: unknown }
type Cursor = { token: ToolExecutionToken; epoch?: symbol; focus?: Focus; restricted: boolean; lastAction?: ToolExecutionToken }

/** Scoped, one-action authority. Retain only the displayed native locators, never page contents. */
export function targetEvidence() {
  const scopes = new WeakMap<Agent, Partial<Record<Surface, Cursor>>>()
  const epochs = new WeakMap<object, symbol>()
  function revoke(session: object) {
    if (epochs.has(session)) epochs.set(session, Symbol())
  }
  function start(exec: ToolExecution, focused: boolean) {
    const family = families.find(([prefix]) => exec.name.startsWith(prefix))
    if (!exec.agent || !family) return
    const previous = scopes.get(exec.agent)
    if (!focused && !previous?.[family[1]]?.restricted) return
    const cursors = previous ?? {}
    const session = exec.agent.session
    const epoch = session ? epochs.get(session) ?? Symbol() : undefined
    if (session && epoch) epochs.set(session, epoch)
    cursors[family[1]] = { token: exec.token, epoch, restricted: focused || !!cursors[family[1]]?.restricted }
    scopes.set(exec.agent, cursors)
  }
  function finish(exec: ToolExecution, view?: TargetView, nativeText?: string, resultValue?: unknown) {
    const family = families.find(([prefix]) => exec.name.startsWith(prefix))
    if (!exec.agent || !family) return
    const cursor = scopes.get(exec.agent)?.[family[1]]
    if (cursor?.token !== exec.token || cursor.epoch !== epochs.get(exec.agent.session)) return
    if (!view) { cursor.restricted = false; return }
    const window = nativeText && /^window_id=(\d+) pid=(\d+) elements=\d+\r?\nsnapshot_id=(s[\da-f]{8})\b/m.exec(nativeText)
    cursor.restricted = true
    // Copy long sliced-string locators so a retained selector cannot pin the backing native snapshot.
    const args = record(exec.arguments)
    let checked = view.checked
    if (window && view.field) {
      const elements = record(record(resultValue).structuredContent).elements
      const id = view.refs[0]
      const control = Array.isArray(elements) && elements.find(item => String(item?.element_index) === id)
      if (control?.enabled === false) view = { state: 'none', refs: [], selectors: [] }
      if (typeof control?.selected === 'boolean' && /^(?:checkbox|radiobutton)$/iu.test(control.role)) checked = control.selected
    }
    cursor.focus = { state: view.state, refs: view.refs.map(detachObservationText), selectors: view.selectors.map(detachObservationText), field: view.field, checked,
      provider: family[0], expires: Date.now() + 300_000,
      window: window ? window.slice(1) : undefined, page: args.pageId, session: args.session }
  }
  function check(exec: ToolExecution, dispatch = false): string | undefined {
    const family = families.find(([prefix]) => exec.name.startsWith(prefix))
    if (!family || !exec.agent) return
    const cursor = scopes.get(exec.agent)?.[family[1]]
    if (!cursor?.restricted) return
    const method = exec.name.slice(family[0].length)
    if (navigates.test(method)) {
      if (dispatch) cursor.focus = undefined
      return
    }
    if (observation.test(method)) return
    if (!mutation.test(method)) return outside
    if (cursor.epoch !== epochs.get(exec.agent.session)) return stale
    const focus = cursor.focus
    if (!focus || Date.now() >= focus.expires) return stale
    if (focus.state !== 'ready') return none
    if (focus.provider !== family[0]) return outside
    const args = record(exec.arguments)
    if (args.pageId !== focus.page) return outside
    if (focus.field && !permitsField(focus.field, method.toLowerCase(), args)) return outside
    if ((method === 'click' || method === 'browser_click') && focus.field?.kind === 'checkbox' && focus.field.value !== undefined) {
      if (focus.checked === undefined) return 'Checkbox state unavailable. Use a native checked-state setter or read its state before toggling.'
      if (focus.checked === (focus.field.value === 'true')) return 'The checkbox already has the requested state. No click is needed.'
    }
    if (family[1] === 'computer') {
      const explicit = args.target === undefined ? undefined : record(args.target)
      if (!focus.window || String(args.window_id) !== focus.window[0] || String(args.pid) !== focus.window[1]
        || args.snapshot_id !== focus.window[2] || !Number.isSafeInteger(args.element_index)
        || !focus.refs.includes(String(args.element_index)) || args.element_token !== undefined
        || args.x !== undefined || args.y !== undefined || args.from_zoom !== undefined || args.session !== focus.session
        || (args.scope !== undefined && args.scope !== 'window')
        || (explicit && (explicit.kind !== 'window' || explicit.window_id !== args.window_id || explicit.pid !== args.pid))) return outside
    } else if (family[0] === 'dsh_browser_') {
      const locator = record(args.target)
      if ((locator.by ?? 'css') !== 'css' || typeof locator.value !== 'string' || !focus.selectors.includes(locator.value)
        || (locator.index !== undefined && locator.index !== 0) || args.x !== undefined || args.y !== undefined) return outside
    } else {
      // Check every endpoint of a drag or form fill, including the secondary endpoint.
      const keys = ['target', 'ref', 'uid', 'from_uid', 'to_uid', 'startTarget', 'endTarget', 'startRef', 'endRef']
      const ids = keys.filter(key => args[key] !== undefined).map(key => args[key])
      if (Array.isArray(args.fields)) for (const field of args.fields) {
        const item = record(field)
        ids.push(item.target ?? item.ref ?? item.uid)
      }
      if (ids.length === 0 || ids.some(id => typeof id !== 'string' || !focus.refs.includes(id))) return outside
    }
    if (dispatch) { cursor.focus = undefined; cursor.lastAction = exec.token }
  }
  function consumed(exec: ToolExecution): boolean {
    const cursors = exec.agent && scopes.get(exec.agent)
    return cursors?.browser?.lastAction === exec.token || cursors?.computer?.lastAction === exec.token
  }
  return { start, finish, check, consumed, revoke }
}
