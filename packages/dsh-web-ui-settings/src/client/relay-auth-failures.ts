import type { ISessions, SessionBinding, SessionEventLikeEntry, SessionEventSource } from '@deepseek-ai/dsh-api-session-controller/client'
import { RELAY_PROVIDER_ID } from '../relay-protocol.ts'
import { relayRejection, type RelayFailure } from '../core/relay-delivery.ts'
import { RELAY_SIGN_IN_REQUIRED_EVENT } from './relay-send-guard.ts'
import { notifyObserver } from './optional-observer.ts'

type SessionRow = ReturnType<ISessions['list']['getSnapshot']>['byId'][SessionBinding['sessionId']]

// Recent views keep receiving live events even after navigation. Only the
// visible composer owns the global sign-in dialog and model switch prompt.
export function isMainSession(row: SessionRow | undefined): boolean {
  return !!row && (!row.retainedBy || (row.retainedBy.mainView ?? 0) > 0)
}

// The SDK snapshots its subscribers before dispatch, so teardown can run
// while our callback is still waiting in that snapshot.
function subscribeUntilDisposed(source: Pick<SessionEventSource, 'subscribe'>, listener: () => void) {
  let active = true
  const stop = source.subscribe(() => { if (active) listener() })
  return () => { active = false; notifyObserver(stop) }
}

// In 0.4 an unchanged request header may precede the entire loaded page.
// The preceding model reply retains its route even in a truncated window.
export function recordedProvider(event: SessionEventLikeEntry['event']): string | undefined {
  if (event.type === 'request/header') return event.data.header.config.provider
  if (event.type === 'request/context') return event.data.provider
  if (event.type === 'assistant/message' && event.data.message?.source?.kind === 'model') {
    return event.data.message.source.provider
  }
}

export function lastUsedProvider(binding: SessionBinding): string | undefined {
  const selection = binding.session.projections.faceOf('modelSelection').getSnapshot() as
    { readonly lastUsed?: { readonly provider: string } | null } | undefined
  return selection?.lastUsed?.provider
}

/** Session windows materialize their full history on demand. Read it only once,
 * then follow the SDK's deltas even during long assistant streams. */
export function watchSessionTurnErrors(
  source: SessionEventSource,
  onError: (provider: string, error: RelayFailure) => void,
  lastUsed?: () => string | undefined,
  clearError?: () => void,
): () => void {
  let watermark = -1
  let providerSeq = -1
  let provider: string | undefined
  const read = (entries: readonly SessionEventLikeEntry[], live = false, hasMore = false) => {
    for (const entry of entries) {
      if (entry.type !== 'event') continue
      const event = entry.event
      const newTail = event.seq > watermark
      watermark = Math.max(watermark, event.seq)
      const recorded = recordedProvider(event)
      if (event.seq > providerSeq && recorded) {
        providerSeq = event.seq
        provider = recorded
      }
      if (live && newTail && event.type === 'turn/start') clearError?.()
      if (live && newTail && event.type === 'turn/end' && event.data.reason.kind === 'error') {
        const route = provider ?? (hasMore ? lastUsed?.() : undefined)
        if (route) onError(route, event.data.reason.error)
      }
    }
  }
  read(source.getSnapshot().entries)
  return subscribeUntilDisposed(source, () => {
    const { change, hasMore } = source.getSnapshot()
    if (change.kind === 'settle-assistant') {
      if (change.entry) read([change.entry])
      return
    }
    if (change.kind === 'replace') {
      clearError?.()
      provider = undefined
      providerSeq = -1
    }
    // Initial recovery and reconnect both publish a replacement. Older pages
    // can supply missing provider context, but only an appended end is live.
    read(change.entries, change.kind === 'append', hasMore)
  })
}

interface TurnErrorListener {
  onError(provider: string, error: RelayFailure, binding: SessionBinding): void
  /** The displayed failure no longer owns this view or turn. */
  onRelease?(binding: SessionBinding): void
}

// Both client effects borrow the same retained bindings. Keep one cursor per
// binding and release all subscriptions when the last effect is removed.
const observers = new WeakMap<ISessions['list'], ReturnType<typeof observeSessions>>()

function observeSessions(sessions: ISessions) {
  const listeners = new Set<TurnErrorListener>()
  const clear = (binding: SessionBinding) => {
    for (const listener of listeners) notifyObserver(() => listener.onRelease?.(binding))
  }
  const watching = new Map<SessionBinding['sessionId'], { binding: SessionBinding; dispose(): void }>()
  const reconcile = () => {
    const { byId } = sessions.list.getSnapshot()
    for (const [id, watch] of watching) {
      if (isMainSession(byId[id]) && sessions.binding(id) === watch.binding) continue
      watching.delete(id)
      watch.dispose()
      clear(watch.binding)
    }
    for (const row of Object.values(byId)) {
      const { id } = row
      if (!isMainSession(row) || watching.has(id)) continue
      const binding = sessions.binding(id)
      if (!binding) continue
      const dispose = watchSessionTurnErrors(binding.eventSource, (provider, error) => {
        if (sessions.binding(id) !== binding || !isMainSession(sessions.list.getSnapshot().byId[id])) return
        for (const listener of listeners) notifyObserver(() => listener.onError(provider, error, binding))
      }, () => lastUsedProvider(binding), () => clear(binding))
      watching.set(id, { binding, dispose })
    }
  }
  reconcile()
  const unsubscribe = subscribeUntilDisposed(sessions.list, reconcile)
  return { listeners, stop() {
    unsubscribe()
    for (const watch of watching.values()) watch.dispose()
    watching.clear()
  } }
}

export function subscribeSessionTurnErrors(sessions: ISessions, listener: TurnErrorListener): () => void {
  const { list } = sessions
  const observer = observers.get(list) ?? observeSessions(sessions)
  observers.set(list, observer)
  observer.listeners.add(listener)
  return () => {
    if (!observer.listeners.delete(listener) || observer.listeners.size) return
    observers.delete(list)
    observer.stop()
  }
}

function authFailures(doc: Document) {
  return (provider: string, error: RelayFailure) => {
    if (provider === RELAY_PROVIDER_ID && relayRejection(error) === 'auth') {
      doc.dispatchEvent(new CustomEvent(RELAY_SIGN_IN_REQUIRED_EVENT, { detail: { reason: 'relay-auth' } }))
    }
  }
}

export function watchRelayAuthFailures(source: SessionEventSource, doc: Document, lastUsed?: () => string | undefined): () => void {
  return watchSessionTurnErrors(source, authFailures(doc), lastUsed)
}

export function installRelayAuthFailures(sessions: ISessions, doc: Document): () => void {
  return subscribeSessionTurnErrors(sessions, { onError: authFailures(doc) })
}
