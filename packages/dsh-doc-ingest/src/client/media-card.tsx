import { useEffect, useRef, useState, type FormEvent } from 'react'
import type { ChatNode, ChatSnapshot, PropsLocale, PropsRuntime, ToolCallBlock } from './sdk-adapter.ts'
import {
  MEDIA_API, MEDIA_HEADER, MEDIA_IMAGE_TOOL, MEDIA_PDF_TOOL, readMediaPasswordRequest, readMediaReceipt,
  type MediaPasswordRequest, type MediaReceipt,
} from '../core/media-protocol.ts'
import type { MediaMeasure } from '../core/media-types.ts'
import css from './media-card.module.css'

type Locale = PropsLocale<'dsh-doc-media'>
type Result = MediaPasswordRequest | MediaReceipt
type Tail = PropsRuntime<'conversation.chat.turnTail'> & Locale

interface NativeMedia {
  openWorkspaceFile?(request: { root: string; path: string; reveal: true }): Promise<{ opened?: boolean }>
}

const empty: readonly Result[] = []
const indexed = new WeakMap<ChatSnapshot, ReadonlyMap<number, readonly Result[]>>()

function mediaResults(snapshot: ChatSnapshot): ReadonlyMap<number, readonly Result[]> {
  const existing = indexed.get(snapshot)
  if (existing) return existing
  const results = new Map<number, Result[]>()
  function visit(block: ToolCallBlock, turn: number): void {
    if (!('kind' in block)) return
    if (!block.isError && (block.name === MEDIA_IMAGE_TOOL || block.name === MEDIA_PDF_TOOL)) {
      const record = readMediaReceipt(block.meta) ?? readMediaPasswordRequest(block.meta)
      if (record) {
        const saved = results.get(turn) ?? []
        if (!saved.some(item => item.id === record.id)) saved.push(record)
        results.set(turn, saved)
      }
    }
    for (const child of block.subCalls) visit(child, turn)
  }
  for (const node of snapshot.nodes.values()) {
    const { location } = node
    if (node.kind === 'tool-call' && (location.kind === 'turn' || location.kind === 'step')) {
      visit((node as ChatNode<'tool-call'>).data.root, location.turn.turn)
    }
  }
  indexed.set(snapshot, results)
  return results
}

export function MediaTurnTail({ sessionId, turn, useChat, t }: Tail) {
  const results = useChat(snapshot => mediaResults(snapshot).get(turn.turn) ?? empty,
    (a, b) => a.length === b.length && a.every((item, index) => item === b[index]))
  return results.length ? <div className={css.tail}>
    {results.map(result => <MediaCard key={result.id} result={result} sessionId={sessionId} t={t} />)}
  </div> : null
}

async function request(path: string, options?: RequestInit): Promise<Record<string, unknown>> {
  const response = await fetch(MEDIA_API + path, {
    ...options,
    credentials: 'same-origin',
    cache: 'no-store',
    headers: { [MEDIA_HEADER]: '1', ...(options?.body ? { 'content-type': 'application/json' } : {}) },
  })
  if (!response.ok) throw new Error('Media action is unavailable.')
  return response.json()
}

function displayMeasure(measure: MediaMeasure, t: Locale['t']): string {
  const size = measure.bytes >= 1_000_000 ? (measure.bytes / 1_000_000).toFixed(2) + ' MB'
    : measure.bytes >= 1_000 ? (measure.bytes / 1_000).toFixed(1) + ' KB' : measure.bytes + ' B'
  if (measure.pages !== undefined) return t('pageCount', { pages: measure.pages }) + ' · ' + size
  if (measure.width !== undefined && measure.height !== undefined) return measure.width + ' × ' + measure.height + ' · ' + size
  return size
}

function nativeMedia(): NativeMedia | undefined {
  return (globalThis as typeof globalThis & { dshDesktop?: NativeMedia }).dshDesktop
}

