import { createHash } from 'node:crypto'
import type { DeliveryEvidence } from '../core/delivery.ts'
import type { RunFeedbackSource } from './run-feedback-source.ts'

/** Minimal read-only face of the optional SDK sessionQuery service. */
interface TurnStep { turn: number; step: number }
type DeliveryEvent = { seq: number; time: number } & (
  | { type: 'turn/start'; data: { turn: number } }
  | { type: 'turn/end'; data: { turn: number; reason: { kind: string } } }
  | { type: 'step/start' | 'step/end'; data: TurnStep }
  | { type: 'user/message'; surfaceOp: string; data: {
      source: { kind: string; rpcId?: string; principal?: unknown }; content: { type: string; text: string }[]
    } }
  | { type: 'tool/result'; data: TurnStep & { message: { isError?: boolean }; error?: unknown } }
  | { type: 'assistant/message'; data: TurnStep & {
      interrupted?: boolean; message: { content: { type: string; text?: string }[] }
    } }
)

export interface DeliveryHistory {
  readEvent(request: { sessionId: string; seq: number; before: number; after: number }, signal?: AbortSignal): Promise<{
    session: { id: string; isSeeded: boolean; parentSession?: string; origin?: string; delegationDepth?: number }
    inheritedEventCount: number
    events: DeliveryEvent[]
  }>
}

const hash = (text: string) => createHash('sha256').update(text).digest('hex')

/**
 * Only read the first completed turn after the saved cursor. A later chat
 * reply, a partial output or an interrupted tool step cannot satisfy the run.
 * No transcript, tool data, reasoning or file content enters the review.
 */
export async function readDeliveryEvidence(
  history: DeliveryHistory, source: RunFeedbackSource, allowed: () => boolean, signal: AbortSignal,
): Promise<DeliveryEvidence | undefined> {
  const { sessionId, promptDigest, afterSeq, startedAt, finishedAt } = source
  if (afterSeq === undefined || !promptDigest || !Number.isSafeInteger(afterSeq) || afterSeq < -1) return
  let seq = afterSeq + 1
  let turn: number | undefined
  let step = 0
  let open = false
  let prompt: string | undefined
  let answer = ''
  let tools = 0
  let errors = 0
  for (let page = 0; page < 4 && allowed() && !signal.aborted; page++) {
    const { session, events, inheritedEventCount } = await history.readEvent({ sessionId, seq, before: 0, after: 50 }, signal)
    if (signal.aborted || !allowed() || session.id !== sessionId || session.isSeeded !== false || inheritedEventCount !== 0
      || session.parentSession !== undefined || session.origin !== undefined || (session.delegationDepth ?? 0) !== 0
      || events.length > 51) return
    for (const event of events) {
      if (event.seq !== seq++ || !Number.isSafeInteger(event.time) || event.time > finishedAt) return
      if (turn !== undefined && event.time < startedAt) return
      switch (event.type) {
        case 'turn/start':
          if (turn !== undefined || event.time < startedAt || (afterSeq === -1 && event.data.turn !== 1)) return
          turn = event.data.turn
          break
        case 'step/start':
          if (!turn || event.data.turn !== turn || open || event.data.step !== ++step) return
          open = true
          answer = ''
          break
        case 'user/message': {
          const { source: origin, content } = event.data
          if (origin.kind !== 'user') {
            if (origin.kind === 'retry' || origin.kind === 'goal') return
            break
          }
          if (!open || step !== 1 || prompt !== undefined || event.surfaceOp !== 'append'
            || origin.principal !== undefined || origin.rpcId !== source.executionId
            || content.length !== 1 || content[0]?.type !== 'text' || content[0].text.length > 4096
            || hash(content[0].text) !== promptDigest) return
          prompt = content[0].text
          break
        }
        case 'tool/result':
          if (!prompt || !open || event.data.turn !== turn || event.data.step !== step) return
          tools++
          if (event.data.message.isError || event.data.error) errors++
          break
        case 'assistant/message': {
          if (!prompt || !open || event.data.turn !== turn || event.data.step !== step || event.data.interrupted) return
          const content = event.data.message.content
          if (content.some(part => part.type === 'tool-call')) break
          for (const part of content) {
            if (part.type !== 'text') continue
            if (typeof part.text !== 'string' || answer.length + part.text.length > 8192) return
            answer += part.text
          }
          break
        }
        case 'step/end':
          if (!open || event.data.turn !== turn || event.data.step !== step) return
          open = false
          break
        case 'turn/end':
          if (open || !prompt || !answer.trim() || event.data.turn !== turn || event.data.reason.kind !== 'completed') return
          return { prompt, answer, tools, errors, proof: hash(JSON.stringify([source, answer, tools, errors, event.seq])) }
      }
    }
    if (events.length < 51) return
  }
}
