import { useEffect, useId, useRef, useState, type ReactNode } from 'react'

import type { AsideMessageKey } from './aside-messages.ts'

export type AsideMode = 'side' | 'btw'
export interface AsideRequest { mode: AsideMode; question: string }
export function parseAsideCommand(text: string): AsideRequest | undefined {
  const match = /^\/(side|btw)(?:\s+([\s\S]*))?$/.exec(text.trim())
  return match ? { mode: match[1] as AsideMode, question: match[2] ?? '' } : undefined
}

export function openSessionAside(sessionId: string, request: AsideRequest): boolean {
  return !window.dispatchEvent(new CustomEvent('dsh:open-session-aside', {
    cancelable: true, detail: { sessionId, ...request },
  }))
}

export function useAsideRequest(sessionId: string) {
  const [request, setRequest] = useState<(AsideRequest & { sessionId: string })>()
  useEffect(() => {
    const receive = (event: Event) => {
      const data = (event as CustomEvent).detail
      if (!sessionId || data?.sessionId !== sessionId || (data.mode !== 'side' && data.mode !== 'btw')
        || (data.question !== undefined && (typeof data.question !== 'string' || data.question.length > 2400))) return
      setRequest({ sessionId, mode: data.mode, question: data.question ?? '' })
      event.preventDefault()
    }
    window.addEventListener('dsh:open-session-aside', receive)
    return () => window.removeEventListener('dsh:open-session-aside', receive)
  }, [sessionId])
  return [request?.sessionId === sessionId ? request : undefined, setRequest] as const
}
export function asideErrorKind(code: unknown): 'review' | 'unavailable' | 'failed' {
  return code === 'aside-privacy-review' ? 'review' : code === 'aside-privacy-unavailable' ? 'unavailable' : 'failed'
}

export interface AsideLine { role: 'user' | 'assistant'; text: string }
export function SessionAside({ mode, sessionId, answer, copy, initial, question = '', remember, close, className, closeIcon }: {
  className?: string | undefined; closeIcon?: ReactNode
  mode: AsideMode; sessionId: string; copy(key: AsideMessageKey): string
  answer(payload: { sessionId: string; mode: AsideMode; question: string; history: AsideLine[]; context?: 'question-only' }, signal: AbortSignal): Promise<{ text: string }>
  initial: AsideLine[]; question?: string; remember(lines: AsideLine[]): void; close(): void
}) {
  const titleId = useId()
  const descriptionId = useId()
  const dialog = useRef<HTMLDialogElement>(null)
  const questionInput = useRef<HTMLTextAreaElement>(null)
  const transcript = useRef<HTMLElement>(null)
  const controller = useRef<AbortController | null>(null)
  const [draft, setDraft] = useState(question)
  const [lines, setLines] = useState<AsideLine[]>(mode === 'side' ? initial : [])
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<'review' | 'unavailable' | 'failed'>()
  const [onlyQuestion, setOnlyQuestion] = useState(false)
  useEffect(() => {
    const el = dialog.current
    if (el && !el.open) {
      el.showModal()
      questionInput.current?.focus({ preventScroll: true })
    }
    return () => { controller.current?.abort(); el?.close() }
  }, [])
  useEffect(() => {
    const history = transcript.current
    if (history) history.scrollTop = history.scrollHeight
  }, [lines])
  async function ask() {
    if (!draft.trim() || controller.current) return
    const attempt = new AbortController()
    controller.current = attempt
    setPending(true)
    setError(undefined)
    const payload = { sessionId, mode, question: draft, ...(onlyQuestion ? { context: 'question-only' as const } : {}), history: mode === 'side' && !onlyQuestion
      ? lines.slice(-6).map(line => ({ ...line, text: line.text.slice(0, 2048) })) : [] }
    const signal = AbortSignal.any([attempt.signal, AbortSignal.timeout(50_000)])
    try {
      const value = await answer(payload, signal)
      if (!value || typeof value.text !== 'string' || !value.text.trim()) throw new Error('unavailable')
      if (attempt.signal.aborted) return
      const next: AsideLine[] = [...(mode === 'side' ? lines : []).slice(-18), { role: 'user', text: draft }, { role: 'assistant', text: value.text }]
      setLines(next)
      if (mode === 'side') remember(next)
      setDraft('')
    } catch (cause) { if (!attempt.signal.aborted) setError(asideErrorKind(cause instanceof Error ? cause.message : undefined)) }
    finally { controller.current = null; if (!attempt.signal.aborted) setPending(false) }
  }
  return <dialog className={className} data-dsh-session-aside="" ref={dialog} aria-labelledby={titleId}
    aria-describedby={onlyQuestion ? undefined : descriptionId} onCancel={event => { event.preventDefault(); close() }}>
    <header>
      <h2 id={titleId}>{copy(`aside.${mode}`)}</h2>
      <button type="button" aria-label={copy('aside.close')} title={copy('aside.close')} onClick={close}>{closeIcon ?? copy('aside.close')}</button>
    </header>
    {!onlyQuestion && <p id={descriptionId}>{copy('aside.info')}</p>}
    <section ref={transcript} aria-live="polite" aria-relevant="additions">
      {lines.map((line, index) => <p key={index} data-role={line.role}>{line.text}</p>)}
    </section>
    {error && <p role="alert">{copy(`aside.${error}`)}</p>}
    {(error === 'review' || onlyQuestion) && <label>
      <input type="checkbox" checked={onlyQuestion} disabled={pending} onChange={event => setOnlyQuestion(event.target.checked)} />
      {copy('aside.onlyQuestion')}
    </label>}
    <form onSubmit={event => { event.preventDefault(); void ask() }}>
      <textarea ref={questionInput} aria-label={copy('aside.question')} placeholder={copy('aside.question')} maxLength={2400}
        readOnly={pending} value={draft} onChange={event => setDraft(event.target.value)} />
      <button type="submit" disabled={pending || !draft.trim()}>{pending ? copy('aside.busy') : copy('aside.ask')}</button>
    </form>
  </dialog>
}
