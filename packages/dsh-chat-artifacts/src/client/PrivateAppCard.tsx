import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { asObject, McpAppError, type JsonRecord } from '../core/mcp-apps.ts'
import {
  APP_STORAGE_QUOTA, PRIVATE_APP_API, PRIVATE_APP_STATE_KEY, flashcardGrades, nextDueFlashcard, privateAppCardData,
  type FlashcardGrade, type PrivateAppCardData,
} from '../core/private-app.ts'
import type { ChatArtifactsKey } from './locales.ts'
import { PrivateTable, type RowChange } from './PrivateTable.tsx'
import type { TableBatch, TableField, TableRow, TableVersion } from '../core/private-table.ts'
import { readAppState, updateEntry, type AppState, type Entry } from '../core/private-app-state.ts'
import { downloadDiagram } from './diagram-export.ts'
import css from './artifact.module.css'

type Translate = (key: ChatArtifactsKey) => string
const UPDATE = 'dsh-private-app-pin-changed'
// The same table can be open in a conversation and in the sidebar. Only broadcast
// committed changes to these components, never to the page or the transcript.
const rowChanges = new EventTarget()
function publishRows(appId: string, rows: TableRow[], keys: string[]) {
  rowChanges.dispatchEvent(new CustomEvent(appId, { detail: { rows, keys } }))
}
const OWNER_HEADER = { 'x-dsh-private-apps': '1', 'content-type': 'application/json' }
const storageKey = PRIVATE_APP_STATE_KEY
const canUseApps = () => typeof window !== 'undefined' && window.self === window.top && window.location.protocol === 'dsh-runtime:'

async function action(path: string, body?: JsonRecord, signal?: AbortSignal): Promise<unknown> {
  const request = { headers: OWNER_HEADER, signal, cache: 'no-store' as const, credentials: 'same-origin' as const }
  const response = await fetch(PRIVATE_APP_API + path,
    body === undefined ? request : { ...request, method: 'POST', body: JSON.stringify(body) })
  const value = asObject(await response.json())
  if (!response.ok) {
    const error = asObject(value?.error)
    throw new McpAppError(typeof error?.code === 'number' ? error.code : -32000, 'Private app action failed')
  }
  return value?.result
}

