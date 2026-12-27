/** Adapter from the Typert Gateway to the plugin-owned mobile contract. */

import type { TypertGateway } from '@deepseek-ai/dsh-api-gateway'
import {
  expandAssistantStream,
  type AssistantStreamRecord,
  type StreamChunk,
} from '@deepseek-ai/dsh-llm'
import type {
  ModelSelection,
  SessionControlFrame,
  SessionFollowFrame,
  SessionFollowRequest,
  SessionPage,
  SessionState,
  SessionProjectionBaseline,
  SessionProjectionsValue,
  SessionSummary,
  SessionWireEvent,
} from '@deepseek-ai/dsh-api-session-controller/types'
import type { ModelCatalog } from './mobile/model-selection.ts'
import type { WorkspaceFollowFrame } from '@deepseek-ai/dsh-api-workspace-controller/types'
import type {
  MobileApiProxy,
  MobileMuxFrame,
  MobileProxyPush,
  MobileProxyResponse,
  SessionModels,
} from './mobile-contract.ts'

interface RecordValue {
  readonly [key: string]: unknown
}

type GatewaySource = Pick<TypertGateway, 'invoke' | 'stream'>
type GatewayRequest = Parameters<TypertGateway['invoke']>[0]
type MobileGateway = {
  invoke(request: Omit<GatewayRequest, 'peer'>): Promise<unknown>
  stream(request: Omit<GatewayRequest, 'peer'>): Promise<AsyncIterable<unknown>>
}

