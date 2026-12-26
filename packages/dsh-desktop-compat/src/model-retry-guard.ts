import { createHash } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { FinishReason, GenerateOptions, LlmAttemptId, StreamChunk } from '@deepseek-ai/dsh-llm'
import { deliveryUncertain, reportedOutput } from './relay-delivery.ts'

// The optional pi-ai adapter exposes this metadata after resolving credentials
// and immediately before inference. It does not expose the resolved key.
type HeaderRequest = Readonly<Pick<GenerateOptions<string>, 'provider' | 'model' | 'sessionId' | 'purpose'> & { baseURL: string }>
interface PiAiEvents {
  on(name: 'llm-pi-ai/request-headers', listener: (request: HeaderRequest, headers: Headers, next: () => Headers) => Headers): void
}

interface RelayAttempt {
  credentialRevision: number
  resend: boolean
  endpoint?: string
  id?: LlmAttemptId
  open?: boolean
  hasOutput?: boolean
  completedTool?: boolean
  blocked?: string
}

interface StepRoute {
  turn: number
  step: number
  provider: string
  model: string
  relay?: RelayAttempt
}

const routeChanged = '模型已切换，已停止旧模型的自动重试。请确认新模型后点击重试。'
const credentialChanged = '中转站凭据已更改，已停止自动重试。请确认账户后手动重试。'
const changedBeforeSend = '中转站凭据已更改，本次请求未发送。请核对账户后再试。'
const endpointChanged = '中转站地址已更改，已停止自动重试。请确认地址后手动重试。'
const partialOutput = '已收到部分中转站回复，已停止自动重试。请检查已有内容后手动重试。'
const deliveryUnknown = '无法确认中转站请求是否已处理，已停止自动重试。请核对后手动重试。'
const missingTool = '中转站声明了工具调用，但未返回完整的工具信息。请核对本轮已完成的操作。'

function hasOutput(chunk: StreamChunk): boolean {
  switch (chunk.type) {
    case 'usage': return reportedOutput(chunk.usage)
    case 'text-delta':
    case 'reasoning-delta': return chunk.text.length > 0
    case 'tool-call-delta': return true
    case 'block-start': return chunk.blockType === 'tool-call'
    case 'block-end': return chunk.block.type === 'tool-call'
      || ((chunk.block.type === 'text' || chunk.block.type === 'reasoning') && chunk.block.text.length > 0)
    default: return false
  }
}

function recordFailure(relay: RelayAttempt, reason: FinishReason): void {
  if (relay.hasOutput && (reason.kind === 'error' || reason.kind === 'aborted')) relay.blocked = partialOutput
}

/** The SDK freezes the route per step. Never replay a failed step on a stale
 * route, or silently resubmit its input to a different provider. */
