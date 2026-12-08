import { createHash } from 'node:crypto'
import { SessionId, type Session, type SessionEvent, type SessionHeader, type SessionSeq } from '@deepseek-ai/dsh-session'
import type { SessionPersistence } from '@deepseek-ai/dsh-session-persistence'
import type { SessionQueryEngine } from '@deepseek-ai/dsh-session-query'
import { parseGrowthCaptureReference, type GrowthCaptureReference, type GrowthObservationSource } from '../core/growth-observations.ts'
import { extractDirectUserText } from '../core/query.ts'
import { MAX_MEMORY_QUERY_LENGTH } from '../core/schema.ts'

export type GrowthCapturePersistence = Pick<SessionPersistence, 'open'>
type GrowthSourceHandle = Awaited<ReturnType<GrowthCapturePersistence['open']>>

export interface MemorySessionLifecycle {
  session: Session
  event: SessionEvent
  readEvent: SessionQueryEngine['readEvent']
}

interface GrowthInputEvidence {
  kind: GrowthObservationSource['kind']
  seq: SessionSeq
  time: number
  digest: string
}

const CORRECTION = /^ {0,3}(?:(?:纠正一下|更正一下|以后请|下次请|下次别|请不要再|correction|from[ \t]+now[ \t]+on)[：:，,]|[ \t]*(?:always|never|don't)[ \t]+(?:use|reply|respond|write|format)\b)[ \t]*(\S.*)$/iu
const MEMORY_REQUEST = /^ {0,3}(?:(?:请记住|记住|请帮我记住)[：:，,]|(?:please[ \t]+)?remember(?:[：:,]|[ \t]+(?:that|to)\b))[ \t]*(\S.*)$/iu

function validLocator(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0
}

export function isNormalGrowthSessionHeader(header: SessionHeader): boolean {
  return header.origin === undefined && header.parentSession === undefined && !header.isSeeded && (header.delegationDepth ?? 0) === 0
}

function parseDirectGrowthInput(event: SessionEvent): {
  kind: GrowthInputEvidence['kind']; id: string; rpcId: string; body: string; rawInput: string
} | undefined {
  if (event.type !== 'user/message') return undefined
  const { id, source } = event.data
  if (source.kind !== 'user' || ('principal' in source && source.principal !== undefined)
    || !('rpcId' in source) || typeof source.rpcId !== 'string' || !source.rpcId
    || !id || !validLocator(event.seq) || !validLocator(event.time)) return undefined
  const { content } = event.data
  const [input] = content
  if (content.length !== 1 || input?.type !== 'text' || input.text.length > MAX_MEMORY_QUERY_LENGTH) return undefined
  const text = extractDirectUserText(event.data).trimEnd()
  if (/[\r\n?？]/u.test(text)) return undefined
  const correction = CORRECTION.exec(text)
  const body = correction?.[1] ?? MEMORY_REQUEST.exec(text)?.[1]
  if (!body || /^[>"'“‘<`]/u.test(body) || !/[\p{L}\p{N}]/u.test(body)) return undefined
  return { kind: correction === null ? 'memory-request' : 'correction', id, rpcId: source.rpcId, body, rawInput: input.text }
}

export function directGrowthMemoryRequestBody(
  event: SessionEvent, kind: GrowthInputEvidence['kind'] = 'memory-request',
): string | undefined {
  const input = parseDirectGrowthInput(event)
  return input?.kind === kind ? input.body.trim() : undefined
}

export function readGrowthInputEvidence(event: SessionEvent): GrowthInputEvidence | undefined {
  const input = parseDirectGrowthInput(event)
  if (input === undefined) return undefined
  const { kind, id, rpcId, rawInput } = input
  const digest = createHash('sha256').update(JSON.stringify([id, rpcId, kind, rawInput]), 'utf8').digest('hex')
  return { kind, seq: event.seq, time: event.time, digest }
}

export async function openStoredGrowthSource(
  persistence: GrowthCapturePersistence, id: SessionId, signal?: AbortSignal,
): Promise<GrowthSourceHandle | undefined> {
  const handle = signal === undefined
    ? await persistence.open(id, 'read')
    : await persistence.open(id, 'read', { signal })
  if (handle.id === id && handle.header.id === id && handle.access === 'read'
    && handle.inheritedEventCount === 0 && isNormalGrowthSessionHeader(handle.header)) return handle
  await handle.close()
  return undefined
}

export async function readExactStoredGrowthEvent(
  handle: GrowthSourceHandle, seq: number, time: number, signal?: AbortSignal,
): Promise<SessionEvent | 'missing' | 'invalid'> {
  const { events } = signal === undefined
    ? await handle.read(seq, 1)
    : await handle.read(seq, 1, { signal })
  if (events.length === 0) return 'missing'
  const [event] = events
  return events.length === 1 && event?.seq === seq && event.time === time ? event : 'invalid'
}

/** Verify the original durable source at exact positions. The backend owns physical log validation. */
export async function verifyDurableGrowthCapture(
  persistence: GrowthCapturePersistence,
  reference: GrowthCaptureReference,
  isCurrent: () => boolean | Promise<boolean>,
  checkpointLiveSession?: (id: SessionId) => Promise<boolean>,
): Promise<'verified' | 'invalid' | 'retry'> {
  const capture = parseGrowthCaptureReference(reference)
  if (capture === undefined) return 'invalid'
  const { source, startSeq, startTime, turn, inputDigest } = capture

  try {
    if (!await isCurrent()) return 'invalid'
    const id = SessionId(source.sessionId)
    if (checkpointLiveSession !== undefined) {
      // A live SDK prefix can be readable before the write handle has flushed it.
      if (!await checkpointLiveSession(id)) return 'retry'
      if (!await isCurrent()) return 'invalid'
    }
    const handle = await openStoredGrowthSource(persistence, id)
    if (handle === undefined) return 'invalid'
    try {
      const readPosition = async (seq: number, time: number): Promise<SessionEvent | 'retry' | 'invalid'> => {
        if (!await isCurrent()) return 'invalid'
        const event = await readExactStoredGrowthEvent(handle, seq, time)
        return event === 'missing' ? 'retry' : event
      }

      const start = await readPosition(startSeq, startTime)
      if (typeof start === 'string') return start
      if (start.type !== 'turn/start' || start.data.turn !== turn) return 'invalid'

      const input = await readPosition(source.inputSeq, source.inputTime)
      if (typeof input === 'string') return input
      if (input.type !== 'user/message') return 'invalid'

      const end = await readPosition(source.seq, source.time)
      if (typeof end === 'string') return end
      if (end.type !== 'turn/end' || end.data.turn !== turn || end.data.reason.kind !== 'completed') return 'invalid'

      if (!await isCurrent()) return 'invalid'
      const observed = readGrowthInputEvidence(input)
      if (observed?.kind !== source.kind || observed.digest !== inputDigest) return 'invalid'
    } finally {
      await handle.close()
    }
    return await isCurrent() ? 'verified' : 'invalid'
  } catch (error) {
    if (error instanceof Error && (error.name === 'SessionPersistenceCorruptionError' || error.name === 'SessionFormatUnsupportedError')) {
      return 'invalid'
    }
    return 'retry'
  }
}
