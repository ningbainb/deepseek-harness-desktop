import type { SessionFace } from '@deepseek-ai/dsh-api-session-controller/client'
import type { ModelSelection } from '@deepseek-ai/dsh-api-session-controller/types'
import type { ConversationController } from '@deepseek-ai/dsh-client-ui-conversation/client'
import { RELAY_PROVIDER_ID, RELAY_STATUS_PATH, type RelayStatusResponse } from '../relay-protocol.ts'
import { postRelay } from './relay-client.ts'

export const RELAY_SIGN_IN_REQUIRED_EVENT = 'dsh-relay-sign-in-required'

type ConversationSender = Pick<ConversationController, 'sendSession'>

// This check only offers sign-in guidance. The host enforces authorization.
// Never hold a queued message for an unresponsive model directory or key vault.
const PREFLIGHT_TIMEOUT_MS = 2_500

function selectionOf(session: SessionFace) {
  // Agent host state uses { pending, lastUsed }; its public wire view exposes
  // `next: pending ?? lastUsed`. SessionFace stores that wire view, matching
  // the official browser model directory's `projected.next` read.
  return (session.projections.faceOf('modelSelection').getSnapshot() as { readonly next: ModelSelection | null } | undefined)?.next
}

export function installRelaySendGuard(
  service: unknown,
  doc: Document,
  notSignedIn: () => string,
  readStatus: (signal: AbortSignal) => Promise<RelayStatusResponse> = signal => postRelay<RelayStatusResponse>(RELAY_STATUS_PATH, {}, signal),
  readSelection: (session: SessionFace) => ModelSelection | null | undefined | Promise<ModelSelection | null | undefined> = selectionOf,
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
      let needsSignIn = false
      try {
        const selected = await Promise.race([readSelection(session), stopped])
        if (active && !check.aborted && selected?.provider === RELAY_PROVIDER_ID) {
          const status = await Promise.race([readStatus(check), stopped])
          if (status && (!status.configured || status.sync?.error === 'relay-auth') && !check.aborted) {
            // A known authorization failure must keep the draft intact if
            // the directory stalls. Honor a newer explicit session choice.
            needsSignIn = true
            try {
              const latest = await Promise.race([readSelection(session), stopped])
              if (!check.aborted) needsSignIn = latest?.provider === RELAY_PROVIDER_ID
            } finally {
              if (needsSignIn) {
                const explicit = selectionOf(session)
                if (explicit) needsSignIn = explicit.provider === RELAY_PROVIDER_ID
              }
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
      if (active && needsSignIn) {
        doc.dispatchEvent(new Event(RELAY_SIGN_IN_REQUIRED_EVENT))
        return { kind: 'error', text: notSignedIn() }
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