function MediaCard({ result, sessionId, t }: Locale & { result: Result; sessionId: string }) {
  const passwordBox = useRef<HTMLInputElement>(null)
  const pending = 'needsPassword' in result
  const [receipt, setReceipt] = useState<MediaReceipt | undefined>(pending ? undefined : result)
  const [root, setRoot] = useState<string | undefined>()
  const [busy, setBusy] = useState(false)
  const [unavailable, setUnavailable] = useState(false)
  const [error, setError] = useState<'failed' | 'passwordFailed' | undefined>()

  useEffect(() => {
    const cancel = new AbortController()
    const query = new URLSearchParams({ id: result.id, sessionId })
    void request('/status?' + query, { signal: AbortSignal.any([cancel.signal, AbortSignal.timeout(5000)]) }).then(value => {
      if (cancel.signal.aborted) return
      const latest = readMediaReceipt(value.result)
      if (latest) setReceipt(latest)
      if (typeof value.root === 'string') setRoot(value.root)
    }, () => {
      if (pending && !cancel.signal.aborted) setUnavailable(true)
    })
    return () => cancel.abort()
  }, [pending, result.id, sessionId])

  async function submitPassword(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault()
    if (busy || !passwordBox.current || !passwordBox.current.value) return
    const body = JSON.stringify({ sessionId, id: result.id, password: passwordBox.current.value })
    passwordBox.current.value = ''
    setBusy(true)
    setError(undefined)
    try {
      const value = await request('/password', { method: 'POST', body, signal: AbortSignal.timeout(60_000) })
      const latest = readMediaReceipt(value.result)
      if (!latest) throw new Error('Media result is unavailable.')
      setReceipt(latest)
      if (typeof value.root === 'string') setRoot(value.root)
    } catch { setError('passwordFailed') }
    finally { setBusy(false) }
  }

  async function undo(): Promise<void> {
    if (busy || !receipt || receipt.undone) return
    setBusy(true)
    setError(undefined)
    try {
      const body = JSON.stringify({ sessionId, id: result.id })
      const value = await request('/undo', { method: 'POST', body, signal: AbortSignal.timeout(60_000) })
      if (value.undone !== true) throw new Error('Media undo is unavailable.')
      setReceipt({ ...receipt, undone: true })
    } catch { setError('failed') }
    finally { setBusy(false) }
  }

  async function reveal(): Promise<void> {
    const file = receipt?.after[0]
    if (!root || !file || !receipt) return
    setError(undefined)
    try {
      const opened = await nativeMedia()?.openWorkspaceFile?.({ root, path: receipt.folder + '/' + file.filename, reveal: true })
      if (!opened?.opened) throw new Error('Media folder is unavailable.')
    } catch { setError('failed') }
  }

  return <section className={css.card} data-dsh-media-card={result.id}>
    <strong>{t(result.operation)}</strong>
    {!receipt && pending && <div>
      <p className={css.subtitle} title={result.filename}>{result.filename}</p>
      {unavailable ? <p role="status">{t('unavailable')}</p> : <form className={css.password} onSubmit={event => { void submitPassword(event) }}>
        <label>{t('password')}<input ref={passwordBox} type="password" minLength={1} maxLength={127} required autoComplete="off" disabled={busy} /></label>
        <span className={css.subtitle}>{t('passwordHelp')}</span>
        <button type="submit" disabled={busy}>{t(busy ? 'busy' : 'finish')}</button>
      </form>}
    </div>}
    {receipt && !receipt.undone && <>
      <div className={css.comparison}>
        {(['before', 'after'] as const).map(side => <div key={side}><span>{t(side)}</span>
          <ul>{receipt[side].map((file, index) => <li key={index}>
            <span title={file.filename}>{file.filename}</span><span>{displayMeasure(file.measure, t)}</span>
          </li>)}</ul>
        </div>)}
      </div>
      <div className={css.actions}>
        <button type="button" disabled={!root || busy} onClick={() => { void reveal() }}>{t('reveal')}</button>
        <button type="button" disabled={busy} data-dsh-media-undo="" onClick={() => { void undo() }}>{t(busy ? 'busy' : 'undo')}</button>
      </div>
    </>}
    {receipt?.undone && <span role="status" data-dsh-media-undone="">{t('undone')}</span>}
    {error && <span role="alert">{t(error)}</span>}
  </section>
}