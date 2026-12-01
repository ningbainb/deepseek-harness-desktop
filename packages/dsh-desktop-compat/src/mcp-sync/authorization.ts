import type { Context } from '@deepseek-ai/cordis'
import type { ToolRunContext } from '@deepseek-ai/dsh-tools'
import { routineScope } from '../personal-routines.ts'

type Agent = NonNullable<ToolRunContext['agent']>
type OwnerRegistry = {
  visibleSessions(scope: { source: string; principalId: string }): readonly { sessionId: string; createdByPrincipalId: string }[]
}
type Approval = {
  request(input: Pick<ToolRunContext, 'callId' | 'signal'> & {
    agent: Agent
    toolName: string
    reason: string
    displayReason: Record<string, string>
  }): Promise<string>
}

export function localConversationOwner(ctx: Context, agent?: Agent): Agent | undefined {
  if (!agent || agent.session.header.origin === 'subagent' || ctx.sessions.get(agent.session.id) !== agent.session) return
  const scope = routineScope(ctx, { agent })
  const registry = ctx.get('userScope' as never, false) as OwnerRegistry | undefined
  if (scope && registry?.visibleSessions(scope)
    .some(entry => entry.sessionId === agent.session.id && entry.createdByPrincipalId === scope.principalId)) return agent
}

export function requireLocalOwner(ctx: Context, exec: ToolRunContext): Agent {
  exec.signal.throwIfAborted()
  const agent = localConversationOwner(ctx, exec.agent)
  if (!agent) throw new Error('This tool requires the local owner of the current live conversation.')
  return agent
}

export async function approveOnce(ctx: Context, exec: ToolRunContext, toolName: string, en: string, zh: string) {
  const agent = requireLocalOwner(ctx, exec)
  const approval = ctx.get('approval' as never, false) as Approval | undefined
  const decision = await approval?.request({
    agent, callId: exec.callId, signal: exec.signal, toolName, reason: en, displayReason: { en, zh, 'zh-CN': zh },
  })
  if (decision !== 'allowed-once') throw new Error('The change was not approved.')
  requireLocalOwner(ctx, exec)
}
