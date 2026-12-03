import type { Context } from '@deepseek-ai/cordis'
import { decorateMethod } from '../core/service-method.ts'
import { scanDlp, redactDlp, defaultRules, type Finding } from '../core/dlp-scanner.ts'
import type { PrivacyPolicy } from '../core/types.ts'
import type { Translate } from './locales.ts'
import { privacyRequest } from './api.ts'
import styles from './privacy-composer.module.css'

interface SessionFace { sessionId: string }
type Send = (session: SessionFace, text: string, ids: readonly string[], mode: string, signal?: AbortSignal, accept?: () => void) => Promise<{kind: 'success' | 'error'; text?: string}>
type Decision = 'redacted' | 'sent-original' | 'cancelled'
type DialogKey = Extract<Parameters<Translate>[0], `dlpDialog.${string}`> extends `dlpDialog.${infer K}` ? K : never
type Label = (key: DialogKey) => string

function button(text: string, action: () => void) {
  const b = document.createElement('button')
  b.type = 'button'
  b.textContent = text
  b.onclick = action
  return b
}

function confirmFindings(text: string, findings: Finding[], signal: AbortSignal, label: Label): Promise<Decision> {
  if (signal.aborted) return Promise.resolve('cancelled')
  const dialog = document.createElement('dialog')
  dialog.className = styles.dialog
  dialog.setAttribute('aria-label', label('title'))
  const heading = document.createElement('h3')
  heading.textContent = label('title')
  dialog.append(heading)
  const list = document.createElement('ul')
  for (const [index, hit] of findings.slice(0, 30).entries()) {
    const item = document.createElement('li')
    const masked = document.createElement('mark')
    masked.textContent = '[••••]'
    const before = text.slice(Math.max(hit.start - 12, findings[index - 1]?.end ?? 0), hit.start)
    const after = text.slice(hit.end, Math.min(hit.end + 12, findings[index + 1]?.start ?? text.length))
    item.append(label(hit.rule) + ' · ' + before, masked, after)
    list.append(item)
  }
  dialog.append(list)
  return new Promise(resolve => {
    const cancel = () => finish('cancelled')
    function finish(decision: Decision) {
      signal.removeEventListener('abort', cancel)
      dialog.close()
      dialog.remove()
      resolve(decision)
    }
    const back = button(label('cancel'), cancel)
    dialog.append(button(label('redact'), () => finish('redacted')), button(label('original'), () => finish('sent-original')), back)
    dialog.oncancel = event => { event.preventDefault(); cancel() }
    signal.addEventListener('abort', cancel, { once: true })
    document.body.append(dialog)
    dialog.showModal()
    back.focus()
  })
}

async function authorizeOriginal(sessionId: string, text: string) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  const hex = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')
  await privacyRequest('authorize-prompt', 'POST', { sessionId, digest: hex })
}

function showNotice(label: Label, text: string, mappings?: Map<string, string>) {
  const notice = document.createElement('aside')
  notice.className = styles.notice
  notice.setAttribute('role', 'status')
  notice.append(text)
  const dismiss = () => { clearTimeout(timer); notice.remove(); mappings?.clear() }
  const timer = setTimeout(dismiss, mappings ? 120000 : 6000)
  if (mappings) notice.append(button(label('reveal'), () => {
    const list = document.createElement('pre')
    list.textContent = [...mappings].map(([token, value]) => token + ' = ' + value).join('\n')
    notice.replaceChildren(list, button(label('close'), dismiss))
  }))
  notice.append(button(label('close'), dismiss))
  document.body.append(notice)
  return dismiss
}

export function installPrivacyComposer(ctx: Context): void {
  const label: Label = key => (ctx as unknown as { locale: { bind(ns: string): Translate } }).locale.bind('privacy-shield')(`dlpDialog.${key}`)
  const context = ctx as unknown as { inject(names: string[], callback: (child: Context) => void): void }
  context.inject(['conversation'], child => {
    const conversation = (child as unknown as { get(name: string): {sendSession: Send} }).get('conversation')
    let dismiss: (() => void) | undefined
    const lifetime = new AbortController()
    child.effect(() => {
      const restore = decorateMethod(conversation, 'sendSession', original => async function (this: typeof conversation, session, text, ids, mode, callerSignal, accept) {
        const signal = callerSignal ? AbortSignal.any([callerSignal, lifetime.signal]) : lifetime.signal
        const record = (decision: string) => { void privacyRequest('dlp-event', 'POST', { decision }).catch(() => {}) }
        // Ordinary messages need neither a profile read nor a connection to the management route.
        if (!scanDlp(text, { ...defaultRules, highEntropy: true, piiAndInternalNet: true }).length) return original.call(this, session, text, ids, mode, callerSignal, accept)
        const policy = await privacyRequest<{dlp: PrivacyPolicy['dlp']; loopback: boolean; hostProjection?: boolean}>('send-policy?sessionId=' + encodeURIComponent(session.sessionId))
          .catch(() => ({ dlp: { rules: defaultRules, mode: 'warn-confirm', bypassForLoopbackModels: false }, loopback: false, hostProjection: false }))
        if (signal.aborted) return { kind: 'error' }
        const hits = policy.dlp.mode === 'off' ? [] : scanDlp(text, policy.dlp.rules)
        if (hits.length && policy.loopback && policy.dlp.bypassForLoopbackModels) {
          dismiss?.()
          dismiss = showNotice(label, label('local'))
          record('loopback-bypass')
        } else if (hits.length) {
          const decision = policy.dlp.mode === 'reversible-redact' ? 'redacted' : await confirmFindings(text, hits, signal, label)
          record(decision)
          if (decision === 'cancelled' || signal.aborted) return { kind: 'error' }
          if (decision === 'sent-original' && policy.hostProjection) {
            await authorizeOriginal(session.sessionId, text).catch(() => {})
            if (signal.aborted) return { kind: 'error' }
          } else if (decision === 'redacted') {
            dismiss?.()
            if (policy.hostProjection && policy.dlp.mode === 'reversible-redact') {
              dismiss = showNotice(label, label('masked'))
              return original.call(this, session, text, ids, mode, callerSignal, accept)
            }
            const mapping = new Map<string, string>()
            text = redactDlp(text, hits, mapping)
            dismiss = showNotice(label, label('masked'), mapping)
          }
        }
        return original.call(this, session, text, ids, mode, callerSignal, accept)
      })
      return () => { lifetime.abort(); dismiss?.(); restore() }
    })
  })
}
