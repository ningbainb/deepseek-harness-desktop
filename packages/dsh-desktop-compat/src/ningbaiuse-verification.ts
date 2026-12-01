import type { ToolExecution, ToolExecutionToken } from '@deepseek-ai/dsh-tools'
import { hasNativeNotice } from './ningbaiuse-observation.ts'
import { verifiedWindowText } from './ningbaiuse-window.ts'

// Only an explicitly quoted, literal postcondition can replace a complete verification read.
const postcondition = /(?:\b(?:then|and)\s+(?:verify|confirm)(?:\s+that)?(?:\s+(?:the\s+)?(?:status|text|message)(?:\s+(?:reads|says|is))?)?\s*|(?:然后|并|再)(?:确认|验证)(?:是否)?(?:显示|出现|可见)?\s*)(?:"([^"\r\n]{1,120})"|“([^”\r\n]{1,120})”|「([^」\r\n]{1,120})」)(?:\s+(?:is\s+visible|appears)|可见)?[.!。！]?\s*$/iu
const playwright = 'mcp__playwright-mcp__'
const windows = ['cua_driver_native__', 'mcp__cua-driver-mcp__']
const webRow = /^\s*-\s+(?:paragraph|status|text|generic|heading)(?:\s+\[[^\]\r\n]+\])*(?::\s*(.+?)|\s+"([^"]+)"(?:\s+\[[^\]\r\n]+\])*)\s*$/u
const windowRow = /^\s*-\s+(?:\[\d+\]\s+)?(?:Text|StaticText|Label|Status|StatusBar)\s+"([^"]+)"(?:\s+\[[^\r\n]*\])?\s*$/u

type Check = {
  owner: ToolExecution['agent']; expected: string; observation: string; token: ToolExecutionToken
  phase: 'action' | 'ready' | 'reading'; expires: number
  window?: { id: unknown; pid: unknown; previous: unknown }
}

function statusLine(text: string, matches: (label: string) => boolean, pattern: RegExp, start: number): boolean {
  // Inspect whole accessible rows, without splitting a large native tree into an array.
  let fenced = false
  for (let i = start; i < text.length;) {
    const newline = text.indexOf('\n', i)
    const end = newline === -1 ? text.length : newline
    const line = text.slice(i, end).trimEnd()
    if (line.startsWith('### ')) break
    if (line.startsWith('```')) {
      if (fenced || i !== start || !/^```(?:yaml|yml)?$/u.test(line)) break
      fenced = true
    }
    if (line.length <= 1024) {
      const match = pattern.exec(line)
      const label = match?.[1] ?? match?.[2]
      if (label !== undefined && matches(label)) return true
    }
    i = end + 1
  }
  return false
}

export function requestedStatus(goal: string): string | undefined {
  const match = postcondition.exec(goal)
  const expected = match?.[1] ?? match?.[2] ?? match?.[3]
  return expected?.trim() ? expected : undefined
}

export function nativeStatusMatches(text: string, window: boolean, matches: (label: string) => boolean): boolean {
  const section = window ? /^window_id=[^\r\n]+\r?\nsnapshot_id=s[\da-f]{8}\r?\n/u.exec(text)
    : /^### Snapshot\r?\n/mu.exec(text)
  return !!section && statusLine(text, matches, window ? windowRow : webRow, section.index + section[0].length)
}

/** Bind one explicit status check to the final result of one admitted action and the next native read. */
export function nativeStatusChecks() {
  const pending = new WeakMap<object, Check>()
  function arm(exec: ToolExecution, goal?: string) {
    if (!exec.agent || !goal) return
    const expected = requestedStatus(goal)
    if (!expected) return
    const prefix = windows.find(prefix => exec.name.startsWith(prefix))
    if (!prefix && !exec.name.startsWith(playwright)) return
    const args = exec.arguments as Record<string, unknown>
    pending.set(exec.agent.session, { owner: exec.agent, expected, phase: 'action', token: exec.token,
      expires: Date.now() + 60_000, observation: prefix ? prefix + 'get_window_state' : playwright + 'browser_snapshot',
      window: prefix ? { id: args.window_id, pid: args.pid, previous: args.snapshot_id } : undefined })
  }
  function start(exec: ToolExecution) {
    if (!exec.agent) return
    const check = pending.get(exec.agent.session)
    if (!check) return
    if (check.phase !== 'ready' || check.owner !== exec.agent || check.observation !== exec.name || Date.now() >= check.expires) {
      pending.delete(exec.agent.session)
      return
    }
    check.phase = 'reading'
    check.token = exec.token
  }
  function finish(exec: ToolExecution, failed: boolean) {
    if (!exec.agent) return
    const check = pending.get(exec.agent.session)
    if (!check || check.token !== exec.token) return
    if (check.phase === 'action' && !failed && !exec.signal.aborted) check.phase = 'ready'
    else pending.delete(exec.agent.session)
  }
  function read(exec: ToolExecution, text: string, value: unknown): string | undefined {
    if (!exec.agent) return
    const check = pending.get(exec.agent.session)
    if (!check || check.phase !== 'reading' || check.token !== exec.token) return
    pending.delete(exec.agent.session)
    if (Date.now() >= check.expires || text.length > 2_000_000 || hasNativeNotice(text)) return
    if (check.window) {
      const native = verifiedWindowText(text, value)
      if (!native) return
      const header = /^window_id=(\d+) pid=(\d+) elements=\d+\r?\nsnapshot_id=(s[\da-f]{8})\b/u.exec(native)
      if (!header || header[1] !== String(check.window.id) || header[2] !== String(check.window.pid)
        || header[3] === check.window.previous) return
      return statusResult(nativeStatusMatches(native, true, label => label === check.expected), check.expected)
    }
    const heading = /^### Snapshot\r?\n/gmu.exec(text)
    if (heading) return statusResult(nativeStatusMatches(text, false, label => label === check.expected), check.expected)
  }
  return { arm, start, finish, read, clear: (session: object) => pending.delete(session) }
}

function statusResult(visible: boolean, expected: string): string {
  return visible ? 'Visible status: ' + expected : 'Requested status was not observed in this snapshot. Read again for the full view.'
}
