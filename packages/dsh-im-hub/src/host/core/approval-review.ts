import type { ApprovalRequestLike } from '../../core/host-types.ts'

// Only closed sets of values can be forwarded without exposing arbitrary
// filenames, arguments, credential strings or injected channel markup.
const shellTools = new Set(['bash', 'shell', 'run_command'])
const commands = /^(?:pwd|ls|git status(?: --short)?|git diff --stat|(?:npm|pnpm|yarn|bun) (?:test|run (?:test|build|lint|typecheck)))$/u
const noArgumentTools = new Set(['pwd', 'list_skills', 'list_tools'])

function publicArguments(toolName: string, raw: unknown): string | undefined {
  if (typeof raw !== 'string' || raw.length > 400) return
  if (noArgumentTools.has(toolName) && /^[ \t\r\n]*\{[ \t\r\n]*\}[ \t\r\n]*$/u.test(raw)) return '{}'
  const command = /^[ \t\r\n]*\{[ \t\r\n]*"command"[ \t\r\n]*:[ \t\r\n]*"([^"\\]*)"[ \t\r\n]*\}[ \t\r\n]*$/u.exec(raw)?.[1]
  if (shellTools.has(toolName) && command && commands.test(command)) return JSON.stringify({ command })
}

export function inspectApproval(request: ApprovalRequestLike): { auditId?: string; preview?: string } {
  if (!request.callId || !request.toolName) return {}
  const session = request.agent.session
  if (!session || (session.seq ?? 0) > 10000) return {}
  let events: ReturnType<NonNullable<typeof session.snapshotEvents>> | undefined
  try { events = session.snapshotEvents?.() } catch { return {} }
  if (!events || events.length > 10000) return {}
  const asks = new Set<string>()
  let calls = 0
  let args: unknown
  for (const event of events) {
    const data = event.data as Record<string, unknown> | undefined
    if (!data) continue
    if (event.type === 'approval/decided' && typeof data.id === 'string') {
      asks.delete(data.id)
    } else if (data.callId === request.callId) {
      if (event.type === 'tool/call') {
        calls++
        if (data.name === request.toolName) args = data.arguments
      } else if (event.type === 'approval/asked' && data.toolName === request.toolName && typeof data.id === 'string') {
        asks.add(data.id)
      }
    }
  }
  if (asks.size !== 1) return {}
  const [auditId] = asks
  const preview = calls === 1 && !request.reason && !request.displayReason ? publicArguments(request.toolName, args) : undefined
  return { auditId, preview }
}
