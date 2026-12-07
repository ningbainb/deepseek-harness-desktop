import { createHash } from 'node:crypto'
import type { GrowthMemoryReviewDecision, GrowthMemoryReviewWork } from '../core/growth-memory-review.ts'
import { parseGrowthObservationSource, type GrowthObservationSource } from '../core/growth-observations.ts'
import { containsSensitiveMemoryContent } from '../core/schema.ts'
import type { MemorySessionLifecycle } from '../index.ts'
import { directGrowthMemoryRequestBody, openStoredGrowthSource, readExactStoredGrowthEvent,
  type GrowthCapturePersistence } from './turn-growth-durable-source.ts'
import { readExactGrowthEvent } from './turn-growth-observer.ts'

type SessionId = MemorySessionLifecycle['session']['id']
type SessionEvent = MemorySessionLifecycle['event']
type SessionSeq = SessionEvent['seq']
type ReviewPermission = () => boolean | Promise<boolean>

export type GrowthMemoryReviewRead =
  | { kind: 'ready'; content: string; contentDigest: string }
  | { kind: 'unusable' }
  | { kind: 'deferred' }
  | { kind: 'retry' }

export type ReadGrowthMemoryRequest = (
  source: GrowthObservationSource, isAllowed: ReviewPermission, signal?: AbortSignal,
) => Promise<GrowthMemoryReviewRead>

interface GrowthMemoryRequestReader {
  readEvent: MemorySessionLifecycle['readEvent']
  isAllowed: ReviewPermission
  persistence?: GrowthCapturePersistence
  signal?: AbortSignal
}

interface IdleGrowthMemoryReview<Work extends GrowthMemoryReviewWork> {
  read: ReadGrowthMemoryRequest
  next(): Promise<Work | undefined>
  verify(work: Work): boolean | Promise<boolean>
  hasSourceAccess(work: Work): boolean | Promise<boolean>
  finish(work: Work, decision: GrowthMemoryReviewDecision): Promise<boolean>
  signal?: AbortSignal
}

const MAX_REQUEST_BODY_CHARACTERS = 320
const QUOTED_BODY = /^[「『《〖【>~]/u
const ROLE_INSTRUCTIONS = /^(?:system|developer|assistant|tool|系统|开发者|助手|工具)\s*[:：]|<\/?(?:system|developer|assistant|tool|system-reminder|skill_content)\b/iu

function safeBody(content: string): boolean {
  const normalized = content.normalize('NFKC')
  return [...content].length <= MAX_REQUEST_BODY_CHARACTERS
    && !/[\p{Cc}\p{Cf}]/u.test(content)
    && !QUOTED_BODY.test(content)
    && !ROLE_INSTRUCTIONS.test(normalized)
    && !containsSensitiveMemoryContent(normalized)
}

function readFailure(error: unknown): GrowthMemoryReviewRead {
  if (error instanceof Error && error.name === 'SessionPersistenceNotFoundError') return { kind: 'unusable' }
  const code = typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined
  if (code === 'SESSION_QUERY_EVENT_NOT_FOUND' || code === 'SESSION_QUERY_SESSION_NOT_FOUND') return { kind: 'unusable' }
  if (code === 'SESSION_QUERY_ABORTED') return { kind: 'deferred' }
  return { kind: 'retry' }
}

/** Recover the authorized exact request body for this review only. */
export async function readGrowthMemoryRequest(
  evidence: GrowthObservationSource, { readEvent, isAllowed, persistence, signal }: GrowthMemoryRequestReader,
): Promise<GrowthMemoryReviewRead> {
  const source = parseGrowthObservationSource(evidence)
  if (source?.kind !== 'memory-request') return { kind: 'unusable' }
  const canRead = async () => {
    try { return !signal?.aborted && await isAllowed() && !signal?.aborted }
    catch { return false }
  }
  if (!await canRead()) return { kind: 'deferred' }
  const sessionId = source.sessionId as SessionId
  const { seq, time, inputSeq, inputTime } = source

  async function readPositions(read: (seq: SessionSeq, time: number) => Promise<SessionEvent | undefined>): Promise<GrowthMemoryReviewRead> {
    const end = await read(seq as SessionSeq, time)
    if (!await canRead()) return { kind: 'deferred' }
    if (end?.type !== 'turn/end' || end.data.reason.kind !== 'completed') return { kind: 'unusable' }

    const input = await read(inputSeq as SessionSeq, inputTime)
    if (!await canRead()) return { kind: 'deferred' }
    if (input?.type !== 'user/message') return { kind: 'unusable' }
    const content = directGrowthMemoryRequestBody(input)
    if (content === undefined || !safeBody(content)) return { kind: 'unusable' }
    const contentDigest = createHash('sha256')
      .update(JSON.stringify(['growth-memory-request-v1', sessionId, inputSeq, inputTime, content]))
      .digest('hex')
    return { kind: 'ready', content, contentDigest }
  }

  try {
    if (persistence === undefined) {
      return await readPositions((position, timestamp) => readExactGrowthEvent(readEvent, sessionId, position, timestamp, signal))
    }
    const handle = await openStoredGrowthSource(persistence, sessionId, signal)
    if (handle === undefined) return await canRead() ? { kind: 'unusable' } : { kind: 'deferred' }
    let result: GrowthMemoryReviewRead
    try {
      if (!await canRead()) return { kind: 'deferred' }
      result = await readPositions(async (position, timestamp) => {
        const event = await readExactStoredGrowthEvent(handle, position, timestamp, signal)
        return typeof event === 'string' ? undefined : event
      })
    } finally {
      await handle.close()
    }
    return await canRead() ? result : { kind: 'deferred' }
  } catch (error) {
    return await canRead() ? readFailure(error) : { kind: 'deferred' }
  }
}

/** Process one due source using the existing idle lease and the ledger's atomic publication. */
export function createIdleGrowthMemoryReview<Work extends GrowthMemoryReviewWork>({
  read, next, verify, hasSourceAccess, finish, signal,
}: IdleGrowthMemoryReview<Work>) {
  let running = false
  return async (allowsIdleWork: ReviewPermission): Promise<boolean> => {
    if (running || signal?.aborted) return false
    running = true
    try {
      const work = await next()
      if (work === undefined || signal?.aborted) return false
      const canProcess = async () => !signal?.aborted && await allowsIdleWork()
        && !signal?.aborted && await verify(work) && !signal?.aborted
      if (!await hasSourceAccess(work)) {
        if (!await canProcess() || await hasSourceAccess(work) || signal?.aborted) return false
        return await finish(work, { kind: 'unusable' })
      }
      const isAllowed = async () => await canProcess() && await hasSourceAccess(work) && !signal?.aborted
      const evidence = await read(work.source, isAllowed, signal)
      if (evidence.kind === 'deferred' || !await isAllowed()) return false
      const decision = evidence.kind === 'ready' ? { kind: 'ready', contentDigest: evidence.contentDigest } as const : evidence
      return await finish(work, decision)
    } catch {
      return false
    } finally {
      running = false
    }
  }
}
