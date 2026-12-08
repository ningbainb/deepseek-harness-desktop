import {
  growthCaptureRetryDelay, type GrowthCaptureReference, type GrowthObservationGrant, type GrowthObservationSource,
} from '../core/growth-observations.ts'
import type { MemoryRequestContext } from '../core/service.ts'
import { isNormalGrowthSessionHeader, readGrowthInputEvidence, type MemorySessionLifecycle } from './turn-growth-durable-source.ts'

export { directGrowthMemoryRequestBody } from './turn-growth-durable-source.ts'

type Session = MemorySessionLifecycle['session']
type SessionEvent = MemorySessionLifecycle['event']
type SessionSeq = SessionEvent['seq']
type ObservedInput = NonNullable<ReturnType<typeof readGrowthInputEvidence>>

interface DurableGrowthCaptureSink {
  admit(context: MemoryRequestContext, reference: GrowthCaptureReference, revision: number, isCurrent: () => boolean): Promise<boolean>
  wake(): void
}

interface GrowthTurnObserverOptions {
  hasActiveGrant(): boolean
  contextFor(session: Session): MemoryRequestContext | undefined
  getGrant(context: MemoryRequestContext): GrowthObservationGrant | undefined
  verifyGrant(context: MemoryRequestContext, revision: number): Promise<boolean>
  flush(session: Session): Promise<boolean>
  readEvent: MemorySessionLifecycle['readEvent']
  record(context: MemoryRequestContext, source: GrowthObservationSource, revision: number, isCurrent: () => boolean): Promise<boolean>
  durable?: () => DurableGrowthCaptureSink | undefined
}

interface LiveTurn {
  seq: SessionSeq
  time: number
  turn: number
  context: MemoryRequestContext
  revision: number
  input?: ObservedInput
}

const MAX_PENDING_CAPTURES = 32
const MAX_ADMISSION_ATTEMPTS = 4

function validLocator(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0
}

export async function readExactGrowthEvent(
  readEvent: MemorySessionLifecycle['readEvent'], sessionId: Session['id'], seq: SessionSeq, time: number, signal?: AbortSignal,
): Promise<SessionEvent | undefined> {
  const request = { sessionId, seq, before: 0, after: 0 }
  const result = signal === undefined ? await readEvent(request) : await readEvent(request, signal)
  if (result.session.id === sessionId && isNormalGrowthSessionHeader(result.session)
    && result.inheritedEventCount === 0 && result.target.seq === seq && result.target.time === time) return result.target
  return undefined
}

function currentOwner(context: MemoryRequestContext | undefined, session: Session): context is MemoryRequestContext {
  return context?.scope.source === 'desktop' && context.scope.deviceId === undefined && context.sessionId === String(session.id)
}

/** Capture only exact, durable ends of locally authorized live user turns. */
export function createGrowthTurnObserver(options: GrowthTurnObserverOptions): (session: Session, event: SessionEvent) => void {
  const active = new WeakMap<Session, LiveTurn>()
  const lastStart = new WeakMap<Session, SessionSeq>()
  const pending = new WeakMap<Session, Promise<void>>()
  let pendingCaptures = 0

  function stillAuthorized(session: Session, { context, revision }: LiveTurn): boolean {
    if (!options.hasActiveGrant()) return false
    const current = options.contextFor(session)
    if (!currentOwner(current, session) || current.scope.principalId !== context.scope.principalId
      || current.workspaceId !== context.workspaceId) return false
    const grant = options.getGrant(current)
    return grant?.mode === 'active' && grant.revision === revision
  }

  async function capture(session: Session, seq: SessionSeq, time: number, live: LiveTurn, input: ObservedInput) {
    const { context, revision } = live
    const isCurrent = () => stillAuthorized(session, live)
    if (!isCurrent()) return
    const source: GrowthObservationSource = {
      ...(context.workspaceId === undefined ? {} : { workspaceId: context.workspaceId }),
      sessionId: String(session.id), seq, time,
      inputSeq: input.seq, inputTime: input.time, kind: input.kind,
    }
    const durable = options.durable?.()
    if (durable) {
      const reference: GrowthCaptureReference = {
        source, startSeq: live.seq, startTime: live.time, turn: live.turn, inputDigest: input.digest,
      }
      // Keep this turn ahead of later turns for the same Session while a
      // transient write error prevents it from joining the durable queue.
      let admitted = false
      let admissionFailed = false
      for (let attempt = 0; attempt < MAX_ADMISSION_ATTEMPTS && isCurrent(); attempt++) {
        try {
          admitted = await durable.admit(context, reference, revision, isCurrent)
          break
        } catch {
          admissionFailed = true
          if (attempt + 1 === MAX_ADMISSION_ATTEMPTS || !isCurrent()) break
          await new Promise<void>(resolve => { setTimeout(resolve, growthCaptureRetryDelay(attempt)).unref?.() })
        }
      }
      // A lost Worker reply may leave an admitted row even if the Session
      // closes. The drain validates the active grant and access to that source.
      if (admitted || (admissionFailed && options.hasActiveGrant())) durable.wake()
      return
    }

    // A Host that only serves the session query contract can still verify a live turn.
    if (!await options.flush(session) || !isCurrent()) return
    if (!await options.verifyGrant(context, revision) || !isCurrent()) return

    const end = await readExactGrowthEvent(options.readEvent, session.id, seq, time)
    if (end?.type !== 'turn/end' || end.data.turn !== live.turn || end.data.reason.kind !== 'completed' || !isCurrent()) return

    const sourceInput = await readExactGrowthEvent(options.readEvent, session.id, input.seq, input.time)
    if (sourceInput?.type !== 'user/message' || !isCurrent()) return
    if (readGrowthInputEvidence(sourceInput)?.digest !== input.digest) return
    await options.record(context, source, revision, isCurrent)
  }

  return (session, event) => {
    if (event.type === 'turn/start') {
      if (!validLocator(event.seq) || !validLocator(event.time)
        || event.seq <= (lastStart.get(session) ?? -1)) return
      active.delete(session)
      if (!validLocator(event.data?.turn)) return
      if (!options.hasActiveGrant() || !isNormalGrowthSessionHeader(session.header)) return
      const context = options.contextFor(session)
      if (!currentOwner(context, session)) return
      const grant = options.getGrant(context)
      if (grant?.mode !== 'active') return
      lastStart.set(session, event.seq)
      active.set(session, { seq: event.seq, time: event.time, turn: event.data.turn, context, revision: grant.revision })
      return
    }
    if (event.type !== 'user/message' && event.type !== 'turn/end') return
    const live = active.get(session)
    if (live === undefined || event.seq <= live.seq) return
    if (event.type === 'user/message') {
      if (event.data.source.kind !== 'user') return
      const input = live.input === undefined && stillAuthorized(session, live) ? readGrowthInputEvidence(event) : undefined
      if (input === undefined) active.delete(session)
      else live.input = input
      return
    }
    active.delete(session)
    const { input } = live
    const { seq, time } = event
    if (input === undefined || !validLocator(seq) || !validLocator(time) || input.seq >= seq
      || event.data.turn !== live.turn || event.data.reason.kind !== 'completed' || pendingCaptures >= MAX_PENDING_CAPTURES
      || !stillAuthorized(session, live)) return
    pendingCaptures++
    const previous = pending.get(session) ?? Promise.resolve()
    const next = previous.then(() => capture(session, seq, time, live, input)).catch(() => {}).finally(() => {
      pendingCaptures--
      if (pending.get(session) === next) pending.delete(session)
    })
    pending.set(session, next)
  }
}
