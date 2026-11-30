import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'

import type { AsideMessageKey } from './aside-messages.ts'

export type AsideMode = 'side' | 'btw'
export interface AsideRequest { mode: AsideMode; question: string; quote?: string | undefined }
type ScopedAside = AsideRequest & { sessionId: string }
type OpenAside = ScopedAside & { id: number; focusRequest: number; conflict: boolean }
export function parseAsideCommand(text: string): AsideRequest | undefined {
  const match = /^\/(side|btw)(?:\s+([\s\S]*))?$/.exec(text.trim())
  return match ? { mode: match[1] as AsideMode, question: match[2] ?? '' } : undefined
}

export function openSessionAside(sessionId: string, request: AsideRequest): boolean {
  return !window.dispatchEvent(new CustomEvent('dsh:open-session-aside', {
    cancelable: true, detail: { sessionId, ...request },
  }))
}

export function useAsideRequest(sessionId: string, canOpen?: () => boolean) {
  const [request, renderRequest] = useState<OpenAside>()
  const active = useRef<OpenAside | undefined>(undefined)
  const editing = useRef(false)
  const nextId = useRef(0)
  const setRequest = useCallback((incoming?: ScopedAside) => {
    const current = active.current
    let next: OpenAside | undefined
    let accepted = true
    if (incoming) {
      if (!sessionId || incoming.sessionId !== sessionId || canOpen?.() === false) return false
      const resume = current?.mode === incoming.mode && !incoming.question && !incoming.quote
      if (current?.sessionId === sessionId && (resume || editing.current)) {
        accepted = resume
        next = { ...current, focusRequest: current.focusRequest + 1, conflict: !accepted }
      } else {
        next = { ...incoming, id: ++nextId.current, focusRequest: 0, conflict: false }
      }
    }
    active.current = next
    renderRequest(next)
    return accepted
  }, [sessionId, canOpen])
  const setEditing = useCallback((value: boolean) => { editing.current = value }, [])
  useEffect(() => {
    const receive = (event: Event) => {
      const data = (event as CustomEvent).detail
      if (event.defaultPrevented || !sessionId || data?.sessionId !== sessionId || (data.mode !== 'side' && data.mode !== 'btw')
        || (data.question !== undefined && (typeof data.question !== 'string' || data.question.length > 2400))
        || (data.quote !== undefined && (typeof data.quote !== 'string' || !data.quote.trim() || data.quote.length > 800))) return
      if (setRequest({ sessionId, mode: data.mode, question: data.question ?? '', quote: data.quote })) event.preventDefault()
    }
    window.addEventListener('dsh:open-session-aside', receive)
    return () => window.removeEventListener('dsh:open-session-aside', receive)
  }, [sessionId, setRequest])
  return [request?.sessionId === sessionId ? request : undefined, setRequest, setEditing] as const
}
export function asideErrorKind(code: unknown): 'review' | 'unavailable' | 'failed' {
  return code === 'aside-privacy-review' ? 'review' : code === 'aside-privacy-unavailable' ? 'unavailable' : 'failed'
}

