import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { ScopeKey } from '@deepseek-ai/dsh-scope'
import { SessionId } from '@deepseek-ai/dsh-session'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import { NativeToolRegistry } from '@deepseek-ai/dsh-tools/pipeline'

/**
 * RC1 reads included definitions at each model step and again at dispatch.
 * Consent and the local principal can change within the lifetime of an Agent.
 * Keep the definitions stable, but never cache a decision across those reads.
 */
export function includeConversationTools(
  ctx: Context, definitions: readonly ToolDefinition[], eligible: (agent: Agent) => boolean,
): () => void {
  const entries = new NativeToolRegistry()
  for (const tool of definitions) entries.register(tool)
  function visible(scope?: ScopeKey) {
    // An unscoped inventory is required for the SDK's collision and restriction
    // checks. Each tool separately requires an authorized Agent to execute.
    if (!scope) return true
    if (!('id' in scope) || typeof scope.id !== 'string') return false
    const agent = ctx.get('agents', false)?.get(SessionId(scope.id))
    return agent === scope && eligible(agent)
  }
  return ctx.tools.include({
    get(name, scope) {
      const tool = entries.get(name)
      return tool && visible(scope) ? tool : undefined
    },
    getAll: scope => visible(scope) ? entries.getAll() : [],
  })
}
