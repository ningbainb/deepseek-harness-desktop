import { memo, useMemo, useState } from 'react'
import type { ISessions, PropsLocale, PropsRuntime, SessionEventLikeEntry } from './settings-sdk-adapter.ts'
import { RELAY_KEYS_URL, RELAY_PROVIDER_ID, RELAY_WALLET_URL } from '../relay-protocol.ts'
import { deliveryUncertain, relayRejection, reportedOutput, type RelayRejection } from '../core/relay-delivery.ts'
import type { RelayLocaleKey } from './locales.ts'
import { lastUsedProvider, recordedProvider } from './relay-auth-failures.ts'
import { useRelayBrowser } from './use-relay-browser.ts'
import { SettingsPanel } from './SafePluginBoundary.tsx'
import css from './relay-onboarding.module.css'

type Reply = { text: string; reported?: boolean; rejection?: Exclude<RelayRejection, 'auth'> }

/** The live bubble is retired on failure. Only recover the last failed
 * attempt from the local log, never reasoning, tools or a discarded retry. */
export function readRelayInterruption(
  entries: readonly SessionEventLikeEntry[], turn: number, endSeq: number, lastUsed?: string,
): Reply | undefined {
  let reply: Reply | undefined
  for (let i = entries.length - 1; i >= 0; i--) {
    const { event } = entries[i]
    if (event.seq >= endSeq) {
      // A later route is not evidence about an older interrupted turn.
      if (recordedProvider(event)) lastUsed = undefined
      continue
    }
    if (reply) {
      // A request header may be reused across turns. Never use the model
      // currently selected in the composer to attribute a historical reply.
      const provider = recordedProvider(event)
      if (provider) return provider === RELAY_PROVIDER_ID ? reply : undefined
      continue
    }
    if (event.type === 'turn/start' || event.type === 'step/start' || event.type === 'assistant/message'
      || event.type === 'llm/retry-started') return
    if (event.type !== 'assistant/attempt') continue
    if (event.data.turn !== turn) return
    const { stream } = event.data
    const last = stream.at(-1)
    if (last?.type !== 'chunk' || last.chunk.type !== 'finish') return
    const reason = last.chunk.reason
    if (reason.kind !== 'error' && reason.kind !== 'tool-calls') return
    const parts: string[] = []
    let reported = false
    for (const item of stream) {
      if (item.type === 'text-chunks') parts.push(item.texts.join(''))
      else if (item.type === 'chunk') {
        const { chunk } = item
        if (chunk.type === 'text-delta') parts.push(chunk.text)
        if (chunk.type === 'usage' && reportedOutput(chunk.usage)) reported = true
        if (reason.kind === 'tool-calls' && chunk.type === 'block-end' && chunk.block.type === 'tool-call') return
      }
    }
    const text = parts.join('')
    if (text.trim()) reply = { text }
    else if (reported) reply = { text: '', reported }
    else if (reason.kind === 'error') {
      const rejection = relayRejection(reason.failure)
      if (rejection && rejection !== 'auth') reply = { text: '', rejection }
      else if (deliveryUncertain(reason.failure)) reply = { text: '' }
      else return
    }
    else return
  }
  if (lastUsed === RELAY_PROVIDER_ID) return reply
}

type ReplyProps = PropsRuntime<'conversation.chat.turnTail'> & PropsLocale<'relay-onboarding'> & {
  sessions: Pick<ISessions, 'binding'>
}

export const RelayInterruptedReply = memo(function RelayInterruptedReply(props: ReplyProps) {
  const end = props.turn.end
  if (end?.data.reason.kind !== 'error') return null
  return <SettingsPanel id="relay-interrupted-reply" key={props.sessionId + ':' + end.seq} t={props.t}>
    <FailedAttempt {...props} />
  </SettingsPanel>
})

function FailedAttempt({ sessionId, sessions, turn, t }: ReplyProps) {
  const end = turn.end
  const binding = sessions.binding(sessionId)
  const reply = useMemo(() => {
    if (!binding || !end) return
    const window = binding.eventSource.getSnapshot()
    return readRelayInterruption(window.entries, turn.turn, end.seq, window.hasMore ? lastUsedProvider(binding) : undefined)
  }, [binding, turn.turn, end])
  return reply ? <RelayReplyPanel {...reply} t={t} /> : null
}

export function RelayReplyPanel({ text, reported, rejection, t }: Reply & { t: (key: RelayLocaleKey) => string }) {
  const [feedback, setFeedback] = useState<RelayLocaleKey>()
  const [error, setError] = useState<string>()
  const openBrowser = useRelayBrowser(t('errorOpenBrowser'), setError)
  if (rejection) {
    const account = rejection === 'account-quota'
    return <div className={css.interruption} data-dsh-relay-rejection={rejection} role="status">
      <div>{t(account ? 'accountQuota' : rejection === 'key-quota' ? 'keyQuota' : 'keyPermission')}</div>
      <button type="button" onClick={() => openBrowser(account ? RELAY_WALLET_URL : RELAY_KEYS_URL)}>
        {t(account ? 'checkBalance' : 'manageKeys')}
      </button>
      {error && <span>{error}</span>}
    </div>
  }
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text)
      setFeedback('interruptedCopied')
    } catch {
      setFeedback('interruptedCopyFailed')
    }
  }
  return (
    <div className={css.interruption} data-dsh-relay-interruption="">
      {text && <details>
        <summary>{t('interruptedView')}</summary>
        <pre tabIndex={0}>{text}</pre>
        <button type="button" onClick={() => { void copy() }}>{t('interruptedCopy')}</button>
        <span role="status">{feedback && t(feedback)}</span>
      </details>}
      <div>{t(text ? 'interruptedCaution' : reported ? 'interruptedReported' : 'interruptedUnknown')}</div>
    </div>
  )
}
