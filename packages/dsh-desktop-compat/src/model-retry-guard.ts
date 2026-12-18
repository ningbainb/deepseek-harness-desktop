import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'

interface StepRoute {
  turn: number
  step: number
  provider: string
  model: string
}

function changed(agent: Agent, route: StepRoute): boolean {
  const current = agent.model.current()
  return current != null && (current.provider !== route.provider || current.model !== route.model)
}

/** RC2 freezes the route per step. Never replay a failed step on a stale
 * route, or silently resubmit its input to a different provider. */
export function installModelRetryGuard(ctx: Context): void {
  const routes = new WeakMap<Agent, StepRoute>()
  ctx.on('agent/request', async ({ agent, turn, step, signal }, next) => {
    const prior = routes.get(agent)
    const request = await next()
    // Recovery middleware can short-circuit the error waterfall. Recheck
    // before the adapter is opened even if that listener owned the retry.
    if (prior?.turn === turn && prior.step === step && changed(agent, prior)) {
      throw new Error('模型已切换，已停止旧模型的自动重试。请确认新模型后点击重试。')
    }
    if (!signal.aborted) routes.set(agent, { turn, step, provider: request.provider, model: request.model })
    return request
  }, { prepend: true })

  ctx.on('agent/request-error', async ({ agent, turn, step, provider, signal }, next) => {
    const route = routes.get(agent)
    if (!route || route.turn !== turn || route.step !== step || route.provider !== provider) return next()
    const stale = () => signal.aborted || routes.get(agent) !== route || changed(agent, route)
    if (stale()) return
    // next() includes the provider's cancellable backoff. A selection can
    // change while the countdown is visible, even inside one provider.
    const decision = await next()
    return decision?.kind === 'retry' && stale() ? undefined : decision
  }, { prepend: true })
}
