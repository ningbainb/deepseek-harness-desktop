import { useEffect, useState, useSyncExternalStore, type ReactNode } from 'react'
import { Button, IconChevronDownOutlineRegular, IconDownloadOutlineRegular, IconShareOutlineMedium, Input, Modal, Tooltip, type PropsLocale, type PropsRuntime, type TranslateNS } from './sdk-adapter.ts'
import { downloadDiagram } from './diagram-export.ts'
import { renderShare, type ShareFormat } from './share-export.ts'
import type { readShare } from './share-reader.ts'
import { selectShareRows, type ReplayRow } from './share-transcript.ts'
import css from './share.module.css'

type Props = PropsLocale<'chat-artifacts'> & PropsRuntime<'conversation.chat.assistant-actions'>
type Read = (sessionId: Props['sessionId'], messageId: string, whole: boolean, signal: AbortSignal) => ReturnType<typeof readShare>
type Translate = TranslateNS<'chat-artifacts'>
type Scope = 'single' | 'range' | 'all'
type Snapshot = Awaited<ReturnType<typeof readShare>>

function rowTitle(row: ReplayRow, t: Translate): string {
  const title = t(`share.${row.kind}`)
  if (row.changes) return title + ' · ' + t('share.files', row.changes) + ' (+' + row.changes.added + ' / -' + row.changes.deleted + ')'
  return row.durationMs === undefined ? title : title + ' · ' + t('share.duration', { ms: row.durationMs })
}

export function createShareSelection() {
  let current: Pick<Props, 'sessionId' | 'messageId'> | undefined
  const listeners = new Set<() => void>()
  return {
    get: () => current,
    select(value?: typeof current) { current = value; for (const listener of listeners) listener() },
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener) } },
  }
}
type Selection = ReturnType<typeof createShareSelection>

export function ConversationShare({ sessionId, messageId, t, selection }: Props & { selection: Selection }) {
  return <Tooltip label={t('share.title')} portal><button type="button" aria-label={t('share.title')} aria-haspopup="dialog" data-dsh-share-message=""
    className={css.trigger} onClick={() => selection.select({ sessionId, messageId })}><IconShareOutlineMedium aria-hidden="true" /></button></Tooltip>
}

export function ShareOverlay({ selection, t, read }: { selection: Selection; t: Translate; read: Read }) {
  const selected = useSyncExternalStore(selection.subscribe, selection.get, selection.get)
  return selected ? <ShareDialog key={selected.sessionId + '/' + selected.messageId} {...selected} t={t} read={read}
    close={() => selection.select()} /> : null
}

function SelectField({ label, children }: { label: string; children: ReactNode }) {
  return <label className={css.field}><span>{label}</span><span className={css.selectWrap}>
    {children}<IconChevronDownOutlineRegular size={12} aria-hidden="true" />
  </span></label>
}

function ShareDialog({ sessionId, messageId, t, read, close }: Pick<Props, 'sessionId' | 'messageId' | 't'> & { read: Read; close: () => void }) {
  const [scope, setScope] = useState<Scope>('single')
  return <Modal open title={t('share.title')} closeLabel={t('card.close')} onClose={close}
    className={css.dialog} contentClassName={css.scrollContent}>
    <div className={css.panel}>
      <SelectField label={t('share.scope')}><select data-modal-autofocus="" value={scope} onChange={event => setScope(event.currentTarget.value as Scope)}>
        {(['single', 'range', 'all'] as const).map(value => <option key={value} value={value}>{t(`share.${value}`)}</option>)}
      </select></SelectField>
      <SharePreview key={sessionId + '/' + messageId + '/' + scope} {...{ sessionId, messageId, scope, t, read }} />
    </div>
  </Modal>
}

