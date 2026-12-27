import { createHash } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { LlmError, type FinishReason, type GenerateOptions, type LlmAttemptId, type StreamChunk } from '@deepseek-ai/dsh-llm'
import { deliveryUncertain, relayRejection, reportedOutput } from './relay-delivery.ts'

// The optional pi-ai adapter exposes this metadata after resolving credentials
// and immediately before inference. It does not expose the resolved key.
type HeaderRequest = Readonly<Pick<GenerateOptions<string>, 'provider' | 'model' | 'sessionId'> & { baseURL: string; purpose?: string }>
export interface PiAiEvents {
  on(name: 'llm-pi-ai/request-headers', listener: (request: HeaderRequest, headers: Headers, next: () => Headers) => Headers): void
}

interface RelayAttempt {
  credentialRevision: number
  resend: boolean
  group?: object
  endpoint?: string
  id?: LlmAttemptId
  open?: boolean
  output?: 'partial' | 'visible' | 'tool'
  blocked?: string
}

interface StepRoute {
  turn: number
  step: number
  provider: string
  model: string
  preparing?: boolean
  relay?: RelayAttempt
  summary?: SummaryWindow
}

interface SummaryWindow {
  relay: RelayAttempt
  usedRelay?: boolean
  stopped?: string
}

const routeChanged = '模型已切换，已停止旧模型的自动重试。请确认新模型后点击重试。'
const credentialChanged = '中转站凭据已更改，已停止自动重试。请确认账户后手动重试。'
const changedBeforeSend = '中转站凭据已更改，本次请求未发送。请核对账户后再试。'
const endpointChanged = '中转站地址已更改，已停止后续请求。请核对地址和本轮操作后再试。'
const partialOutput = '已收到部分中转站回复，已停止自动重试。请检查已有内容后手动重试。'
const deliveryUnknown = '无法确认中转站请求是否已处理，已停止自动重试。请核对后手动重试。'
const missingTool = '中转站声明了工具调用，但未返回完整的工具信息。请核对本轮已完成的操作。'
const unchangedContext = '会话压缩未能缩短上下文，已停止重复发送。请检查本轮结果后再试。'
const missingAnswer = '中转站已结束生成，但没有返回可显示的正文。请先核对用量，再决定是否重试。'
const summaryUnknown = '无法确认中转站摘要是否完成，已停止自动切换模型重发。请核对本轮用量后再试。'
const relayRejected = '中转站已拒绝请求，已停止自动重试。请核对账户额度和 Key 权限。'

// Keep just the strongest evidence, never a second copy of the stream.
function recordOutput(relay: Pick<RelayAttempt, 'output'>, chunk: StreamChunk): void {
  if (relay.output === 'tool') return
  const part = chunk.type === 'block-end' ? chunk.block : chunk
  if (part.type === 'tool-call') relay.output = 'tool'
  else if (relay.output === 'visible') return
  else if (part.type === 'text' || part.type === 'text-delta') {
    if (part.text.length) relay.output = /\S/u.test(part.text) ? 'visible' : 'partial'
  } else if (part.type === 'reasoning' || part.type === 'reasoning-delta') {
    if (part.text.length) relay.output = 'partial'
  } else if (part.type === 'image' || part.type === 'file') relay.output = 'visible'
  else if (part.type === 'tool-call-delta' || (part.type === 'block-start' && part.blockType === 'tool-call')
    || (part.type === 'usage' && reportedOutput(part.usage))) relay.output = 'partial'
}

function protectReply(relay: RelayAttempt, reason: FinishReason): void {
  if (relay.output && (reason.kind === 'error' || reason.kind === 'aborted' || reason.kind === 'max-tokens')) {
    relay.blocked = partialOutput
  } else if (reason.kind === 'error' && relayRejection(reason.failure)) {
    relay.blocked = relayRejected
  }
}

