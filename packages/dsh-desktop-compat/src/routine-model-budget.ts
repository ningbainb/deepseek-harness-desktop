import { createHash, randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { isAgentLoopRequest, type FinishReason, type LlmFailure, type StreamChunk, type TokenUsage, type UserMessage } from '@deepseek-ai/dsh-llm'
import {
  PERSONAL_ROUTINE_REQUEST_ALLOWANCE_EXHAUSTED,
  PERSONAL_ROUTINE_REQUEST_ALLOWANCE_UNAVAILABLE,
  type RoutineModelBudget,
  type RoutineModelBudgetSource,
  type RoutineModelRequestSettlement,
} from './task-scheduler-contract.ts'
import type { RequestTariffSource, TaskRunModelMeter, TaskRunModelSource } from './task-run-model-meter.ts'

export type TrackRoutineModelBudget = (owner: string, sessionId: string, executionKey: string) => (() => void) | undefined

interface TrackedRoutine {
  owner: string
  executionKey: string
  nextAttempt: number
}

type RequestOutcome = RoutineModelRequestSettlement['outcome']

const cancelled: LlmFailure = { code: 'ABORTED', message: 'Personal routine model request was cancelled.' }
const unavailable: LlmFailure = {
  code: PERSONAL_ROUTINE_REQUEST_ALLOWANCE_UNAVAILABLE,
  message: 'Personal routine model request accounting is unavailable.',
}
const exhausted: LlmFailure = {
  code: PERSONAL_ROUTINE_REQUEST_ALLOWANCE_EXHAUSTED,
  message: 'Personal routine model request allowance is exhausted.',
}

export function isRoutineModelBudgetFailure(code: string): boolean {
  return code === exhausted.code || code === unavailable.code
}

export interface InterruptedRoutineAdmission {
  id: string
  sessionId: string
  startedAt: number
}

/**
 * Reconcile interrupted routine admissions (settled_at IS NULL after crash/restart)
 * against durable session events so unfinished rows settle cleanly with any
 * recorded usage instead of staying permanently unsettled.
 */
export async function reconcileInterruptedRoutineAdmissions(
  admissions: readonly InterruptedRoutineAdmission[],
  budget: Pick<RoutineModelBudget, 'settle'>,
  readSessionUsage: (sessionId: string) => Promise<{ outcome: RequestOutcome; usage?: TokenUsage } | undefined>,
): Promise<number> {
  let settledCount = 0
  for (const row of admissions) {
    try {
      const observed = await readSessionUsage(row.sessionId)
      await budget.settle({
        id: row.id,
        outcome: observed?.outcome ?? 'cancelled',
        ...(observed?.usage === undefined ? {} : { usage: observed.usage }),
      })
      settledCount += 1
    } catch {
      // Leave row for the next recovery pass if storage is temporarily unavailable.
    }
  }
  return settledCount
}

function finishDenied(failure: LlmFailure, signal?: AbortSignal): StreamChunk {
  return { type: 'finish', reason: signal?.aborted
    ? { kind: 'aborted', failure: cancelled }
    : { kind: 'error', failure } }
}

function finishOutcome(reason: FinishReason, signal?: AbortSignal): RequestOutcome {
  if (signal?.aborted || reason.kind === 'aborted') return 'cancelled'
  if (reason.kind === 'error') return 'failed'
  return reason.kind === 'max-tokens' ? 'truncated' : 'completed'
}

async function* observeModelStream(
  next: () => AsyncIterable<StreamChunk>,
  signal: AbortSignal | undefined,
  settle: (outcome: RequestOutcome, usage: TokenUsage | undefined) => Promise<void>,
  snapshotUsage: (usage: TokenUsage) => TokenUsage | undefined = usage => ({ ...usage }),
): AsyncIterable<StreamChunk> {
  let usage: TokenUsage | undefined
  let settled = false
  const settleOnce = async (outcome: RequestOutcome) => {
    if (settled) return
    settled = true
    await settle(outcome, usage)
  }
  let unfinished: RequestOutcome = 'cancelled'
  try {
    for await (const chunk of next()) {
      // SDK usage chunks are snapshots of the counters for this request.
      if (chunk.type === 'usage') usage = snapshotUsage(chunk.usage) ?? usage
      if (chunk.type === 'finish') await settleOnce(finishOutcome(chunk.reason, signal))
      yield chunk
    }
    unfinished = 'failed'
  } catch (error) {
    unfinished = 'failed'
    throw error
  } finally {
    await settleOnce(signal?.aborted ? 'cancelled' : unfinished)
  }
}

/** Reserve one durable allowance slot before the official SDK dispatches a tracked routine request. */
export function installRoutineModelBudgetGate(ctx: Context, resolve: RoutineModelBudgetSource): TrackRoutineModelBudget {
  const sessions = new Map<string, TrackedRoutine>()
  const readBudget = (owner: string) => {
    try { return resolve(owner) } catch { return undefined }
  }

  // Prepending policy middleware may reject or redispatch a projection. Only
  // the stream that reaches this position reserves an attempt.
  ctx.on('llm/stream', async function* (request, next) {
    const { sessionId, signal, provider, model } = request
    const tracked = sessionId === undefined ? undefined : sessions.get(sessionId)
    if (sessionId === undefined || tracked === undefined) {
      yield* next()
      return
    }
    if (signal?.aborted) {
      yield finishDenied(unavailable, signal)
      return
    }

    // A crash can commit admission before the session journal records the
    // submission. Recreating the initial attempt must find the same entry.
    const { owner, executionKey } = tracked
    const id = createHash('sha256').update(JSON.stringify([executionKey, sessionId, tracked.nextAttempt++])).digest('hex')
    const budget = readBudget(owner)
    let admission: Awaited<ReturnType<RoutineModelBudget['admit']>> = 'unavailable'
    try {
      if (budget !== undefined) admission = await budget.admit({ id, executionKey, sessionId, provider, model })
    } catch {
      // Fail closed if a durable admission cannot be confirmed.
    }
    if (admission !== 'admitted' || budget === undefined) {
      yield finishDenied(admission === 'exhausted' ? exhausted : unavailable, signal)
      return
    }

    const settle = async (outcome: RequestOutcome, usage?: TokenUsage) => {
      try {
        await budget.settle({ id, outcome, ...(usage === undefined ? {} : { usage }) })
      } catch {
        // The durable admission stays counted with unknown usage.
        ctx.logger?.warn?.('dsh-desktop-compat: personal routine model request settlement unavailable')
      }
    }
    // The owner can change while the allowance transaction is in flight.
    if (signal?.aborted || sessions.get(sessionId) !== tracked || readBudget(owner) === undefined) {
      await settle('cancelled')
      yield finishDenied(unavailable, signal)
      return
    }
    yield* observeModelStream(next, signal, settle)
  }, { global: true })

  return (owner, sessionId, executionKey) => {
    if (sessions.has(sessionId) || readBudget(owner) === undefined) return undefined
    const tracked: TrackedRoutine = { owner, executionKey, nextAttempt: 0 }
    sessions.set(sessionId, tracked)
    return () => {
      if (sessions.get(sessionId) === tracked) sessions.delete(sessionId)
    }
  }
}

interface TaskRunTurn {
  agent: Agent
  turn: number
  signal: AbortSignal
  rpcId: string
  messageId: UserMessage['id']
  meter: TaskRunModelMeter
}

function localUserRpcId(source: UserMessage['source'] | undefined): string | undefined {
  if (source?.kind !== 'user' || ('principal' in source && source.principal !== undefined)) return undefined
  return 'rpcId' in source && typeof source.rpcId === 'string' && source.rpcId.length > 0 ? source.rpcId : undefined
}

function isTokenCount(counter: unknown): counter is number {
  return typeof counter === 'number' && Number.isSafeInteger(counter) && counter >= 0
}

function taskUsageSnapshot(usage: TokenUsage): TokenUsage | undefined {
  if (typeof usage !== 'object' || usage === null) return undefined
  const { inputTokens, outputTokens, totalTokens, cacheReadTokens, cacheWriteTokens, reasoningTokens } = usage
  const counters = [inputTokens, outputTokens, totalTokens, cacheReadTokens, cacheWriteTokens, reasoningTokens]
  if (!isTokenCount(inputTokens) || !isTokenCount(outputTokens)
    || counters.some(counter => counter !== undefined && !isTokenCount(counter))) return undefined
  // An adapter can emit initialized zeroes without receiving a provider meter.
  if (!counters.some(counter => counter !== undefined && counter > 0)) return undefined
  return {
    inputTokens, outputTokens,
    ...(totalTokens === undefined ? {} : { totalTokens }),
    ...(cacheReadTokens === undefined ? {} : { cacheReadTokens }),
    ...(cacheWriteTokens === undefined ? {} : { cacheWriteTokens }),
    ...(reasoningTokens === undefined ? {} : { reasoningTokens }),
  }
}

/** Observe the provider attempts belonging to a persisted Task Board execution's first direct turn. */
export function installTaskRunModelMetering(ctx: Context, resolve: TaskRunModelSource, tariffForRequest?: RequestTariffSource): void {
  const turns = new WeakMap<Agent['session'], TaskRunTurn>()

  ctx.on('agent/pre-step', async ({ agent, messages, turn, step, signal }, next) => {
    const decision = await next()
    const { session } = agent
    if (decision.kind !== 'enter' || signal.aborted) {
      turns.delete(session)
      return decision
    }
    const admittedUsers = decision.messages.filter(message => message.source.kind === 'user')
    const bound = turns.get(session)
    if (bound?.agent === agent && bound.turn === turn && bound.signal === signal) {
      // A steer introduces a separate user input even within the same SDK turn.
      if (admittedUsers.length > 0) turns.delete(session)
      return decision
    }
    turns.delete(session)
    const { origin, parentSession, isSeeded, delegationDepth } = session.header
    if (step !== 1 || origin !== undefined || parentSession !== undefined || isSeeded || (delegationDepth ?? 0) !== 0
      || ctx.agents.get(agent.id) !== agent || admittedUsers.length !== 1) return decision

    const input = admittedUsers[0]!
    const rpcId = localUserRpcId(input.source)
    const [content] = input.content
    if (rpcId === undefined || !input.id || input.content.length !== 1 || content?.type !== 'text') return decision
    const claimed = messages.filter(message => message.id === input.id && message.source.kind === 'user')
    const [original] = claimed
    const [originalContent] = original?.content ?? []
    if (claimed.length !== 1 || localUserRpcId(original?.source) !== rpcId || original?.content.length !== 1
      || originalContent?.type !== 'text' || originalContent.text !== content.text) return decision

    try {
      const meter = resolve({ sessionId: session.id, rpcId, messageId: input.id, prompt: content.text })
      if (meter !== undefined) turns.set(session, { agent, turn, signal, rpcId, messageId: input.id, meter })
    } catch {
      // Foreground runs can proceed when metering storage is unavailable.
    }
    return decision
  }, { prepend: true })

  ctx.on('session/event', (session, event) => {
    if (event.type === 'turn/end' && turns.get(session)?.turn === event.data.turn) turns.delete(session)
  })

  // Appended middleware observes the final provider route after outbound policy.
  ctx.on('llm/stream', async function* (request, next) {
    const { sessionId, signal, purpose, provider, model } = request
    const agent = sessionId === undefined ? undefined : ctx.agents.get(sessionId)
    const bound = agent && turns.get(agent.session)
    if (purpose !== undefined || signal === undefined || signal.aborted || bound?.agent !== agent || bound?.signal !== signal) {
      yield* next()
      return
    }
    // Outbound policy can redispatch a detached copy and preserve the original
    // admitted message identity. Avoid treating an unrelated one-shot as a turn.
    if (!isAgentLoopRequest(request) && !request.messages.some(message => message.role === 'user'
      && message.id === bound.messageId && localUserRpcId(message.source) === bound.rpcId)) {
      yield* next()
      return
    }
    const { meter } = bound
    const id = randomUUID()
    let tariff: unknown
    try {
      tariff = tariffForRequest?.(provider, model)
    } catch {
      // Unavailable pricing still permits counting requests and usage.
    }
    let admitted = false
    try {
      admitted = await meter.admit({ id, provider, model, ...(tariff === undefined ? {} : { tariff }) })
    } catch {
      // The foreground SDK owns dispatch even when accounting cannot record it.
    }
    if (!admitted) {
      yield* next()
      return
    }
    yield* observeModelStream(next, signal, async (outcome, usage) => {
      try {
        await meter.settle({ id, outcome, ...(usage === undefined ? {} : { usage }) })
      } catch {
        ctx.logger?.warn?.('dsh-desktop-compat: Task Board model request settlement unavailable')
      }
    }, taskUsageSnapshot)
  }, { global: true })
}