function SharePreview({ sessionId, messageId, scope, t, read }: Pick<Props, 'sessionId' | 'messageId' | 't'> & { scope: Scope; read: Read }) {
  const [snapshot, setSnapshot] = useState<Snapshot>()
  const [failed, setFailed] = useState('')
  const [attempt, setAttempt] = useState(0)
  const [first, setFirst] = useState('1')
  const [last, setLast] = useState('1')
  const [format, setFormat] = useState<ShareFormat>('markdown')
  const [visible, setVisible] = useState(40)
  const [downloadError, setDownloadError] = useState(false)
  useEffect(() => {
    const controller = new AbortController()
    setFailed('')
    void read(sessionId, messageId, scope !== 'single', controller.signal).then(result => {
      if (controller.signal.aborted) return
      const messages = result.rows.filter(({ row }) => row.kind === 'assistant' || row.kind === 'user')
      const index = messages.findIndex(item => item.messageId === messageId)
      if (!messages.length || index < 0) { setFailed('no-visible-message'); return }
      setFirst(String(index + 1))
      setLast(String(index + 1))
      setSnapshot(result)
    }).catch((error: unknown) => {
      if (!controller.signal.aborted) setFailed(error instanceof Error ? error.name : 'unavailable')
    })
    return () => controller.abort()
  }, [sessionId, messageId, scope, read, attempt])
  if (failed) return <div className={css.feedback} role="alert" data-dsh-share-error={failed}>{t('share.unavailable')} <Button size="sm" onClick={() => setAttempt(attempt + 1)}>{t('share.retry')}</Button></div>
  if (!snapshot) return <p className={css.hint} role="status">{t('share.loading')}</p>
  const messages = snapshot.rows.filter(({ row }) => row.kind === 'assistant' || row.kind === 'user')
  const start = Number(first), end = Number(last)
  const valid = Number.isSafeInteger(start) && Number.isSafeInteger(end) && start >= 1 && end >= start && end <= messages.length
  const rows = scope !== 'range' ? snapshot.rows.map(item => item.row) : valid
    ? selectShareRows(snapshot.rows, messages[start - 1]!.seq, messages[end - 1]!.seq) : []
  return <>
    {scope === 'range' && <div className={css.range}>
      <label>{t('share.from')}<Input className={css.number} type="number" min={1} max={messages.length} value={first} onChange={e => setFirst(e.currentTarget.value)} /></label>
      <label>{t('share.to')}<Input className={css.number} type="number" min={start} max={messages.length} value={last} onChange={e => setLast(e.currentTarget.value)} /></label>
      <span className={css.hint}>{t('share.total', { count: messages.length })}</span>
    </div>}
    {snapshot.checkpointError && <p className={css.hint} role="status">{t('share.noCheckpoints')}</p>}
    <section className={css.preview}>
      <h3>{t('share.preview')}</h3>
      {scope === 'range' && !valid && <p className={css.hint} role="status">{t('share.invalidRange', { count: messages.length })}</p>}
      <ol className={css.timeline} aria-label={t('share.preview')} data-dsh-share-preview="">
        {rows.slice(0, visible).map((row, index) => <li key={index} data-kind={row.kind}>
          <div className={css.rowHead}><strong>{rowTitle(row, t)}</strong> <time dateTime={new Date(row.time).toISOString()}>{new Date(row.time).toLocaleString()}</time></div>
          {row.text && <pre>{row.text}</pre>}
          {row.checkpoint && <code>{row.checkpoint}</code>}
        </li>)}
      </ol>
      {visible < rows.length && <Button size="sm" onClick={() => setVisible(visible + 40)}>{t('share.more')}</Button>}
    </section>
    <div className={css.footer}><SelectField label={t('share.format')}><select value={format} onChange={event => setFormat(event.currentTarget.value as ShareFormat)}>
      <option value="markdown">Markdown</option><option value="html">HTML</option><option value="json">JSON</option>
      <option value="portable">{t('share.portable')}</option>
    </select></SelectField>
    <Button variant="primary" icon={<IconDownloadOutlineRegular size={16} aria-hidden="true" />} disabled={!rows.length} onClick={() => {
      try {
        const result = renderShare(rows, format, { title: t('share.title'), timeline: t('share.preview'), data: t('share.data'), row: item => rowTitle(item, t) })
        downloadDiagram(result.name, new Blob([result.content], { type: result.mime }))
        setDownloadError(false)
      } catch { setDownloadError(true) }
    }}>{t('share.save')}</Button></div>
    {downloadError && <p className={css.feedback} role="alert">{t('share.downloadFailed')}</p>}
  </>
}