// SDK summaries stream outside agent/assistant-stream. A failed summary on
// the previous model may immediately fall back to the newly selected one.
async function* observeSummary(window: SummaryWindow, next: () => AsyncIterable<StreamChunk>): AsyncIterable<StreamChunk> {
  const evidence: Pick<RelayAttempt, 'output'> = {}
  let finished = false
  try {
    for await (const chunk of next()) {
      if (chunk.type === 'finish') {
        finished = true
        const reason = chunk.reason
        if (reason.kind === 'error' || reason.kind === 'aborted') {
          if (evidence.output || deliveryUncertain(reason.failure)) window.stopped = summaryUnknown
          else if (relayRejection(reason.failure)) window.stopped = relayRejected
        } else if (reason.kind !== 'stop' || evidence.output !== 'visible') window.stopped = summaryUnknown
      } else recordOutput(evidence, chunk)
      yield chunk
    }
    if (!finished) window.stopped = summaryUnknown
  } catch (error) {
    if (evidence.output || (error instanceof LlmError && deliveryUncertain(error.failure))) window.stopped = summaryUnknown
    else if (error instanceof LlmError && relayRejection(error.failure)) window.stopped = relayRejected
    throw error
  }
}

/** The SDK freezes the route per step. Never replay a failed step on a stale
 * route, or silently resubmit its input to a different provider. */