function isRecord(value: unknown): value is RecordValue {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function ok<T>(rpcId: string, value: T): MobileProxyResponse<T> {
  return { rpcId, result: { ok: true, value } }
}

function failed<T>(rpcId: string): MobileProxyResponse<T> {
  return { rpcId, result: { ok: false, error: { code: 'internal', message: 'request failed' } } }
}

async function invoke<T>(
  gateway: MobileGateway,
  namespace: string,
  method: string,
  args: Readonly<Record<string, unknown>>,
  signal?: AbortSignal,
): Promise<T> {
  return await gateway.invoke({ namespace, method, args, ...(signal === undefined ? {} : { signal }) }) as T
}

async function readModelCatalog(gateway: MobileGateway, signal?: AbortSignal): Promise<ModelCatalog> {
  try {
    return await invoke<ModelCatalog>(gateway, 'models', 'catalog', {}, signal)
  } catch (error) {
    // Older gateways have no models namespace. Never retry a denied or failed read.
    if (signal?.aborted || !isRecord(error) || error.endpoint !== 'models/catalog'
      || error.code !== 'gateway/invocation-unavailable') throw error
    return invoke<ModelCatalog>(gateway, 'session', 'modelCatalog', {}, signal)
  }
}

async function firstStreamValue<T>(
  gateway: MobileGateway,
  namespace: string,
  method: string,
  args: Readonly<Record<string, unknown>>,
  signal?: AbortSignal,
): Promise<T> {
  const controller = new AbortController()
  try {
    const stream = await gateway.stream({ namespace, method, args, signal: signal ? AbortSignal.any([controller.signal, signal]) : controller.signal })
    for await (const value of stream) return value as T
    throw new Error('remote stream ended before its opening baseline')
  } finally {
    controller.abort()
  }
}

function sessionAddress(sessionId: string): SessionFollowRequest['address'] {
  return { kind: 'session', sessionId: sessionId as SessionSummary['sessionId'] }
}

function selectionFrom(
  baseline: SessionProjectionBaseline | undefined,
  fallback: ModelSelection,
): ModelSelection {
  const value = baseline?.values.modelSelection
  return value?.next ?? value?.lastUsed ?? fallback
}

async function* merge<T>(iterables: readonly AsyncIterable<T>[]): AsyncGenerator<T> {
  const iterators = iterables.map(iterable => iterable[Symbol.asyncIterator]())
  const pending: Array<Promise<{ index: number; result: IteratorResult<T> }> | undefined> = iterators
    .map((iterator, index) => iterator.next().then(result => ({ index, result })))
  try {
    while (pending.some(Boolean)) {
      const available = pending.filter((item): item is Promise<{ index: number; result: IteratorResult<T> }> => item !== undefined)
      if (available.length === 0) return
      const { index, result } = await Promise.race(available)
      if (result.done) {
        pending[index] = undefined
        continue
      }
      pending[index] = iterators[index]!.next().then(next => ({ index, result: next }))
      yield result.value
    }
  } finally {
    await Promise.all(iterators.map(async iterator => { try { await iterator.return?.() } catch { /* transport cleanup */ } }))
  }
}

interface ActiveAttempt {
  readonly startedAfterSeq: number
  readonly turn: number
  readonly step: number
  lastSeq: number
}

function nextSyntheticSeq(base: number, prevSeq: number, index: number): number {
  const upper = base + 1
  const safeIndex = Math.max(0, index)
  const candidate = base + (safeIndex + 1) / (safeIndex + 1025)
  if (candidate > prevSeq && candidate < upper) return candidate
  const nudged = prevSeq + (upper - prevSeq) / 2
  return nudged > prevSeq && nudged < upper ? nudged : prevSeq
}

function liveEvent(attempt: ActiveAttempt, index: number, time: number, chunk: StreamChunk): SessionWireEvent {
  const seq = nextSyntheticSeq(attempt.startedAfterSeq, attempt.lastSeq, index)
  attempt.lastSeq = seq
  return {
    type: 'assistant/chunk',
    seq,
    time,
    data: { turn: attempt.turn, step: attempt.step, chunk } as never,
    ignorable: true,
  }
}

function projectionFrames(
  sessionId: string,
  baseline: SessionProjectionBaseline,
): MobileMuxFrame[] {
  return Object.entries(baseline.values).map(([key, value]) => ({
    type: 'session/projection',
    sessionId,
    key,
    value,
    seq: baseline.asOfSeq,
  }))
}

async function* followFrames(
  gateway: MobileGateway,
  sessionId: string,
  signal: AbortSignal,
): AsyncGenerator<MobileMuxFrame> {
  const request: SessionFollowRequest = {
    address: sessionAddress(sessionId),
    maxMessages: 50,
    assistantStream: true,
  }
  const stream = await gateway.stream({
    namespace: 'session',
    method: 'follow',
    args: { request },
    signal,
  })
  const attempts = new Map<string, ActiveAttempt>()
  for await (const value of stream) {
    const frame = value as SessionFollowFrame
    if (frame.type === 'snapshot') {
      yield { type: 'session/subscribed', sessionId, lastSeq: frame.cursor }
      for (const record of frame.records) yield { type: 'session/event', sessionId, event: record.event }
      for (const projection of projectionFrames(sessionId, frame.projections)) yield projection
      const active = frame.assistantStream?.activeAttempt
      if (active !== undefined) {
        const expanded = expandAssistantStream(active.stream as unknown as readonly AssistantStreamRecord[])
        const attempt: ActiveAttempt = {
          startedAfterSeq: active.startedAfterSeq,
          turn: active.turn,
          step: active.step,
          lastSeq: active.startedAfterSeq,
        }
        attempts.set(String(active.attemptId), attempt)
        for (let index = 0; index < expanded.length; index += 1) {
          const member = expanded[index]!
          yield { type: 'session/event', sessionId, event: liveEvent(attempt, index, member.time, member.chunk) }
        }
      }
      continue
    }
    if (frame.type === 'event') {
      yield { type: 'session/event', sessionId, event: frame.event }
      continue
    }
    const assistant = frame.frame
    const attemptId = String(assistant.attemptId)
    if (assistant.type === 'start') {
      attempts.set(attemptId, {
        startedAfterSeq: assistant.startedAfterSeq,
        turn: assistant.turn,
        step: assistant.step,
        lastSeq: assistant.startedAfterSeq,
      })
    } else if (assistant.type === 'chunk') {
      const attempt = attempts.get(attemptId)
      if (attempt !== undefined) {
        yield {
          type: 'session/event',
          sessionId,
          event: liveEvent(attempt, assistant.index, assistant.time, assistant.chunk as unknown as StreamChunk),
        }
      }
    } else {
      attempts.delete(attemptId)
    }
  }
}

async function* controlFrames(
  gateway: MobileGateway,
  sessionId: string,
  signal: AbortSignal,
  onProjectionUpdate?: (sessionId: string, seq: number, changes: readonly { key: string; val: unknown }[]) => void,
): AsyncGenerator<MobileMuxFrame> {
  const stream = await gateway.stream({ namespace: 'session', method: 'control', args: {}, signal })
  for await (const value of stream) {
    const frame = value as SessionControlFrame
    if (frame.type === 'baseline') {
      const legacy = frame.value as typeof frame.value & {
        queues?: Readonly<Record<string, readonly unknown[]>>
        jobs?: Readonly<Record<string, readonly unknown[]>>
      }
      const queue = legacy.queues?.[sessionId]
      const jobs = legacy.jobs?.[sessionId]
      const projections = frame.value.projections[sessionId as keyof typeof frame.value.projections]
      // 0.1.6 removed queue data from the Host-wide control stream. Pending
      // occurrences are owned by session.follow; never invent an empty queue.
      if (jobs !== undefined) yield { type: 'session/jobs', sessionId, jobs }
      if (projections !== undefined) {
        for (const projection of projectionFrames(sessionId, projections)) yield projection
      }
      continue
    }
    if (String(frame.sessionId) !== sessionId) continue
    const legacy = frame as unknown as {
      type: string
      items?: readonly unknown[]
      jobs?: readonly unknown[]
    }
    if (legacy.type === 'queue' && legacy.items !== undefined) yield { type: 'session/queue', sessionId, items: legacy.items }
    else if (legacy.type === 'jobs' && legacy.jobs !== undefined) yield { type: 'session/jobs', sessionId, jobs: legacy.jobs }
    else if (frame.type === 'projection') {
      onProjectionUpdate?.(sessionId, frame.seq, frame.changes)
      for (const change of frame.changes) {
        yield { type: 'session/projection', sessionId, key: change.key, value: change.val, seq: frame.seq }
      }
    }
  }
}

/** Build the mobile compatibility surface over the SDK Gateway. */
export function createMobileGatewayProxy(source: GatewaySource, peer: GatewayRequest['peer']): MobileApiProxy {
  const gateway: MobileGateway = {
    invoke: request => source.invoke({ ...request, peer }),
    stream: request => source.stream({ ...request, peer }),
  }
  const MAX_CACHE_ENTRIES = 256
  const cursors = new Map<string, number>()
  const projections = new Map<string, SessionProjectionBaseline>()

  function setBounded<T>(map: Map<string, T>, key: string, value: T): void {
    if (map.has(key)) map.delete(key)
    map.set(key, value)
    while (map.size > MAX_CACHE_ENTRIES) {
      const oldest = map.keys().next().value
      if (oldest === undefined) break
      map.delete(oldest)
    }
  }

  function applyProjectionChanges(sessionId: string, seq: number, changes: readonly { key: string; val: unknown }[]): void {
    const existing = projections.get(sessionId)
    if (existing === undefined) return
    const nextValues: Record<string, unknown> = { ...existing.values }
    for (const change of changes) {
      if (change.val === null || change.val === undefined) delete nextValues[change.key]
      else nextValues[change.key] = change.val
    }
    setBounded(projections, sessionId, {
      ...existing,
      asOfSeq: Math.max(existing.asOfSeq, seq),
      values: nextValues as SessionProjectionBaseline['values'],
    })
  }

  async function snapshot(sessionId: string, maxMessages: number, signal?: AbortSignal): Promise<Extract<SessionFollowFrame, { type: 'snapshot' }>> {
    const value = await firstStreamValue<SessionFollowFrame>(gateway, 'session', 'follow', {
      request: { address: sessionAddress(sessionId), maxMessages },
    }, signal)
    if (value.type !== 'snapshot') throw new Error('session follow did not open with a snapshot')
    setBounded(cursors, sessionId, value.cursor)
    setBounded(projections, sessionId, value.projections)
    return value
  }

  return {
    workspace: {
      async list(request) {
        try {
          const frame = await firstStreamValue<WorkspaceFollowFrame>(gateway, 'workspace', 'follow', {})
          if (frame.type !== 'baseline') throw new Error('workspace follow did not open with a baseline')
          return ok(request.rpcId, frame.value)
        } catch {
          return failed(request.rpcId)
        }
      },
    },
    sessions: {
      async create(request) {
        try { return ok(request.rpcId, await invoke(gateway, 'session', 'create', { request: request.payload })) } catch { return failed(request.rpcId) }
      },
      async list(request) {
        try {
          const value = await invoke<{ items: readonly SessionSummary[] }>(gateway, 'session', 'list', { _request: request.payload })
          return ok(request.rpcId, value)
        } catch { return failed(request.rpcId) }
      },
      async history(request) {
        const payload = isRecord(request.payload) ? request.payload : {}
        const sessionId = typeof payload.sessionId === 'string' ? payload.sessionId : ''
        const maxMessages = typeof payload.maxMessages === 'number' ? payload.maxMessages : 30
        const beforeSeq = typeof payload.beforeSeq === 'number' ? payload.beforeSeq : undefined
        try {
          if (beforeSeq === undefined) {
            const opening = await snapshot(sessionId, maxMessages, request.signal)
            return ok(request.rpcId, {
              events: opening.records,
              hasMore: opening.hasMore,
              projections: opening.projections,
            })
          }
          let throughSeq = cursors.get(sessionId)
          if (throughSeq === undefined) throughSeq = (await snapshot(sessionId, 1)).cursor
          const page = await invoke<SessionPage>(gateway, 'session', 'page', {
            request: {
              address: sessionAddress(sessionId),
              throughSeq,
              beforeSeq,
              maxMessages,
            },
          })
          return ok(request.rpcId, { events: page.records, hasMore: page.hasMore })
        } catch { return failed(request.rpcId) }
      },
      async prompt(request) {
        const payload = isRecord(request.payload) ? request.payload : {}
        try {
          return ok(request.rpcId, await invoke(gateway, 'session', 'prompt', {
            request: { ...payload, requestId: request.rpcId },
          }))
        } catch { return failed(request.rpcId) }
      },
      async queue(request) {
        try {
          const state = await invoke<SessionState>(gateway, 'session', 'state', { request: request.payload })
          const queued = (state.queue ?? []).filter(item => item.placement !== 'context')
          const items = queued.slice(0, 10).map(item => ({
            id: String(item.id),
            placement: item.placement as 'queued' | 'steering',
            text: item.content.flatMap(part => isRecord(part) && part.type === 'text' && typeof part.text === 'string'
              ? [part.text.slice(0, 160)] : []).join(' ').slice(0, 160),
          }))
          return ok(request.rpcId, { running: state.running, total: queued.length, items })
        } catch { return failed(request.rpcId) }
      },
      async updateQueue(request) {
        try { return ok(request.rpcId, await invoke(gateway, 'session', 'updateQueue', { request: request.payload })) } catch { return failed(request.rpcId) }
      },
      async models(request) {
        const payload = isRecord(request.payload) ? request.payload : {}
        const sessionId = typeof payload.sessionId === 'string' ? payload.sessionId : ''
        try {
          const catalog = await readModelCatalog(gateway, request.signal)
          let baseline = projections.get(sessionId)
          if (request.freshSelection) {
            // A desktop model switch can bypass the mobile mux. Read only
            // the live projections, leaving history and its cursor untouched.
            const live = await invoke<SessionProjectionsValue>(gateway, 'session', 'projections', {
              request: { sessionId },
            }, request.signal)
            if (live?.kind !== 'sequenced' || request.signal?.aborted) return failed(request.rpcId)
            baseline = live
          } else if (!baseline) {
            baseline = (await snapshot(sessionId, 1, request.signal)).projections
          }
          const current = selectionFrom(baseline, catalog.default)
          const value: SessionModels = {
            current,
            routable: catalog.routableProviders.includes(current.provider)
              && catalog.groups.some(group => group.id === current.provider && group.models.some(model => model.id === current.model)),
            groups: catalog.groups,
            failures: catalog.failures,
          }
          return ok(request.rpcId, value)
        } catch { return failed(request.rpcId) }
      },
      async selectModel(request) {
        try {
          const result = await invoke(gateway, 'session', 'selectModel', { request: request.payload })
          const payload = isRecord(request.payload) ? request.payload : {}
          const sessionId = typeof payload.sessionId === 'string'
            ? payload.sessionId
            : (isRecord(payload.address) && typeof payload.address.sessionId === 'string' ? payload.address.sessionId : '')
          if (sessionId) projections.delete(sessionId)
          return ok(request.rpcId, result)
        } catch { return failed(request.rpcId) }
      },
      async rename(request) {
        try { return ok(request.rpcId, await invoke(gateway, 'session', 'rename', { request: request.payload })) } catch { return failed(request.rpcId) }
      },
    },
    events: {
      async *mux(request, signal): AsyncGenerator<MobileProxyPush> {
        const sessionId = request.payload.sessionId
        if (sessionId === undefined) {
          if (!signal.aborted) await new Promise<void>(resolve => signal.addEventListener('abort', () => { resolve() }, { once: true }))
          return
        }
        let index = 0
        for await (const payload of merge([
          followFrames(gateway, sessionId, signal),
          controlFrames(gateway, sessionId, signal, applyProjectionChanges),
        ])) {
          yield { rpcId: `${request.rpcId}-${String(index++)}`, payload }
        }
      },
    },
  }
}