export function installModelRetryGuard(ctx: Context): void {
  const routes = new WeakMap<Agent, StepRoute>()
  let credentialRevision = 0
  ctx.on('credentials/reference-updated', ref => {
    if (ref === 'PROJECT_RELAY_API_KEY') credentialRevision++
  })

  function blocked(agent: Agent, route: StepRoute): string | undefined {
    const current = agent.model.current()
    if (current && (current.provider !== route.provider || current.model !== route.model)) return routeChanged
    if (route.relay && route.relay.credentialRevision !== credentialRevision) return credentialChanged
    return route.relay?.blocked
  }

  ctx.on('agent/request', async ({ agent, turn, step, signal }, next) => {
    const prior = routes.get(agent)
    const revisionAtStart = credentialRevision
    const request = await next()
    if (request.provider === 'project-relay' && revisionAtStart !== credentialRevision) {
      signal.throwIfAborted()
      throw new Error(changedBeforeSend)
    }
    // Recovery middleware can short-circuit the error waterfall. Recheck
    // before the adapter is opened even if that listener owned the retry.
    const resend = prior?.turn === turn && prior.step === step
    if (resend) {
      signal.throwIfAborted()
      if (request.provider !== prior.provider || request.model !== prior.model) throw new Error(routeChanged)
      const reason = blocked(agent, prior)
      if (reason) throw new Error(reason)
    }
    if (!signal.aborted) {
      const relay = request.provider === 'project-relay'
        ? { credentialRevision, resend, endpoint: resend ? prior.relay?.endpoint : undefined }
        : undefined
      routes.set(agent, { turn, step, provider: request.provider, model: request.model, relay })
    }
    return request
  }, { prepend: true })

  ctx.on('agent/assistant-stream', ({ agent, frame }) => {
    const route = routes.get(agent)
    const relay = route?.relay
    if (!relay) return
    if (frame.type === 'start') {
      if (frame.turn !== route.turn || frame.step !== route.step) return
      relay.id = frame.attemptId
      relay.open = true
    } else if (relay.open && frame.attemptId === relay.id) {
      // Failed streams close before request-finish. Mark the terminal chunk
      // too, in case another recovery listener bypasses that waterfall.
      if (frame.type === 'end') relay.open = false
      else if (frame.chunk.type === 'finish') recordFailure(relay, frame.chunk.reason)
      else {
        if (frame.chunk.type === 'block-end' && frame.chunk.block.type === 'tool-call') relay.completedTool = true
        relay.hasOutput ||= hasOutput(frame.chunk)
      }
    }
  })

  const transport = ctx as unknown as PiAiEvents
  transport.on('llm-pi-ai/request-headers', (request, _headers, next) => {
    if (request.provider !== 'project-relay' || request.purpose !== undefined || request.sessionId === undefined) return next()
    const agent = ctx.get('agents', false)?.get(request.sessionId)
    const route = agent && routes.get(agent)
    if (!agent || !route?.relay?.open || route.model !== request.model) return next()
    const relay = route.relay
    // Credentials can rotate during the adapter's async resolution, after
    // agent/request. Compare the effective URL without retaining it.
    if (relay.credentialRevision !== credentialRevision) throw new Error(changedBeforeSend)
    const endpoint = createHash('sha256').update(request.baseURL).digest('hex')
    if (relay.resend) {
      if (relay.endpoint !== undefined && relay.endpoint !== endpoint) relay.blocked = endpointChanged
      const reason = blocked(agent, route)
      if (reason) throw new Error(reason)
    }
    relay.endpoint ??= endpoint
    return next()
  })

  ctx.on('agent/request-finish', async ({ agent, turn, step, attemptId, config, reason, retryPolicy, signal }, next) => {
    const route = routes.get(agent)
    if (!route || route.turn !== turn || route.step !== step) return next()
    // A retry can now discard even a successful attempt. Only the exact
    // captured provider/model may participate in the retry waterfall.
    if (route.provider !== config.provider || route.model !== config.model) return
    const relay = route.relay
    if (relay) {
      if (relay.id !== undefined && relay.id !== attemptId) return
      // No completed tool block means the SDK would otherwise treat an
      // incomplete tool finish as a successful message with no work left.
      if (relay.open && reason.kind === 'tool-calls' && !relay.completedTool) {
        signal.throwIfAborted()
        relay.blocked = missingTool
        throw new Error(missingTool)
      }
      recordFailure(relay, reason)
      if (!relay.blocked && retryPolicy?.mode === 'normal' && reason.kind === 'error' && deliveryUncertain(reason.failure)) {
        relay.blocked = deliveryUnknown
      }
    }
    const stale = () => signal.aborted || routes.get(agent) !== route || blocked(agent, route) !== undefined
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
      if (routes.get(agent) !== route) throw new Error(routeChanged)
      const reason = blocked(agent, route)
      if (reason) throw new Error(reason)
    }
    return { ...decision, beforeResend: async () => {
      assertCurrent()
      await decision.beforeResend?.()
      assertCurrent()
    } }
  }, { prepend: true })
}