export function PrivateAppCard({ initial, t, locked = false, onPending }: {
  initial: PrivateAppCardData; t: Translate; locked?: boolean; onPending?(pending: boolean): void
}) {
  const [app, setApp] = useState(initial)
  const [records, setRecords] = useState<TableRow[]>([])
  const [state, setState] = useState<AppState>({ entries: [] })
  const [revision, setRevision] = useState<string | null>(null)
  const [pinned, setPinned] = useState(false)
  const [pending, setPending] = useState(false)
  const [pendingCheck, setPendingCheck] = useState<{ item: Entry; checked: boolean }>()
  const [ready, setReady] = useState(false)
  const [readOnly, setReadOnly] = useState(false)
  const [notice, setNotice] = useState<ChatArtifactsKey>()
  const [withData, setWithData] = useState(false)
  const [showAnswer, setShowAnswer] = useState<string>()
  const [now, setNow] = useState(Date.now)
  const form = useRef<HTMLFormElement>(null)
  const base = '/' + initial.appId
  const local = canUseApps()
  const loadState = useCallback(async (signal?: AbortSignal) => {
    const info = asObject(await action(base, undefined, signal))
    const latest = privateAppCardData(info?.card)
    if (!latest) throw new McpAppError(-32000, 'Invalid app')
    if (signal?.aborted) return
    setApp(previous => previous.appId === latest.appId && previous.revision > latest.revision ? previous : latest)
    setPinned(info?.pinned === true)
    if (latest.kind === 'table') {
      rowChanges.dispatchEvent(new CustomEvent('definition:' + latest.appId, { detail: latest }))
      const rows = await action(base + '/rows', undefined, signal)
      if (!Array.isArray(rows)) throw new McpAppError(-32000, 'Missing table records')
      if (!signal?.aborted) setRecords(rows.reverse())
      return
    }
    const raw = asObject(await action(base + '/storage', { operation: 'get', data: { key: storageKey } }, signal))
    if (signal?.aborted) return
    const parsed = raw?.found === false ? { entries: [] } : readAppState(latest.kind, raw?.value)
    setReadOnly(!parsed)
    setState(parsed ?? { entries: [] })
    setRevision(typeof raw?.revision === 'string' ? raw.revision : null)
    setNow(Date.now())
  }, [base])

  useEffect(() => {
    if (!local) return
    const abort = new AbortController()
    const load = async () => {
      try {
        await loadState(abort.signal)
        if (!abort.signal.aborted) setReady(true)
      } catch {
        if (!abort.signal.aborted) setNotice('private.failed')
      }
    }
    setReady(false)
    void load()
    return () => abort.abort()
  }, [initial.revision, local, base, loadState])

  useEffect(() => {
    if (!local || app.kind !== 'table') return
    const receive = (event: Event) => {
      const { keys, rows } = (event as CustomEvent<{ keys: string[]; rows: TableRow[] }>).detail
      const changed = new Set(keys)
      setRecords(previous => [...rows, ...previous.filter(entry => !changed.has(entry.key))]
        .sort((a, b) => a.key === b.key ? 0 : a.key > b.key ? -1 : 1))
    }
    rowChanges.addEventListener(app.appId, receive)
    const revise = (event: Event) => {
      const next = (event as CustomEvent<PrivateAppCardData>).detail
      setApp(previous => previous.revision < next.revision ? next : previous)
    }
    rowChanges.addEventListener('definition:' + app.appId, revise)
    return () => {
      rowChanges.removeEventListener(app.appId, receive)
      rowChanges.removeEventListener('definition:' + app.appId, revise)
    }
  }, [app.appId, app.kind, local])

  useEffect(() => {
    if (!state.deadline || state.deadline <= Date.now()) return
    const tick = () => setNow(Date.now())
    tick()
    const timer = setInterval(() => {
      tick()
      if (Date.now() >= state.deadline!) clearInterval(timer)
    }, 500)
    return () => clearInterval(timer)
  }, [state.deadline])

  useEffect(() => {
    if (app.kind !== 'flashcards') return
    let nextDue = Infinity
    for (const entry of state.entries) {
      const due = entry.due ?? 0
      if (due > now) nextDue = Math.min(due, nextDue)
    }
    if (!Number.isFinite(nextDue)) return
    const timer = setTimeout(() => setNow(Date.now()), Math.max(0, Math.min(2_147_483_647, nextDue - Date.now())))
    return () => clearTimeout(timer)
  }, [app.kind, now, state.entries])

  async function run(task: () => Promise<void>) {
    if (!ready || pending || locked) return
    setPending(true)
    onPending?.(true)
    setNotice(undefined)
    try { await task() } catch (error) {
      if (error instanceof McpAppError && error.code === -32009) {
        setNotice('private.conflict')
        await loadState().catch(() => setNotice('private.failed'))
      } else if (error instanceof McpAppError && error.code === -32005) setNotice('private.full')
      else setNotice('private.failed')
    } finally { setPending(false); onPending?.(false) }
  }

  function changeRow({ key, expected, value }: RowChange, done: (revision: string | null) => void) {
    void run(async () => {
      const raw = asObject(await action(base + '/storage', {
        operation: value ? 'set' : 'delete', data: { key, expected, value, appRevision: app.revision },
      }))
      if (value ? typeof raw?.revision !== 'string' : raw?.deleted !== true) throw new McpAppError(-32000, 'Row update failed')
      const row = value ? { key, value, revision: raw!.revision as string } : undefined
      publishRows(app.appId, row ? [row] : [], [key])
      done(row?.revision ?? null)
    })
  }

  function changeBatch(batch: TableBatch, done: (versions: TableVersion[]) => void) {
    void run(async () => {
      const revisions = await action(base + '/batch', { ...batch, revision: app.revision })
      if (!Array.isArray(revisions) || revisions.length !== (batch.operation === 'append' ? batch.entries.length : 0)
        || !revisions.every(value => typeof value === 'string' && /^[a-f0-9]{64}$/u.test(value))) {
        throw new McpAppError(-32000, 'Missing table revisions')
      }
      const rows = batch.operation === 'append'
        ? batch.entries.map((entry, index) => ({ ...entry, revision: revisions[index] as string })) : []
      publishRows(app.appId, rows, batch.entries.map(entry => entry.key))
      done(rows.map(({ key, revision }) => ({ key, revision })))
    })
  }

  function changeFields(fields: TableField[], revision: number, done: () => void) {
    void run(async () => {
      const result = asObject(await action(base + '/fields', { revision, fields }))
      const card = privateAppCardData(result?.card)
      if (!card?.fields || card.appId !== app.appId || card.revision <= revision) throw new McpAppError(-32000, 'Table edit failed')
      rowChanges.dispatchEvent(new CustomEvent('definition:' + card.appId, { detail: card }))
      window.dispatchEvent(new Event(UPDATE))
      setNotice('private.fieldsSaved')
      done()
    })
  }

  function save(next: AppState, resetForm = false) {
    if (readOnly) return
    return run(async () => {
      const raw = asObject(await action(base + '/storage', {
        operation: 'set', data: { key: storageKey, value: next, expected: revision },
      }))
      if (typeof raw?.revision !== 'string') throw new McpAppError(-32000, 'Missing app data revision')
      setState(next)
      setRevision(raw.revision)
      if (resetForm) form.current?.reset()
    })
  }

  async function toggleCheck(item: Entry, checked: boolean) {
    if (disabled) return
    // Reflect the click immediately. Only a confirmed write changes the
    // stored state, so a conflict or failed write reveals the latest version.
    setPendingCheck({ item, checked })
    try {
      await save(updateEntry(state, item.id, checked ? 1 : 0, app.kind))
    } finally {
      setPendingCheck(undefined)
    }
  }

  function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const fields = new FormData(event.currentTarget)
    if (app.kind === 'timer') {
      const minutes = Number(fields.get('value'))
      if (Number.isFinite(minutes) && minutes > 0 && minutes <= 1440) {
        setNow(Date.now())
        void save({ ...state, entries: [], deadline: Date.now() + Math.ceil(minutes * 60_000) }, true)
      }
      return
    }
    const text = String(fields.get('label') ?? '').trim()
    if (!text) return
    if (state.entries.length >= 128) { setNotice('private.full'); return }
    const entry: Entry = { id: crypto.randomUUID(), text }
    if (app.kind === 'ledger') {
      const amount = Number(fields.get('value'))
      if (!Number.isFinite(amount) || Math.abs(amount) > 10_000_000) return
      entry.cents = Math.round(amount * 100)
      const currency = fields.get('currency')
      if (typeof currency === 'string' && /^[A-Z]{3}$/u.test(currency)) entry.currency = currency
    }
    if (app.kind === 'checklist' || app.kind === 'kanban') entry.stage = 0
    if (app.kind === 'flashcards') {
      const answer = String(fields.get('value') ?? '').trim()
      if (!answer) return
      entry.detail = answer
      entry.due = 0
      entry.repetitions = 0
    }
    void save({ ...state, entries: [...state.entries, entry] }, true)
  }

  function review(item: Entry, grade: FlashcardGrade) {
    if (!revision) return
    void run(async () => {
      const raw = asObject(await action(base + '/review', { cardId: item.id, grade, expected: revision }))
      if (typeof raw?.revision !== 'string') throw new McpAppError(-32000, 'Missing app data revision')
      const updated = readAppState(app.kind, raw.value)
      if (!updated) throw new McpAppError(-32000, 'Invalid app data')
      setState(updated)
      setRevision(raw.revision)
      setShowAnswer(undefined)
      setNow(Date.now())
    })
  }

  function exportApp() {
    return run(async () => {
      setWithData(false)
      const bundle = await action(base + '/export', { withData })
      const name = app.title.replace(/[<>:"/\\|?*\u0000-\u001f]/gu, '_').replace(/[ .]+$/u, '') || 'private-app'
      downloadDiagram(name + '.dshapp', new Blob([JSON.stringify(bundle)], { type: 'application/json' }))
    })
  }

  const remaining = Math.max(0, Math.ceil(((state.deadline ?? 0) - now) / 1000))
  const timer = Math.floor(remaining / 60) + ':' + String(remaining % 60).padStart(2, '0')
  const totals = new Map<string, number>()
  if (app.kind === 'ledger') {
    for (const { currency = '', cents = 0 } of state.entries) totals.set(currency, (totals.get(currency) ?? 0) + cents)
    if (!totals.size) totals.set('', 0)
  }
  const due = app.kind === 'flashcards' ? nextDueFlashcard(state.entries, now) : undefined
  const rows = app.kind === 'flashcards' ? due ? [due] : [] : state.entries
  const busy = !ready || pending || locked
  const disabled = busy || readOnly

  return <section className={css.privateApp} data-private-app-id={app.appId} aria-label={app.title}>
    <header className={css.privateAppHeader}>
      <strong>{app.title}</strong>
      {local && <button type="button" className={css.actionButton} disabled={busy} onClick={() => void run(async () => {
        const desired = !pinned
        await action(base + '/pin', { pinned: desired })
        setPinned(desired)
        window.dispatchEvent(new Event(UPDATE))
      })}>{t(pinned ? 'private.unpin' : 'private.pin')}</button>}
    </header>
    {app.description && <p>{app.description}</p>}
    {!local ? <p>{t('private.desktop')}</p> : <>
      {app.kind === 'timer' && <output className={css.privateTimer} aria-label={t('private.remaining')}>{timer}</output>}
      {[...totals].map(([currency, total]) => <output key={currency}>{t('private.balance')} {(total / 100).toFixed(2)} {currency}</output>)}
      {readOnly && <p role="alert">{t('private.readOnly')}</p>}
      {app.kind === 'flashcards' && ready && !readOnly && rows.length === 0 && <p>{t('private.noDue')}</p>}
      {rows.length > 0 && <ul className={css.privateItems}>{rows.map(item => <li key={item.id}>
        {app.kind === 'checklist' ? <label>
          <input type="checkbox" checked={pendingCheck?.item === item ? pendingCheck.checked : item.stage === 1} disabled={disabled}
            onChange={event => void toggleCheck(item, event.currentTarget.checked)} />
          {item.text}
        </label> : <span>{item.text}</span>}
        {app.kind === 'ledger' && <span>{((item.cents ?? 0) / 100).toFixed(2)} {item.currency}</span>}
        {app.kind === 'kanban' && <select aria-label={t('private.status')} disabled={disabled} value={item.stage ?? 0}
          onChange={event => void save(updateEntry(state, item.id, Number(event.currentTarget.value), app.kind))}>
          <option value="0">{t('private.todo')}</option>
          <option value="1">{t('private.doing')}</option>
          <option value="2">{t('private.done')}</option>
        </select>}
        {app.kind === 'flashcards' && (showAnswer !== item.id ? <button type="button" className={css.actionButton}
          onClick={() => setShowAnswer(item.id)}>{t('private.answer')}</button> : <>
          <p>{item.detail}</p>
          {flashcardGrades.map(grade => <button type="button" key={grade} className={css.actionButton} disabled={disabled}
            onClick={() => review(item, grade)}>{t(grade === 'good' ? 'private.remembered' : `private.${grade}`)}</button>)}
        </>)}
        <button type="button" className={css.actionButton} disabled={disabled}
          onClick={() => void save({ ...state, entries: state.entries.filter(entry => entry.id !== item.id) })}>{t('private.remove')}</button>
      </li>)}</ul>}
      {app.fields ? <PrivateTable key={app.appId} app={app} fields={app.fields} rows={records} disabled={disabled}
        draft={initial.draft} onChange={changeRow} onFields={changeFields} onBatch={changeBatch} t={t} /> : <form className={css.privateControls} ref={form} onSubmit={add}>
        {app.kind !== 'timer' && <input required disabled={disabled} name="label" maxLength={250}
          aria-label={t(app.kind === 'flashcards' ? 'private.question' : 'private.entry')}
          placeholder={t(app.kind === 'flashcards' ? 'private.question' : 'private.entry')} />}
        {app.kind === 'ledger' && <input required disabled={disabled} name="value" type="number" step="0.01" aria-label={t('private.amount')} placeholder={t('private.amount')} />}
        {app.kind === 'ledger' && <input disabled={disabled} name="currency" size={6} maxLength={3} pattern="[a-zA-Z]{3}"
          aria-label={t('private.currency')} placeholder={t('private.currency')} onInput={event => { event.currentTarget.value = event.currentTarget.value.toUpperCase() }} />}
        {app.kind === 'timer' && <input required disabled={disabled} name="value" type="number" min="0.1" max="1440" step="0.1" aria-label={t('private.minutes')} placeholder={t('private.minutes')} />}
        {app.kind === 'flashcards' && <input required disabled={disabled} name="value" maxLength={350} aria-label={t('private.answer')} placeholder={t('private.answer')} />}
        <button type="submit" className={css.actionButton} disabled={disabled}>{t(app.kind === 'timer' ? 'private.start' : 'private.add')}</button>
        {app.kind === 'timer' && state.deadline !== undefined && <button type="button" disabled={disabled}
          className={css.actionButton} onClick={() => void save({ ...state, deadline: undefined })}>{t('private.reset')}</button>}
      </form>}
      <footer className={css.privateControls}>
        <label><input type="checkbox" disabled={busy} checked={withData} onChange={event => setWithData(event.currentTarget.checked)} />{t('private.includeData')}</label>
        <button type="button" className={css.actionButton} disabled={busy} onClick={() => void exportApp()}>{t('private.export')}</button>
      </footer>
      {notice && <p role="status">{t(notice)}</p>}
    </>}
  </section>
}

function PrivateAppsIcon({ size }: { size: number }) {
  return <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect x="2.2" y="2.2" width="4.6" height="4.6" rx="1.2" />
    <rect x="9.2" y="2.2" width="4.6" height="4.6" rx="1.2" />
    <rect x="2.2" y="9.2" width="4.6" height="4.6" rx="1.2" />
    <rect x="9.2" y="9.2" width="4.6" height="4.6" rx="1.2" />
  </svg>
}

type Destination = 'back' | 'close' | File

export function PrivateAppsSidebar({ t, wide }: { t: Translate; wide: boolean }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  const [open, setOpen] = useState(false)
  const [apps, setApps] = useState<PrivateAppCardData[]>([])
  const [unpinned, setUnpinned] = useState(false)
  const [selected, setSelected] = useState<PrivateAppCardData>()
  const [error, setError] = useState(false)
  const [importing, setImporting] = useState(false)
  const [pending, setPending] = useState(false)
  const [leave, setLeave] = useState<Destination>()
  const locked = importing || !!leave

  function navigate(target: Destination) {
    if (pending || importing) return
    setLeave(undefined)
    if (target === 'close') dialog.current?.close()
    else if (target === 'back') setSelected(undefined)
    else void importApp(target)
  }

  function requestLeave(target: Destination) {
    if (locked || pending) return
    // Check only active editors in this dialog, never the search field or
    // cards open in another conversation. No form contents leave the editor.
    if (dialog.current?.querySelector('[data-private-unsaved]')) setLeave(target)
    else navigate(target)
  }

  useEffect(() => {
    if (!open) return
    let active: AbortController | undefined
    const refresh = () => {
      active?.abort()
      active = new AbortController()
      const { signal } = active
      void action(unpinned ? '/unpinned' : '/pinned', undefined, signal).then(value => {
        if (!signal.aborted && Array.isArray(value)) setApps(value.flatMap(item => privateAppCardData(item) ?? []))
      }).catch(() => { if (!signal.aborted) setError(true) })
    }
    setApps([])
    refresh()
    window.addEventListener(UPDATE, refresh)
    return () => {
      active?.abort()
      window.removeEventListener(UPDATE, refresh)
    }
  }, [open, unpinned])

  async function importApp(file?: File) {
    if (importing || pending) return
    setImporting(true)
    setError(false)
    try {
      if (file && file.size > APP_STORAGE_QUOTA + 256 * 1024) throw new Error('Oversized app')
      const bundle = file ? asObject(JSON.parse(await file.text())) : {
        format: 'dshapp', version: 1, entries: [],
        definition: {
          title: t('private.tracker'), kind: 'table',
          fields: [
            { id: 'item', label: t('private.item'), type: 'text' },
            { id: 'cost', label: t('private.amount'), type: 'number' },
            { id: 'date', label: t('private.date'), type: 'date' },
            { id: 'paid', label: t('private.paid'), type: 'check' },
          ],
        },
      }
      if (!bundle) throw new Error('Invalid app')
      const result = asObject(await action('/import', bundle))
      const card = privateAppCardData(result?.card)
      if (!card) throw new Error('Invalid imported app')
      setUnpinned(false)
      setSelected(card)
      window.dispatchEvent(new Event(UPDATE))
    } catch { setError(true) }
    finally { setImporting(false) }
  }

  if (!canUseApps()) return null
  return <>
    <button type="button" className={css.privateSidebarTrigger} data-private-app-sidebar="" data-wide={wide ? 'wide' : 'rail'} title={t('private.sidebar')} aria-label={t('private.sidebar')} onClick={() => {
      if (dialog.current?.open || importing || pending) return
      setSelected(undefined)
      setUnpinned(false)
      setError(false)
      dialog.current?.showModal()
      setOpen(true)
    }}>
      <PrivateAppsIcon size={wide ? 15 : 18} />
      {wide && <span className={css.privateSidebarLabel}>{t('private.sidebar')}</span>}
    </button>
    <dialog className={css.privateDialog} ref={dialog} aria-label={t('private.sidebar')}
      onCancel={event => {
        event.preventDefault()
        if (leave) setLeave(undefined)
        else requestLeave('close')
      }}
      onClose={() => { setOpen(false); setSelected(undefined); setLeave(undefined) }}>
      <header className={css.privateAppHeader}>
        <strong>{t('private.sidebar')}</strong>
        <button type="button" className={css.actionButton} disabled={locked || pending} onClick={() => requestLeave('close')}>{t('card.close')}</button>
      </header>
      <input type="file" accept=".dshapp,.dshapp.json" ref={fileInput} hidden onChange={event => {
        const file = event.currentTarget.files?.[0]
        event.currentTarget.value = ''
        if (file) requestLeave(file)
      }} />
      {!selected && <p className={css.privateHint}>{t('private.example')}</p>}
      <div className={css.privateControls}>
        {!selected && <button type="button" disabled={importing} className={css.actionButton} onClick={() => void importApp()}>{t('private.startTracker')}</button>}
        {!selected && <button type="button" disabled={importing} className={css.actionButton}
          onClick={() => { setUnpinned(value => !value); setError(false) }}>{t(unpinned ? 'private.pinned' : 'private.unpinned')}</button>}
        <button type="button" disabled={locked || pending} className={css.actionButton} onClick={() => fileInput.current?.click()}>{t('private.import')}</button>
        {selected && <button type="button" className={css.actionButton} disabled={locked || pending} onClick={() => requestLeave('back')}>{t('private.back')}</button>}
      </div>
      {leave && <div className={css.privateControls} data-private-leave-confirm="" role="alert">
        <span>{t('private.unsavedTable')}</span>
        <button type="button" className={css.actionButton} autoFocus onClick={() => setLeave(undefined)}>{t('private.stay')}</button>
        <button type="button" className={css.actionButton} onClick={() => navigate(leave)}>
          {t(typeof leave === 'string' ? 'private.discardAndLeave' : 'private.discardAndImport')}
        </button>
      </div>}
      {error && <p role="status">{t('private.failed')}</p>}
      {selected ? <PrivateAppCard key={selected.appId} initial={selected} t={t} locked={locked} onPending={setPending} /> : <ul className={css.privateItems}>
        {apps.map(app => <li key={app.appId}>
          <button type="button" className={css.actionButton} disabled={importing} onClick={() => setSelected(app)}>{app.title}</button>
        </li>)}
      </ul>}
    </dialog>
  </>
}