export function installModelRetryGuard(ctx: Context) {
  const routes = new WeakMap<Agent, StepRoute>()
  let credentialRevision = 0
  ctx.on('credentials/reference-updated', ref => {
    if (ref === 'PROJECT_RELAY_API_KEY') credentialRevision++
  })

  // A cold session can summarize on the last relay model even when the
  // selected model is local. Scope this state to the SDK waterfall alone.
  async function duringRecovery<T>(route: StepRoute, run: () => T): Promise<Awaited<T>> {
    route.summary = { relay: route.relay ?? { credentialRevision, resend: false } }
    try { return await run() }
    finally { delete route.summary }
  }

  function blocked(agent: Agent, route: StepRoute, relay = route.relay): string | undefined {
    const current = agent.model.current()
    if (current && (current.provider !== route.provider || current.model !== route.model)) return routeChanged
    if (relay && relay.credentialRevision !== credentialRevision) return credentialChanged
    return relay?.blocked
  }

  function beginRelay(prior: StepRoute | undefined, turn: number, step: number, resend = false): RelayAttempt {
    // The SDK can assemble a tool from deltas after visible text. Carry the
    // account and endpoint across automatic continuations of any accepted
    // output, without freezing the model or the user's next turn.
    const sameAccount = prior?.turn === turn && (prior.step === step
      || (prior.step < step && prior.relay?.output !== undefined && !prior.relay.blocked))
    const source = sameAccount ? prior.relay : undefined
    return { credentialRevision: source?.credentialRevision ?? credentialRevision, endpoint: source?.endpoint, resend,
      group: resend ? source?.group : undefined }
  }

  ctx.on('agent/pre-step', ({ agent, turn, step, modelSelection: { provider, model } }, next) => {
    const prior = routes.get(agent)
    const relay = provider === 'project-relay' ? beginRelay(prior, turn, step) : undefined
    const route = { turn, step, provider, model, relay, preparing: true }
    routes.set(agent, route)
    return duringRecovery(route, next)
  }, { prepend: true })

  ctx.on('agent/request', async ({ agent, turn, step, signal }, next) => {
    const prior = routes.get(agent)
    const resend = prior?.turn === turn && prior.step === step && !prior.preparing
    const revisionAtStart = credentialRevision
    const request = await next()
    const relay = request.provider === 'project-relay' ? beginRelay(prior, turn, step, resend) : undefined
    if (relay && (revisionAtStart !== credentialRevision || relay.credentialRevision !== credentialRevision)) {
      signal.throwIfAborted()
      throw new Error(changedBeforeSend)
    }
    // Recovery middleware can short-circuit the error waterfall. Recheck
    // before the adapter is opened even if that listener owned the retry.
    if (resend) {
      signal.throwIfAborted()
      if (request.provider !== prior.provider || request.model !== prior.model) throw new Error(routeChanged)
      const reason = blocked(agent, prior)
      if (reason) throw new Error(reason)
    }
    if (!signal.aborted) {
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
      else if (frame.chunk.type === 'finish') protectReply(relay, frame.chunk.reason)
      else recordOutput(relay, frame.chunk)
    }
  })

  ctx.on('llm/stream', (request: GenerateOptions<string>, next) => {
    if (request.purpose !== 'compaction' || request.sessionId === undefined) return next()
    const agent = ctx.get('agents', false)?.get(request.sessionId)
    const route = agent && routes.get(agent)
    if (!agent || !route?.summary) return next()
    const { summary } = route
    // A fallback provider may never use the pi-ai header hook.
    const relay = request.provider === 'project-relay'
    if (relay) summary.usedRelay = true
    if (!summary.usedRelay) return next()
    const reason = summary.stopped ?? blocked(agent, route, summary.relay)
    if (reason) throw new Error(reason)
    return relay ? observeSummary(summary, next) : next()
  }, { prepend: true })

  const transport = ctx as unknown as PiAiEvents
  transport.on('llm-pi-ai/request-headers', (request, _headers, next) => {
    const summary = request.purpose === 'compaction'
    if (request.provider !== 'project-relay' || request.sessionId === undefined || (request.purpose && !summary)) return next()
    const agent = ctx.get('agents', false)?.get(request.sessionId)
    const route = agent && routes.get(agent)
    if (!agent || !route) return next()
    const relay = summary ? route.summary?.relay : route.relay
    if (!relay || (!summary && (!relay.open || route.model !== request.model))) return next()
    // Credentials can rotate during the adapter's async resolution, after
    // agent/request. Compare the effective URL without retaining it.
    if (relay.credentialRevision !== credentialRevision) {
      if (summary) relay.blocked = changedBeforeSend
      throw new Error(changedBeforeSend)
    }
    const endpoint = createHash('sha256').update(request.baseURL).digest('hex')
    if (relay.endpoint !== undefined && relay.endpoint !== endpoint) {
      relay.blocked = endpointChanged
      throw new Error(endpointChanged)
    }
    if (relay.resend || summary) {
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
      // Reject an empty success before the loop commits a blank assistant
      // message. Genuine empty-response errors retain the provider policy.
      if (relay.open && ((reason.kind === 'tool-calls' && relay.output !== 'tool')
        || (reason.kind === 'stop' && relay.output === 'partial'))) {
        signal.throwIfAborted()
        relay.blocked = reason.kind === 'tool-calls' ? missingTool : missingAnswer
        if (reason.kind === 'stop') throw new LlmError(relay.blocked, 'INVALID_RESPONSE')
        throw new Error(relay.blocked)
      }
      protectReply(relay, reason)
      if (!relay.blocked && retryPolicy?.mode === 'normal' && reason.kind === 'error' && deliveryUncertain(reason.failure)) {
        relay.blocked = deliveryUnknown
      }
    }
    const stale = () => signal.aborted || routes.get(agent) !== route || blocked(agent, route) !== undefined
    if (stale()) return
    // The SDK can replay a response cut at a lowered output cap even if
    // summarization fails. Only an empty attempt with a replaced history can
    // benefit from this retry. Preserve ordinary context-overflow recovery.
    const cutAt = relay && reason.kind === 'max-tokens' && reason.maxTokens !== undefined
      ? agent.session.surface.replaceGeneration : undefined
    // next() includes the provider's cancellable backoff. A selection can
    // change while the countdown is visible, even inside one provider.
    const decision = await duringRecovery(route, next)
    if (decision?.kind !== 'retry') return decision
    if (stale()) return
    if (!decision.beforeResend && cutAt === undefined) return decision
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
      if (decision.beforeResend) await duringRecovery(route, () => decision.beforeResend?.())
      assertCurrent()
      if (relay && cutAt !== undefined && agent.session.surface.replaceGeneration <= cutAt) {
        relay.blocked = unchangedContext
        throw new Error(unchangedContext)
      }
    } }
  }, { prepend: true })

  // Only the open model step can own a retry. Use an opaque, local object so
  // diagnostics need no transcript, session id, model name or credential.
  return (request: GenerateOptions<string>) => {
    if (request.purpose || request.sessionId === undefined) return
    const agent = ctx.get('agents', false)?.get(request.sessionId)
    const route = agent && routes.get(agent)
    if (!route?.relay?.open || route.model !== request.model || route.provider !== request.provider) return
    return route.relay.group ??= {}
  }
}
