import type { SessionFace } from '@deepseek-ai/dsh-api-session-controller/client'
import type { ModelSelection } from '@deepseek-ai/dsh-api-session-controller/types'
import type { ConversationController } from '@deepseek-ai/dsh-client-ui-conversation/client'
import { RELAY_PROVIDER_ID, RELAY_STATUS_PATH, type RelayStatusResponse } from '../relay-protocol.ts'
import { postRelay, relayConfigurationChanged } from './relay-client.ts'

export const RELAY_SIGN_IN_REQUIRED_EVENT = 'dsh-relay-sign-in-required'

type ConversationSender = Pick<ConversationController, 'sendSession'>
type DraftNotice = 'notSignedIn' | 'errorRelayChanged' | 'errorRelayModelUnavailable'

// The host enforces authorization. Retain drafts on a known rejection or
// account change so a retry stays under the user's control.
// Never hold a queued message for an unresponsive model directory or key vault.
const PREFLIGHT_TIMEOUT_MS = 2_500

function selectionOf(session: SessionFace) {
  // Agent host state uses { pending, lastUsed }; its public wire view exposes
  // `next: pending ?? lastUsed`. SessionFace stores that wire view, matching
  // the official browser model directory's `projected.next` read.
  return (session.projections.faceOf('modelSelection').getSnapshot() as { readonly next: ModelSelection | null } | undefined)?.next
}

export async function readRelaySelection(
  session: SessionFace,
  directoryFor: () => { store: { getSnapshot(): { current: ModelSelection | null } }; load(): Promise<unknown> },
): Promise<ModelSelection | null> {
  // The SDK clears its catalog during reconnect. The session's own projection
  // still determines the route and must outrank a stale or stalled default.
  const explicit = selectionOf(session)
  if (explicit) return explicit
  const directory = directoryFor()
  if (directory.store.getSnapshot().current === null) {
    try { await directory.load() }
    catch { return selectionOf(session) ?? null }
  }
  return selectionOf(session) ?? directory.store.getSnapshot().current
}

export function installRelaySendGuard(
  service: unknown,
  doc: Document,
  translate: (notice: DraftNotice) => string,
  readStatus: (signal: AbortSignal) => Promise<RelayStatusResponse> = signal => postRelay<RelayStatusResponse>(RELAY_STATUS_PATH, {}, signal),
  readSelection: (session: SessionFace) => ModelSelection | null | undefined | Promise<ModelSelection | null | undefined> = selectionOf,
  canPromptSignIn: (session: SessionFace) => boolean = () => true,
): () => void {
  if (service === null || typeof service !== 'object' || !('sendSession' in service) || typeof service.sendSession !== 'function') return () => {}
  const conversation = service as ConversationSender
  const original = conversation.sendSession
  let active = true
  const guarded: ConversationSender['sendSession'] = async function (this: ConversationSender, session, text, attachmentIds, mode, ...deliveryOptions) {
    const [signal] = deliveryOptions
    signal?.throwIfAborted()
    if (active) {
      const timeout = new AbortController()
      const check = signal ? AbortSignal.any([signal, timeout.signal]) : timeout.signal
      const timer = setTimeout(() => timeout.abort(), PREFLIGHT_TIMEOUT_MS)
      let stop!: () => void
      const stopped = new Promise<undefined>(resolve => { stop = () => resolve(undefined) })
      check.addEventListener('abort', stop, { once: true })
      let notice: DraftNotice | undefined
      try {
        const selected = await Promise.race([readSelection(session), stopped])
        if (active && !check.aborted && selected?.provider === RELAY_PROVIDER_ID) {
          let catalog: RelayStatusResponse['models'] | undefined
          try {
            const status = await Promise.race([readStatus(check), stopped])
            if (status && !check.aborted) {
              if (!status.configured || status.sync?.error === 'relay-auth') notice = 'notSignedIn'
              // Only a complete, nonempty local profile can establish removal.
              else if (Array.isArray(status.models) && status.models.length > 0 && status.models.length === status.modelCount
                && status.models.every(model => typeof model?.id === 'string' && model.id.trim())) catalog = status.models
            }
          } catch (error) {
            if (!check.aborted && relayConfigurationChanged(error)) notice = 'errorRelayChanged'
          }
          if (notice || catalog) {
            // A missing or stalled directory is not evidence of a switch.
            let current = selected
            try {
              const latest = await Promise.race([readSelection(session), stopped])
              if (!check.aborted && latest) current = latest
            } finally {
              current = selectionOf(session) ?? current
              if (current.provider !== RELAY_PROVIDER_ID) notice = undefined
              else if (catalog && !catalog.some(model => model.id === current.model)) notice = 'errorRelayModelUnavailable'
            }
          }
        }
      } catch {
        // Advisory reads can fail while the runtime reconnects.
      } finally {
        clearTimeout(timer)
        check.removeEventListener('abort', stop)
      }
      signal?.throwIfAborted()
      if (active && notice) {
        if (notice === 'notSignedIn' && canPromptSignIn(session)) doc.dispatchEvent(new Event(RELAY_SIGN_IN_REQUIRED_EVENT))
        return { kind: 'error', text: translate(notice) }
      }
    }
    return original.call(this, session, text, attachmentIds, mode, ...deliveryOptions)
  }
  conversation.sendSession = guarded
  return () => {
    active = false
    if (conversation.sendSession === guarded) conversation.sendSession = original
  }
}
