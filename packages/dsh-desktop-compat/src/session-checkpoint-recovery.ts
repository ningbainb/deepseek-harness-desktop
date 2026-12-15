import { setTimeout as delay } from 'node:timers/promises'
import type { Context } from '@deepseek-ai/cordis'
import { checkSessionLog, type Session, type SessionStore } from '@deepseek-ai/dsh-session'
import { ReadonlyArraySessionData, type SessionDataService } from '@deepseek-ai/dsh-session-data'
import type { SessionHandle, SessionPersistence } from '@deepseek-ai/dsh-session-persistence'
import type { ProjectionSnapshot, SessionProjectionRegistry } from '@deepseek-ai/dsh-session-projection'
import type { SessionProjectionCache } from '@deepseek-ai/dsh-session-projection-cache'
import type {} from '@deepseek-ai/dsh-session-query/types'
import { validateSessionLog } from '@deepseek-ai/dsh-session-store'

// RC1's cache writer takes its entire cut from these public Session members.
// A cold read must never enter the live Store or manufacture a resume marker.
type CheckpointSource = Pick<Session, 'id' | 'header' | 'inheritedEventCount' | 'readonlyView'>
const summaryKeys = ['sessionListMetadata', 'title'] as const

export interface SessionCheckpointRecoveryServices {
  persistence: Pick<SessionPersistence, 'list' | 'stat'> & {
    open: (...args: Parameters<SessionPersistence['open']>) => Promise<Pick<SessionHandle, 'header' | 'inheritedEventCount' | 'read' | 'close'>>
  }
  cache: { write(source: CheckpointSource): ReturnType<SessionProjectionCache['write']> }
  projections: Pick<SessionProjectionRegistry, 'getProjectionsFromCache' | 'getProjections'>
  sessionData: SessionDataService
  sessions: Pick<SessionStore, 'get' | 'messageProjections'>
}

export function installSessionCheckpointRecovery(ctx: Context): void {
  ctx.inject(['sessions', 'sessionPersistence', 'sessionData', 'sessionProjections', 'sessionProjectionCache', 'sessionController'], async recoveryCtx => {
    const controller = new AbortController()
    recoveryCtx.effect(() => () => controller.abort(), 'dsh-desktop-compat: session checkpoint recovery')
    try {
      const result = await refreshBlankSessionCheckpoints({
        persistence: recoveryCtx.sessionPersistence,
        cache: recoveryCtx.sessionProjectionCache,
        projections: recoveryCtx.sessionProjections,
        sessionData: recoveryCtx.sessionData,
        sessions: recoveryCtx.sessions,
      }, controller.signal)
      if (result.refreshed > 0 || result.failed > 0) {
        recoveryCtx.logger.warn(`[dsh-session-checkpoint] scanned=${result.scanned} refreshed=${result.refreshed} failed=${result.failed}`)
      }
    } catch {
      if (!controller.signal.aborted) recoveryCtx.logger.warn('[dsh-session-checkpoint] unavailable=list')
    }
  })
}

function checkpointBlank(snapshot: ProjectionSnapshot | undefined): boolean | undefined {
  return snapshot?.values.sessionListMetadata?.blank
}

function checkpointTitle(snapshot: ProjectionSnapshot | undefined): string | undefined {
  return snapshot?.values.title ?? undefined
}

// RC1 serializes writes on its own storage chain and accepts no AbortSignal.
// Shutdown or a stalled write must not keep the reader/worker alive.
async function writeCheckpoint(
  cache: SessionCheckpointRecoveryServices['cache'], source: CheckpointSource, signal: AbortSignal,
) {
  let onAbort!: () => void
  const cancelled = new Promise<never>((_, reject) => { onAbort = () => reject(signal.reason) })
  signal.addEventListener('abort', onAbort, { once: true })
  try {
    signal.throwIfAborted()
    await Promise.race([cache.write(source), cancelled])
  } finally {
    signal.removeEventListener('abort', onAbort)
  }
}

export async function refreshBlankSessionCheckpoints(
  services: SessionCheckpointRecoveryServices,
  signal: AbortSignal,
): Promise<{ scanned: number; refreshed: number; failed: number }> {
  const snapshots = await services.persistence.list({ signal })
  const result = { scanned: snapshots.length, refreshed: 0, failed: 0 }
  let nextIndex = 0
  const worker = async () => {
    while (nextIndex < snapshots.length) {
      signal.throwIfAborted()
      const { header, revision } = snapshots[nextIndex++]
      if (header.cwd === undefined || header.origin === 'subagent' || services.sessions.get(header.id) !== undefined) continue
      try {
        const cached = services.projections.getProjectionsFromCache(header, summaryKeys)
        // A predecessor hint can lag a manual rename in the older log. Read
        // only that session once, then keep the SDK's current-format cache.
        const predecessor = cached === undefined
          ? services.projections.getProjectionsFromCache(header, ['title'], { acceptLowerFormatVersion: true }) : undefined
        if (checkpointBlank(cached) !== true && checkpointTitle(predecessor) === undefined) continue
        const readSignal = AbortSignal.any([signal, AbortSignal.timeout(10_000)])
        const handle = await services.persistence.open(header.id, 'read', { signal: readSignal })
        try {
          const { events, eventState } = await handle.read(0, undefined, { signal: readSignal })
          readSignal.throwIfAborted()
          if (services.sessions.get(header.id) !== undefined) continue
          const lastSeq = events.at(-1)?.seq ?? -1
          if (cached !== undefined && cached.asOfSeq >= lastSeq) continue
          // Use only the persisted cut. Opening SessionData for writing repairs
          // interrupted turns and preparing a Session appends a resume event.
          const log = checkSessionLog(header.id, structuredClone(handle.header), events, handle.inheritedEventCount, eventState)
          validateSessionLog(log.header, log.events, log.inheritedEventCount, 'shared-frozen', services.sessions.messageProjections)
          const data = new ReadonlyArraySessionData(log, services.sessionData)
          const restored = services.projections.getProjections(data)
          if (restored.asOfSeq !== lastSeq || restored.error !== undefined
            || Object.values(restored.meta).some(meta => meta.error) || checkpointBlank(restored) === undefined
            || (checkpointTitle(cached ?? predecessor) !== undefined && !Object.hasOwn(restored.values, 'title'))) {
            throw new Error('incomplete session checkpoint')
          }
          const current = await services.persistence.stat(header.id, { signal: readSignal })
          readSignal.throwIfAborted()
          if (current?.revision !== revision || services.sessions.get(header.id) !== undefined) continue
          const latest = services.projections.getProjectionsFromCache(log.header, summaryKeys)
          if (latest && latest.asOfSeq >= lastSeq) continue
          await writeCheckpoint(services.cache, {
            id: log.header.id, header: log.header, inheritedEventCount: log.inheritedEventCount, readonlyView: () => data,
          }, readSignal)
          while (true) {
            readSignal.throwIfAborted()
            const durable = services.projections.getProjectionsFromCache(log.header, summaryKeys)
            if (durable !== undefined && durable.asOfSeq >= restored.asOfSeq
              && checkpointBlank(durable) === checkpointBlank(restored)
              && checkpointTitle(durable) === checkpointTitle(restored)) break
            await delay(25, undefined, { signal: readSignal })
          }
          result.refreshed += 1
        } finally {
          await handle.close()
        }
      } catch {
        signal.throwIfAborted()
        result.failed += 1
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, snapshots.length) }, worker))
  return result
}
