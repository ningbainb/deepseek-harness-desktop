import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { ToolCompositionError, ToolRegistryUnavailableError, type ToolDefinition, type ToolExecution } from '@deepseek-ai/dsh-tools'
import { AgentToolRegistry } from '@deepseek-ai/dsh-tools/pipeline'

// Keep replay, the synthetic Host and focused fixtures on the same SDK classes.
export { NativeToolRegistry, ToolStep } from '@deepseek-ai/dsh-tools/pipeline'
export type { ToolRunContext } from '@deepseek-ai/dsh-tools'

/** Read the Agent's root outside registry callbacks. A PTC root exposes only its program entry. */
export function rootTools(ctx: Context, agent: Agent): readonly ToolDefinition[] {
  try {
    return ctx.tools.getAll(agent)
  } catch (error) {
    // tools/change also fires while a root is being withdrawn or replaced.
    if (error instanceof ToolRegistryUnavailableError || error instanceof ToolCompositionError) return []
    throw error
  }
}

/** A live entry must be the exact one the model saw, including after a provider remount. */
export function admittedTools(ctx: Context, exec: ToolExecution): readonly ToolDefinition[] {
  const { agent, toolStep } = exec
  if (!agent || exec.parent || exec.signal.aborted || (toolStep && toolStep.agent !== agent)) return []
  const live = rootTools(ctx, agent)
  return toolStep ? live.filter(tool => toolStep.declares(tool)) : live
}

/** Scope a helper to exact Agents, retaining the root's own restrictions on both it and the native tools. */
export function registerAgentTool(ctx: Context, tool: ToolDefinition, eligible: (agent: Agent) => boolean) {
  const entries = new AgentToolRegistry()
  entries.register(tool)
  ctx.tools.include(entries)
  const sessions = new Map<Agent['session'], Set<Agent>>()

  function update(agent: Agent) {
    const enabled = eligible(agent)
    if (enabled !== !!entries.get(tool.name, agent)) entries.set(agent, enabled ? [tool.name] : [])
  }
  function track(agent: Agent) {
    let owners = sessions.get(agent.session)
    if (!owners) sessions.set(agent.session, owners = new Set())
    owners.add(agent)
    update(agent)
  }
  function refresh(session: Agent['session']) {
    sessions.get(session)?.forEach(update)
  }
  function refreshAll() {
    for (const owners of sessions.values()) owners.forEach(update)
  }

  ctx.on('agent/created', ({ agent, signal }) => {
    if (!signal?.aborted) track(agent)
    return undefined
  })
  ctx.on('agent/disposed', ({ agent }) => {
    const owners = sessions.get(agent.session)
    owners?.delete(agent)
    if (!owners?.size) sessions.delete(agent.session)
    entries.set(agent, [])
  })
  ctx.on('tools/change', refreshAll)
  for (const agent of ctx.get('agents')?.list() ?? []) track(agent)
  return { refresh, refreshAll }
}
