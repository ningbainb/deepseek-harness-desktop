import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'

interface StepRoute {
  turn: number
  step: number
  provider: string
  model: string
}

const routeChanged = '模型已切换，已停止旧模型的自动重试。请确认新模型后点击重试。'

function changed(agent: Agent, route: StepRoute): boolean {
  const current = agent.model.current()
  return current != null && (current.provider !== route.provider || current.model !== route.model)
}

/** The SDK freezes the route per step. Never replay a failed step on a stale
 * route, or silently resubmit its input to a different provider. */
export function installModelRetryGuard(ctx: Context): void {
  const routes = new WeakMap<Agent, StepRoute>()
  ctx.on('agent/request', async ({ agent, turn, step, signal }, next) => {
    const prior = routes.get(agent)
    const request = await next()
    // Recovery middleware can short-circuit the error waterfall. Recheck
    // before the adapter is opened even if that listener owned the retry.
    if (prior?.turn === turn && prior.step === step && (changed(agent, prior)
      || request.provider !== prior.provider || request.model !== prior.model)) {
      throw new Error(routeChanged)
    }
    if (!signal.aborted) routes.set(agent, { turn, step, provider: request.provider, model: request.model })
    return request
  }, { prepend: true })

  ctx.on('agent/request-finish', async ({ agent, turn, step, config, signal }, next) => {
    const route = routes.get(agent)
    if (!route || route.turn !== turn || route.step !== step) return next()
    // A retry can now discard even a successful attempt. Only the exact
    // captured provider/model may participate in the retry waterfall.
    if (route.provider !== config.provider || route.model !== config.model) return
    const stale = () => signal.aborted || routes.get(agent) !== route || changed(agent, route)
    if (stale()) return
    // next() includes the provider's cancellable backoff. A selection can
    // change while the countdown is visible, even inside one provider.
    const decision = await next()
    if (decision?.kind !== 'retry') return decision
    if (stale()) return
    if (!decision.beforeResend) return decision
    // In 0.4 the loop may compact or otherwise prepare a replay after the
    // waterfall has returned. Do not carry that work across a route change.
    const assertCurrent = () => {
      signal.throwIfAborted()
      if (stale()) throw new Error(routeChanged)
    }
    return { ...decision, beforeResend: async () => {
      assertCurrent()
      await decision.beforeResend?.()
      assertCurrent()
    } }
  }, { prepend: true })
}
