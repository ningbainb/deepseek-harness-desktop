import { createHash } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import type { FinishReason, LlmFailure, StreamChunk, TokenUsage } from '@deepseek-ai/dsh-llm'
import {
  PERSONAL_ROUTINE_REQUEST_ALLOWANCE_EXHAUSTED,
  PERSONAL_ROUTINE_REQUEST_ALLOWANCE_UNAVAILABLE,
  type RoutineModelBudget,
  type RoutineModelBudgetSource,
  type RoutineModelRequestSettlement,
} from './task-scheduler-contract.ts'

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

    let usage: TokenUsage | undefined
    let settled = false
    const settle = async (outcome: RequestOutcome) => {
      if (settled) return
      settled = true
      try {
        await budget.settle({ id, outcome, ...(usage === undefined ? {} : { usage }) })
      } catch {
        // The durable admission stays counted with unknown usage.
        ctx.logger?.warn?.('dsh-desktop-compat: personal routine model request settlement unavailable')
      }
    }
    let unfinished: RequestOutcome = 'cancelled'
    try {
      if (signal?.aborted || sessions.get(sessionId) !== tracked) {
        await settle('cancelled')
        yield finishDenied(unavailable, signal)
        return
      }
      for await (const chunk of next()) {
        // Usage chunks are snapshots of the SDK counters for this request.
        if (chunk.type === 'usage') usage = { ...chunk.usage }
        if (chunk.type === 'finish') await settle(finishOutcome(chunk.reason, signal))
        yield chunk
      }
      unfinished = 'failed'
    } catch (error) {
      unfinished = 'failed'
      throw error
    } finally {
      await settle(signal?.aborted ? 'cancelled' : unfinished)
    }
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
