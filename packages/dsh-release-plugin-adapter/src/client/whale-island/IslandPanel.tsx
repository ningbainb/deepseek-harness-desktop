import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { parseBackup, RECORD_LIMIT, sameRecord, type IslandRecord, type Outfit, UNLOCKS } from '../../core/island.ts'
import { type View, outfitName, type IslandTranslator } from './model.ts'
import type { IslandController } from './controller.ts'
import { exportSave } from './station.ts'
import { useWorkbench } from './use-workbench.ts'
import { WorkButton, WorkDialog } from './WorkDialog.tsx'
import { Guide } from './Guide.tsx'
import { Scene, type OutfitAsset } from './Scene.tsx'
import { IslandIcon } from './IslandIcon.tsx'
import css from './IslandPanel.module.css'

type Modal = 'save' | 'draft' | 'import' | 'reload'
const views: View[] = ['game', 'guide', 'studio']
const total = (record: IslandRecord) => record.counts.reduce((a, b) => a + b, 0)

export function IslandPanel({ en, t, controller }: { en: boolean; t: IslandTranslator; controller: IslandController }) {
  const { store, back, open } = controller
  const { record, view, generation, phase } = useSyncExternalStore(store.subscribe, store.getSnapshot)
  const [outfit, setOutfit] = useState<Outfit | null>(null)
  const [modal, setModal] = useState<Modal>()
  const [expanded, setExpanded] = useState(false)
  const [draft, setDraft] = useState('')
  const draftOwner = useRef<string>(undefined)
  const [incoming, setIncoming] = useState<IslandRecord>()
  const [previous, setPrevious] = useState<IslandRecord>()
  const [error, setError] = useState('')
  const asset = useRef<OutfitAsset>(undefined)
  const dialog = useRef<HTMLDialogElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const backRef = useRef<HTMLButtonElement>(null)
  const labels = {
    game: t('island.game'), guide: t('island.guide'), studio: t('island.studio'),
  }
  const waiting = phase === 'initial' || phase === 'loading'
  const damaged = phase === 'invalid'
  const offline = phase === 'offline'
  const conflict = phase === 'conflict'
  const warn = conflict || phase === 'unsaved'
  const inProgress = phase === 'saving' || phase === 'replacing'
  const work = useWorkbench(controller, !!modal || waiting || offline || damaged)
  const activeDialog = !!modal || !!work.request
  const workspaceId = work.signals.workspaceId
  useLayoutEffect(() => {
    if (modal === 'draft' && draftOwner.current !== workspaceId) {
      setDraft('')
      setModal(undefined)
    }
  }, [modal, workspaceId])
  const saves = t('island.saves')
  const canImport = phase === 'ready' || damaged
  const identical = !!incoming && !damaged && sameRecord(record, incoming)
  const title = modal === 'draft' ? t('island.draftTitle')
    : modal === 'import' ? (identical ? t('island.identical') : t('island.importTitle'))
    : modal === 'reload' ? t('island.reloadTitle') : saves
  const returnText = t('island.back')
  const expandLabel = expanded ? t('island.restoreView') : t('island.expand')
  const expand = () => {
    setExpanded(value => !value)
    document.querySelector<HTMLIFrameElement>('iframe[data-island-scene]')?.focus({ preventScroll: true })
  }
  const lock = outfit ? UNLOCKS[outfit] - record.score : 0
  const embark = lock > 0 ? t('island.shortUnlock', { n: lock })
    : t('island.embark')
  const status = conflict ? t('island.conflict')
    : phase === 'unsaved' ? t('island.unsaved')
    : offline ? t('island.offline')
    : damaged ? t('island.invalid')
    : inProgress ? t('island.saving') : t('island.autoSave')
  const show = (which?: Modal) => { setError(''); setModal(which) }
  const close = () => {
    if (phase === 'replacing') return
    setIncoming(undefined)
    setDraft('')
    show()
  }
  useEffect(() => {
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.repeat || event.isComposing || event.keyCode === 229
        || activeDialog || !controller.current()) return
      // The desktop menu may already have restored focus by the time this key
      // bubbles to window. Only act on the original target inside our panel.
      if (event.target !== document.body && (!(event.target instanceof Element)
        || !event.target.closest('[data-dsh-whale-island]'))) return
      if (document.querySelector('dialog[open]')) return
      event.preventDefault()
      if (expanded) setExpanded(false)
      else back()
    }
    window.addEventListener('keydown', escape)
    return () => window.removeEventListener('keydown', escape)
  }, [activeDialog, controller, back, expanded])
  useEffect(() => {
    // Loading or replacing a save can finish after the user has moved elsewhere.
    backRef.current?.focus({ preventScroll: true })
  }, [view])
  useEffect(() => {
    if (view === 'guide') asset.current = undefined
    setOutfit(null)
  }, [view, generation])
  useEffect(() => {
    const element = dialog.current
    if (!element) return
    if (modal) {
      if (!element.open) element.showModal()
      element.querySelector<HTMLElement>('[data-initial-focus]')?.focus()
    } else if (element.open) {
      element.close()
      element.parentElement?.querySelector<HTMLIFrameElement>('iframe[data-island-scene]')?.focus({ preventScroll: true })
    }
  }, [modal])
  useEffect(() => {
    if (modal !== 'save' || !canImport) return
    const cancel = new AbortController()
    setPrevious(undefined)
    void store.previous(cancel.signal).then(value => {
      if (value && !cancel.signal.aborted && (damaged || !sameRecord(record, value))) setPrevious(value)
    }).catch(() => { /* The current save remains available without a readable backup. */ })
    return () => cancel.abort()
  }, [store, modal, canImport, record, damaged])
  async function pick(file?: File) {
    if (!file) return
    try {
      const parsed = file.size <= RECORD_LIMIT && parseBackup(JSON.parse((await file.text()).replace(/^\uFEFF/, '')))
      if (!parsed) throw new Error('Invalid backup')
      if (!dialog.current?.open || !controller.current()) return
      setIncoming(parsed)
      show('import')
    } catch {
      setError(t('island.invalidFile'))
    }
  }
  async function restore() {
    if (!incoming) return
    if (await store.restore(incoming)) { setIncoming(undefined); setModal(undefined); setError('') }
    else {
      show('save')
      setError(t('island.importFailed'))
    }
  }
  const describe = (value: IslandRecord) => t('island.summary', {
    total: total(value), score: value.score, outfit: outfitName(value.outfit, t),
  })
  return <section className={css.panel} data-dsh-whale-island={view} data-expanded={expanded} aria-label={labels[view]}>
    <header className={css.toolbar}>
      <button type="button" data-island-back="" className={css.back} ref={backRef} onClick={back}
        title={returnText} aria-label={returnText}>
        <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="m10 5-7 7 7 7M4 12h16" />
        </svg>
        <span>{t('island.workbench')}</span>
      </button>
      <div className={css.switcher} role="group" aria-label={t('island.views')}>
        {views.map(id => <button key={id} type="button" data-island-view={id} aria-pressed={view === id}
          title={labels[id]} aria-label={labels[id]} onClick={() => { if (id !== view) open(id) }}>
          <IslandIcon name={id === 'guide' ? 'book' : id} /><span>{labels[id]}</span>
        </button>)}
      </div>
      <div className={css.end}>
        {!waiting && !offline && !damaged && <WorkButton t={t} work={work}/>}
        {view === 'studio' && !waiting && !offline && !damaged &&
          <button type="button" data-island-embark="" className={css.primary} disabled={!outfit || lock > 0}
            title={outfit ? outfitName(outfit, t) + ' · ' + embark : t('island.fitting')}
            onClick={() => { if (outfit && store.wear(outfit)) open('game') }}>{embark}</button>}
        <button type="button" data-island-expand="" className={css.expand} onClick={expand}
          aria-pressed={expanded} title={expandLabel} aria-label={expandLabel}>
          <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"
            strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d={expanded ? 'M9 3v6H3m12-6v6h6M3 15h6v6m6 0v-6h6' : 'M9 3H3v6m12-6h6v6M3 15v6h6m6 0h6v-6'} />
          </svg>
        </button>
        <button type="button" data-island-saves="" disabled={waiting || offline} onClick={() => show('save')}
          aria-label={saves} title={saves} aria-haspopup="dialog" className={css.saves} data-warn={warn || damaged}>
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7"
            strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M4 3h13l4 4v12q0 2-2 2H5q-2 0-2-2V5q0-2 1-2ZM8 3v6h8V3M7 21v-7h10v7" />
          </svg>
        </button>
      </div>
    </header>
    {warn && <div className={css.warning} role="status"><span>{status}</span>
      <button type="button" onClick={() => show('save')}>{saves}</button></div>}
    <main className={css.content}>
      {waiting ? <div role="status" className={css.message}>{t('island.loading')}</div>
        : offline || damaged ? <div className={css.message} role="alert">
          <strong>{damaged ? t('island.restoreTitle') : t('island.offline')}</strong>
          {damaged && <span>{status}</span>}
          <div className={css.row}>
            <button type="button" onClick={() => void store.load(true)}>{t('island.reload')}</button>
            {damaged && <button type="button" className={css.primary} onClick={() => show('save')}>{saves}</button>}
          </div>
        </div>
        : view === 'guide' ? <Guide key={generation} record={record} t={t} open={open} wear={store.wear}
            skill={species => work.open({ action: 'skill', species })} />
        : view === 'game' && !work.connected ? null
        : <Scene key={view + generation + (en ? 'en' : 'zh') + (view === 'game' ? workspaceId ?? '' : '')}
          view={view} en={en} t={t} controller={controller} held={activeDialog} asset={asset}
          work={work.pulse} explore={work.explore} workbench={work.open} workspaceId={view === 'game' ? workspaceId : undefined}
          expanded={expanded} expand={expand} preview={setOutfit}
          review={text => { draftOwner.current = workspaceId; setDraft(text); show('draft') }} />}
    </main>
    {work.request && <WorkDialog work={work} initial={work.request} t={t}/>}
    <dialog className={css.dialog} ref={dialog} aria-labelledby="whale-modal-title"
      onCancel={event => { event.preventDefault(); close() }}
      onClick={event => { if (event.target === event.currentTarget) close() }}>
      <section>
        <h2 id="whale-modal-title">{title}</h2>
        {modal === 'save' && <>
          {!damaged && <strong>{describe(record)}</strong>}
          <p>{status}</p>
          <input type="file" hidden ref={input} accept=".json,application/json"
            onChange={event => { void pick(event.currentTarget.files?.[0]); event.currentTarget.value = '' }} />
          <div className={css.row}>
            {!damaged && <button type="button" data-island-export="" onClick={() => exportSave(record)}>{t('island.export')}</button>}
            {!warn && <button type="button" data-island-import="" disabled={!canImport} onClick={() => input.current?.click()}>{t('island.import')}</button>}
            {canImport && previous && <button type="button" data-island-previous="" onClick={() => { setIncoming(previous); show('import') }}>
              {t('island.previous')}
            </button>}
            {phase === 'unsaved' && <button type="button" onClick={store.retry}>{t('island.retrySave')}</button>}
            {conflict && <button type="button" onClick={() => show('reload')}>{t('island.latest')}</button>}
          </div>
        </>}
        {modal === 'reload' && <p>{t('island.reloadConfirm')}</p>}
        {modal === 'import' && incoming && <>
          {!damaged && <p>{t('island.current')}{describe(record)}</p>}
          <strong>{t('island.incoming')}{describe(incoming)}</strong>
          <p>{identical ? t('island.skipImport')
            : t('island.replaceConfirm')}</p>
        </>}
        {modal === 'draft' && <>
          <p>{t('island.draftHint')}</p>
          <textarea autoComplete="off" rows={5} maxLength={2048} value={draft}
            aria-label={t('island.request')} onChange={event => setDraft(event.target.value)} />
        </>}
        {error && <p role="alert">{error}</p>}
        <footer className={css.row}>
          <button type="button" data-initial-focus="" disabled={phase === 'replacing'}
            onClick={() => { if (modal === 'reload' || modal === 'import') show('save'); else close() }}>
            {modal === 'save' ? t('island.done') : t('island.cancel')}</button>
          {modal === 'import' && !identical && <button type="button" data-island-confirm="" disabled={inProgress} className={css.primary}
            onClick={() => void restore()}>{t('island.backupImport')}</button>}
          {modal === 'reload' && <button type="button" className={css.primary}
            onClick={() => { close(); void store.load(true) }}>{t('island.confirmReload')}</button>}
          {modal === 'draft' && <button type="button" data-island-append="" className={css.primary} disabled={!draft.trim()}
            onClick={() => {
              if (draftOwner.current !== workspaceId || !controller.append(draft.trim())) setError(t('island.chatChanged'))
              else {
                const station = work.journey.station(workspaceId)
                if (station) work.journey.remember(workspaceId, '', station.includeReport)
              }
            }}>{t('island.append')}</button>}
        </footer>
      </section>
    </dialog>
  </section>
}