export interface AsideLine { role: 'user' | 'assistant'; text: string }
export function SessionAside({ mode, sessionId, answer, copy, initial, question = '', quote, remember, close, className, closeIcon,
  inline = false, enterToSend = true, focusRequest = 0, conflict = false, onEditingChange }: {
  className?: string | undefined; closeIcon?: ReactNode
  mode: AsideMode; sessionId: string; copy(key: AsideMessageKey): string
  inline?: boolean; enterToSend?: boolean; focusRequest?: number; conflict?: boolean
  quote?: string | undefined; onEditingChange?(editing: boolean): void
  answer(payload: { sessionId: string; mode: AsideMode; question: string; quote?: string; history: AsideLine[]; context?: 'question-only' }, signal: AbortSignal): Promise<{ text: string }>
  initial: AsideLine[]; question?: string; remember(lines: AsideLine[]): void; close(): void
}) {
  const titleId = useId()
  const dialog = useRef<HTMLDialogElement>(null)
  const questionInput = useRef<HTMLTextAreaElement>(null)
  const transcript = useRef<HTMLElement>(null)
  const controller = useRef<AbortController | null>(null)
  const [draft, setDraft] = useState(question)
  const [excerpt, setExcerpt] = useState(quote)
  const [lines, setLines] = useState<AsideLine[]>(mode === 'side' ? initial : [])
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<'review' | 'unavailable' | 'failed'>()
  const [onlyQuestion, setOnlyQuestion] = useState(false)
  useEffect(() => {
    const el = dialog.current
    if (el && !el.open) el.showModal()
    return () => { controller.current?.abort(); el?.close() }
  }, [])
  useLayoutEffect(() => {
    onEditingChange?.(Boolean(draft || excerpt || pending))
    return () => onEditingChange?.(false)
  }, [draft, excerpt, pending, onEditingChange])
  useEffect(() => { questionInput.current?.focus({ preventScroll: true }) }, [focusRequest])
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
    const payload: Parameters<typeof answer>[0] = { sessionId, mode, question: draft, ...(onlyQuestion ? { context: 'question-only' } : excerpt ? { quote: excerpt } : {}), history: mode === 'side' && !onlyQuestion
      ? lines.slice(-6).map(line => ({ ...line, text: line.text.slice(0, 2048) })) : [] }
    const signal = AbortSignal.any([attempt.signal, AbortSignal.timeout(50_000)])
    try {
      const value = await answer(payload, signal)
      if (!value || typeof value.text !== 'string' || !value.text.trim()) throw new Error('unavailable')
      if (attempt.signal.aborted) return
      const userText = payload.quote ? `${payload.quote.split('\n').map(line => '> ' + line).join('\n')}\n\n${draft}` : draft
      const next: AsideLine[] = [...(mode === 'side' ? lines : []).slice(-18), { role: 'user', text: userText }, { role: 'assistant', text: value.text }]
      setLines(next)
      if (mode === 'side') remember(next)
      setDraft('')
      setExcerpt(undefined)
    } catch (cause) { if (!attempt.signal.aborted) setError(asideErrorKind(cause instanceof Error ? cause.message : undefined)) }
    finally { controller.current = null; if (!attempt.signal.aborted) setPending(false) }
  }
  const content = <>
    <header>
      <h2 id={titleId}>{copy(`aside.${mode}`)}</h2>
      <small>{copy(onlyQuestion ? 'aside.onlyQuestion' : 'aside.info')}</small>
      <button type="button" aria-label={copy('aside.close')} title={copy('aside.close')} onClick={close}>{closeIcon ?? copy('aside.close')}</button>
    </header>
    <section ref={transcript} aria-live="polite" aria-relevant="additions">
      {lines.map((line, index) => <p key={index} data-role={line.role}>{line.text}</p>)}
    </section>
    {error && <p role="alert">{copy(`aside.${error}`)}</p>}
    {conflict && !error && <p role="status">{copy('aside.finishDraft')}</p>}
    {(error === 'review' || onlyQuestion) && <label>
      <input type="checkbox" checked={onlyQuestion} disabled={pending} onChange={event => setOnlyQuestion(event.target.checked)} />
      {copy('aside.onlyQuestion')}
    </label>}
    {excerpt && !onlyQuestion && <blockquote data-dsh-aside-quote="">
      <span>{excerpt}</span>
      <button type="button" disabled={pending} aria-label={copy('aside.removeQuote')} onClick={() => setExcerpt(undefined)}>
        {closeIcon ?? copy('aside.removeQuote')}
      </button>
    </blockquote>}
    <form onSubmit={event => { event.preventDefault(); void ask() }}>
      <textarea ref={questionInput} rows={1} aria-label={copy('aside.question')} placeholder={copy(excerpt && !onlyQuestion ? 'aside.aboutQuote' : lines.length && mode === 'side' ? 'aside.followUp' : 'aside.placeholder')} maxLength={2400}
        enterKeyHint={enterToSend ? 'send' : 'enter'} onKeyDown={event => {
          if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
          if (enterToSend && event.key === 'Enter' && !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey) {
            event.preventDefault()
            event.stopPropagation()
            if (!event.repeat) void ask()
          }
        }}
        readOnly={pending} value={draft} onChange={event => setDraft(event.target.value)} />
      <button type="submit" disabled={pending || !draft.trim()}>{pending ? copy('aside.busy') : copy('aside.ask')}</button>
    </form>
  </>
  return inline
    ? <section role="region" className={className} data-dsh-session-aside="" aria-labelledby={titleId}
        onKeyDown={event => {
          if (event.key === 'Escape' && !event.nativeEvent.isComposing && event.nativeEvent.keyCode !== 229) {
            event.preventDefault()
            event.stopPropagation()
            close()
          }
        }}>{content}</section>
    : <dialog ref={dialog} className={className} data-dsh-session-aside="" aria-labelledby={titleId}
        onCancel={event => { event.preventDefault(); close() }}>{content}</dialog>
}
