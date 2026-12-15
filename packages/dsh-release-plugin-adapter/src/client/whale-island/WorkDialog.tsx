import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { IslandTranslator } from './model.ts'
import { artUrl } from './model.ts'
import { boardFailure, type BoardLink, type BoardTask } from './board-link.ts'
import type { SessionState } from './session-signals.ts'
import { specimens, suggestedTarget, type Trip, type WorkRequest } from './work-state.ts'
import type { Workbench } from './use-workbench.ts'
import { IslandIcon } from './IslandIcon.tsx'
import css from './WorkDialog.module.css'

type Props = { t: IslandTranslator; work: Workbench }
type Page = WorkRequest | { action: 'saved'; task: BoardTask; note?: string } | { action: 'end' }
const boardErrors = {
  busy: 'taskBusy', pending: 'taskCheck', changed: 'taskChanged', invalid: 'taskInvalid', full: 'taskFull',
  unavailable: 'unavailable',
} as const
const stateLabel = (t: IslandTranslator, state: SessionState) => t(`island.work.${state}`)
const taskLabel = (t: IslandTranslator, task?: BoardTask) => t(task?.status === 'done'
  ? 'island.work.taskCompleted' : task?.status === 'failed' ? 'island.work.taskFailed' : 'island.work.taskUpdated')
const titleFrom = (value: string) => Array.from(value.trim().split(/\r?\n/u)[0]).slice(0, 64).join('')

export function WorkButton({ work, t }: Props) {
  const { waiting, state } = work.signals
  const badge = waiting ? 'waiting' : work.revision?.latest?.status === 'failed' ? 'failed'
    : work.revision?.latest?.status === 'done' || work.trip?.ready ? 'completed' : state
  const label = waiting ? t('island.work.waiting') + ' ' + waiting
    : work.revision?.failed ? t('island.work.checkTask')
    : work.revision ? taskLabel(t, work.revision.latest)
    : work.trip ? t(work.trip.ready ? 'island.work.ready' : 'island.work.traveling')
    : state !== 'idle' ? stateLabel(t, state) : t('island.work.work')
  return <button type="button" data-island-workbench="" data-state={badge}
    aria-label={label} title={label} aria-haspopup="dialog" onClick={() => work.open({
      action: waiting || (!work.trip && (state !== 'idle' || !work.board)) ? 'sessions' : 'focus',
    })}>
    <IslandIcon name="link" size={17} /><span>{label}</span>
  </button>
}

function SessionList({ t, work, failed }: Props & { failed(): void }) {
  return <>
    <p>{work.signals.targets.length ? t('island.work.sessionHint') : t('island.work.sessionEmpty')}</p>
    <div className={css.sessions}>
      {work.signals.targets.map(row =>
        <button key={row.key} type="button" data-island-session={row.state} data-current={row.current}
          onClick={async () => { if (!await work.openSession(row.key)) failed() }}>
          <span className={css.dot} data-state={row.state} />
          <span><strong>{row.label || t(row.current ? 'island.work.current' : 'island.work.unnamed')}</strong>
            <small>{row.label && row.current ? t('island.work.current') + ' · ' : ''}
              {row.review === 'question' ? t('chat.question') : row.review === 'approval' ? t('chat.approval')
                : row.review === 'plan-review' ? t('chat.plan') : stateLabel(t, row.state)}</small></span>
          <span>{t(row.state === 'waiting' ? 'island.work.process' : 'island.work.openSession')}</span>
          <IslandIcon name="next" size={15} />
        </button>)}
    </div>
  </>
}

function useLastStep(board?: BoardLink, task?: BoardTask) {
  const [last, setLast] = useState<{ task: BoardTask; text: string }>()
  useEffect(() => {
    if (!task || !board) return
    const signal = new AbortController()
    void board.next(task, signal.signal).then(text => {
      if (!signal.signal.aborted) setLast({ task, text })
    }).catch(() => { if (!signal.signal.aborted) setLast(undefined) })
    return () => signal.abort()
  }, [board, task])
  return task && last?.task === task ? last.text : ''
}

function TaskPicker({ t, work, initial, create, check }: Props & {
  initial?: string; create(): void; check(): void
}) {
  const board = work.board
  const [tasks, setTasks] = useState<BoardTask[]>()
  const [chosen, choose] = useState(initial || '')
  const [target, setTarget] = useState<number>()
  const [problem, setProblem] = useState('')
  const [retry, setRetry] = useState(0)
  const task = tasks?.find(value => value.id === chosen)
  const species = target ?? suggestedTarget(task?.title ?? '')
  const previous = useLastStep(board, task)
  useEffect(() => {
    if (!board) return
    let request: AbortController | undefined
    const refresh = () => {
      request?.abort()
      const current = request = new AbortController()
      void board.list(current.signal).then(list => {
        if (current.signal.aborted) return
        setTasks(list)
        setProblem('')
        choose(id => id || list[0]?.id || '')
      }).catch(error => {
        if (current.signal.aborted) return
        setTasks([])
        setProblem(t(`island.work.${boardErrors[boardFailure(error)]}`))
      })
    }
    refresh()
    const off = board.subscribe(refresh)
    return () => { off(); request?.abort() }
  }, [board, t, retry])

  if (!board) return <p role="status">{t(work.signals.workspaceId ? 'island.work.unavailable' : 'island.work.needWorkspace')}</p>
  if (!tasks) return <p role="status">{t('island.loading')}</p>
  if (problem) return <>
    <p role="alert">{problem}</p>
    <footer><button type="button" onClick={check}>{t('island.work.openBoard')}</button>
      <button type="button" onClick={() => setRetry(n => n + 1)}>{t('island.retry')}</button></footer>
  </>
  if (!tasks.length) return <>
    <p>{t(chosen ? 'island.work.taskChanged' : 'island.work.emptyBoard')}</p>
    <footer><button type="button" onClick={check}>{t('island.work.openBoard')}</button>
      <button type="button" data-island-new="" className={css.primary} onClick={create}>{t('island.work.newTask')}</button></footer>
  </>
  const kind = specimens[species]
  return <>
    <p>{t('island.work.tripIntro')}</p>
    <div className={css.between}>
      <label htmlFor="island-task-picker">{t('island.work.taskChoice')}</label>
      <button type="button" className={css.link} data-island-new="" onClick={create}>
        <IslandIcon name="add" size={14}/>{t('island.work.newTask')}
      </button>
    </div>
    <select id="island-task-picker" data-island-pick="" value={task?.id ?? ''} onChange={event => { choose(event.currentTarget.value); setTarget(undefined) }}>
      {!task && <option disabled value="">{t('island.work.choose')}</option>}
      {tasks.map(item => <option key={item.id} value={item.id}>
        {t(item.status === 'backlog' ? 'island.work.backlog' : item.status === 'running' ? 'island.work.running' : 'island.work.todo')} · {item.title}
      </option>)}
    </select>
    {chosen && !task && <p role="alert">{t('island.work.taskChanged')}</p>}
    {previous && <p className={css.excerpt}>{t('island.work.previous')} · {previous}</p>}
    <fieldset className={css.choices}>
      <legend>{t('island.work.chooseGoal')}</legend>
      <div>{specimens.slice(0, 5).map((id, index) =>
        <button type="button" key={id} data-island-target={index} aria-pressed={index === species}
          title={t(`island.${id}.name`)} onClick={() => setTarget(index)}>
          <img alt="" src={artUrl('guide-' + index + '.svg')} />{t(`island.work.${id}`)}
        </button>)}</div>
    </fieldset>
    <div className={css.clue} aria-live="polite">
      <strong>{t(`island.work.${kind}Question`)}</strong>
      <p>{t(`island.${kind}.region`)} · {t(`island.${kind}.name`)} · {t(`island.${kind}.habitat`)}</p>
    </div>
    <footer>
      <button type="button" data-island-board="" onClick={check}>{t('island.work.openBoard')}</button>
      <button type="button" className={css.primary} data-island-start="" disabled={!task} onClick={() => {
        if (task) { work.journey.start(board.workspaceId, task, species); work.play() }
      }}><IslandIcon name="game"/>{t('island.work.start')}</button>
    </footer>
  </>
}

function CompanionNote({ t, work, trip, save, leave, draft, initial, inspect }: Props & {
  trip: Trip; save(): void; leave(): void; draft(previous?: string): void; initial?: string; inspect(): void
}) {
  const { species, task, ready } = trip
  const kind = specimens[species], name = t(`island.${kind}.name`)
  const latest = work.revision?.latest
  const previous = useLastStep(work.board, work.revision?.failed ? undefined : latest ?? task)
  return <>
    {initial && initial !== task.id && <p role="status">{t('island.work.otherTrip')}</p>}
    <div className={css.task} data-island-trip={ready ? 'ready' : 'active'}>
      <img alt="" src={artUrl('guide-' + species + '.svg')}/>
      <div><small>{ready ? t('island.work.found', { name }) : t(`island.${kind}.region`) + ' · ' + name}</small>
        <strong>{task.title}</strong>
        {(task.status === 'done' || task.status === 'failed') && <small>{taskLabel(t, task)}</small>}</div>
    </div>
    {work.revision && <div className={css.clue} role="status" data-island-revision="">
      {latest ? <>
        <strong>{taskLabel(t, latest)}</strong>
        {latest.title !== task.title && <p>{latest.title}</p>}
      </> : <p>{t(`island.work.${boardErrors[work.revision.failed ?? 'changed']}`)}</p>}
      <div className={css.between}>
        {work.revision.failed && <button type="button" className={css.link} data-island-recheck=""
          onClick={work.recheck}>{t('island.retry')}</button>}
        {latest && <button type="button" className={css.link} data-island-refresh=""
          onClick={() => work.journey.review(latest)}>{t('island.work.keepNote')}</button>}
        <button type="button" className={css.link} onClick={inspect}>
          {t(work.revision.failed ? 'island.work.openBoard' : 'island.work.viewTask')}
        </button>
      </div>
    </div>}
    {previous && <p className={css.excerpt}>{t('island.work.previous')} · {previous}</p>}
    {!ready && <p>{t('island.work.focusHint')}</p>}
    <label>{t(`island.work.${kind}Question`)}
      <textarea data-island-note="" rows={3} autoComplete="off" maxLength={600} value={trip.note}
        placeholder={t('island.work.next')} onChange={event => work.journey.note(event.currentTarget.value)}/>
    </label>
    <div className={css.between}>
      <button type="button" data-island-idea="" className={css.link} onClick={() => draft()}><IslandIcon name="link" size={15}/>
        {t('island.work.skillUse', { name: t(`island.work.${kind}`) })}</button>
      {previous && !work.revision && <button type="button" className={css.link} data-work-include=""
        onClick={() => draft(previous)}>{t('island.work.lastStep')}</button>}
      <small>{trip.note.length} / 600</small>
    </div>
    <p>{t('island.work.notDone')}</p>
    <footer>
      <button type="button" className={css.link} data-island-finish="" onClick={leave}>{t('island.work.endTrip')}</button>
      <button type="button" data-island-play="" onClick={work.play}>
        {ready ? t('island.work.continuePlaying') : t('island.work.find', { name })}</button>
      <button type="button" className={css.primary} data-island-handoff="" disabled={!trip.note.trim() || !work.board || !!work.revision}
        onClick={save}>{t('island.work.handoff')}</button>
    </footer>
  </>
}

export function WorkDialog({ work, t, initial }: Props & { initial: WorkRequest }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const lifetime = useRef<AbortController>(undefined)
  const saving = useRef(false)
  const [busy, setBusy] = useState(false)
  const [page, setPage] = useState<Page>(initial)
  const [prior, setPrior] = useState<WorkRequest>()
  const [error, setError] = useState('')
  const [uncertain, setUncertain] = useState(false)
  // The trusted dialog owns this flag. A scene cannot attach journal content or remove its export review.
  const [hasJournalContext, markJournal] = useState(false)
  const [content, edit] = useState(() => initial.action === 'skill' ? t(`island.work.${specimens[initial.species]}Prompt`)
    : initial.action === 'task' ? initial.text : '')
  const [title, setTitle] = useState(() => initial.action === 'task' ? titleFrom(initial.text) : '')
  const { board, trip } = work
  const workspace = work.signals.workspaceId ?? board?.workspaceId
  const original = useRef(workspace)
  useLayoutEffect(() => {
    const el = dialog.current!
    const controller = lifetime.current = new AbortController()
    const from = document.activeElement
    el.showModal()
    return () => {
      controller.abort()
      el.close()
      if (from instanceof HTMLElement && from.isConnected && !document.hidden &&
          (document.activeElement === document.body || document.activeElement === el)) {
        from.focus({ preventScroll: true })
      }
    }
  }, [])
  useLayoutEffect(() => {
    if (original.current && workspace !== original.current) work.close()
    else original.current ??= workspace
  }, [workspace, work.close])
  useLayoutEffect(() => {
    const el = dialog.current
    if (!el) return
    el.scrollTop = 0
    el.querySelector<HTMLElement>(page.action === 'task' && !title ? '[data-work-title]' : 'h2')?.focus({ preventScroll: true })
  }, [page.action])
  function change(next: Page) {
    setError('')
    setPage(next)
  }
  function close() { if (!saving.current) work.close() }
  function dismiss() {
    if (saving.current) return
    if (page.action === 'end') change({ action: 'focus' })
    else if (prior) { change(prior); setPrior(undefined) }
    else close()
  }
  function newTask(input = '', name = '') {
    if (page.action !== 'skill') markJournal(false)
    edit(input)
    setTitle(name || titleFrom(input))
    if (page.action === 'focus' || page.action === 'skill') setPrior(page)
    change({ action: 'task', text: input })
  }
  function check(id?: string) {
    if (!work.openBoard(id)) setError(t('island.work.unavailable'))
  }
  async function write(note?: Trip) {
    const active = lifetime.current
    if (!board || !active || active.signal.aborted || saving.current || uncertain || (note && work.revision)) return
    saving.current = true
    setBusy(true)
    setError('')
    try {
      if (note) {
        await board.append(note.task, note.note.trim(), active.signal)
        if (active.signal.aborted) return
        if (work.journey.getSnapshot().trip === note) work.journey.end()
        change({ action: 'saved', task: note.task, note: note.note.trim() })
      } else {
        const task = await board.create({
          title: title.trim(), prompt: content.trim(), ...(hasJournalContext ? { hasJournalContext: true } : {}),
        }, active.signal)
        if (!active.signal.aborted) change({ action: 'saved', task })
      }
      setPrior(undefined)
    } catch (cause) {
      if (active.signal.aborted) return
      const code = boardFailure(cause)
      if (code === 'pending') setUncertain(true)
      setError(t(`island.work.${boardErrors[code]}`))
    } finally {
      saving.current = false
      if (!active.signal.aborted) setBusy(false)
    }
  }
  const indexed = page.action === 'skill' ? specimens[page.species] : undefined
  const tabs = page.action === 'sessions' || page.action === 'focus'
  const heading = page.action === 'saved' ? t(page.note ? 'island.work.noteSaved' : 'island.work.taskSaved')
    : page.action === 'task' ? t('island.work.newTask') : page.action === 'end' ? t('island.work.endTrip')
      : indexed ? t(`island.work.${indexed}`) : t('island.work.work')
  return <dialog ref={dialog} aria-labelledby="island-work-title" className={css.dialog} data-island-work={page.action}
    onCancel={event => { event.preventDefault(); dismiss() }}
    onClick={event => { if (event.target === event.currentTarget) close() }}>
    <section aria-busy={busy}>
      <header className={css.between}>
        <h2 tabIndex={-1} id="island-work-title">
          {page.action === 'saved' ? <IslandIcon name="check" size={20}/> : <IslandIcon name="link" size={19}/>}
          {heading}
        </h2>
        <button type="button" className={css.close} data-work-close="" title={t('island.work.close')}
          aria-label={t('island.work.close')} onClick={close} disabled={busy}><IslandIcon name="close" size={18}/></button>
      </header>
      {tabs && <div role="group" aria-label={t('island.work.switch')} className={css.tabs}>
        <button type="button" data-work-tab="sessions" aria-pressed={page.action === 'sessions'}
          onClick={() => change({ action: 'sessions' })}>
          {t('island.work.sessions')}{work.signals.waiting > 0 && <small>{work.signals.waiting}</small>}
        </button>
        <button type="button" data-work-tab="focus" aria-pressed={page.action === 'focus'}
          onClick={() => change({ action: 'focus' })}>{t('island.work.trips')}
          {trip?.ready && <IslandIcon name="check" size={15}/>}
        </button>
      </div>}
      {error && <p role="alert">{error}</p>}
      {uncertain && <footer><button type="button" className={css.primary}
        onClick={() => check(trip?.task.id)}>{t('island.work.checkTask')}</button></footer>}
      <fieldset className={css.body} disabled={busy || uncertain}>
        {page.action === 'sessions' && <SessionList work={work} t={t} failed={() => setError(t('island.work.noChat'))}/>}
        {page.action === 'focus' && (trip
          ? <CompanionNote work={work} t={t} trip={trip} initial={page.taskId} save={() => void write(trip)}
              leave={() => {
                if (trip.note.trim()) change({ action: 'end' })
                else { work.journey.end(); change({ action: 'focus', taskId: page.taskId }) }
              }}
              inspect={() => check(work.revision?.failed ? undefined : trip.task.id)}
              draft={previous => {
                const prompt = t(`island.work.${specimens[trip.species]}Prompt`)
                markJournal(!!previous)
                edit([t('island.work.idea', { name: trip.task.title }), trip.note.trim(), prompt,
                  previous && t('island.work.context'), previous && t('island.work.previous') + ' · ' + previous,
                ].filter(Boolean).join('\n'))
                setPrior(page)
                change({ action: 'skill', species: trip.species })
              }}/>
          : <TaskPicker work={work} t={t} initial={page.taskId} create={() => newTask()} check={() => check()}/>)}
        {page.action === 'end' && <>
          <p>{t('island.work.leaveTripHint')}</p>
          <footer><button type="button" onClick={dismiss}>{t('island.cancel')}</button>
            <button type="button" className={css.primary} onClick={() => {
              work.journey.end()
              change(initial.action === 'focus' ? initial : { action: 'focus' })
            }}>{t('island.work.endTrip')}</button></footer>
        </>}
        {page.action === 'skill' && indexed && <>
          <div className={css.task}>
            <img alt="" src={artUrl('guide-' + page.species + '.svg')}/>
            <div><small>{t(`island.${indexed}.name`)}</small><strong>{t(`island.work.${indexed}Question`)}</strong></div>
          </div>
          <label>{t('island.work.preview')}
            <textarea autoComplete="off" rows={5} data-island-prompt="" maxLength={2048} value={content}
              onChange={event => edit(event.currentTarget.value)}/></label>
          <p>{t('island.work.editHint')}</p>
          <footer>
            <button type="button" onClick={dismiss}>{t(prior ? 'island.work.back' : 'island.cancel')}</button>
            {board && <button type="button" data-work-plan="" disabled={!content.trim()}
              onClick={() => newTask(content, t(`island.work.${indexed}`))}>{t('island.work.newTask')}</button>}
            <button type="button" className={css.primary} data-work-draft="" disabled={!content.trim()}
              onClick={() => { if (!work.append(content.trim())) setError(t('island.chatChanged')) }}>{t('island.append')}</button>
          </footer>
        </>}
        {page.action === 'task' && <>
          <label>{t('island.work.subject')}
            <input autoComplete="off" data-work-title="" maxLength={240} value={title} placeholder={t('island.work.subjectHint')}
              onChange={event => setTitle(event.currentTarget.value)}/></label>
          <label>{t('island.work.prompt')}
            <textarea autoComplete="off" data-work-content="" rows={4} maxLength={2048} value={content}
              placeholder={t('island.work.promptHint')} onChange={event => edit(event.currentTarget.value)}/></label>
          <p>{t(board ? 'island.work.boardHint' : 'island.work.unavailable')}</p>
          <footer><button type="button" onClick={dismiss}>{t(prior ? 'island.work.back' : 'island.cancel')}</button>
            <button type="button" className={css.primary} data-work-create="" disabled={!title.trim() || !content.trim() || !board}
              onClick={() => void write()}>{t(busy ? 'island.saving' : 'island.work.saveTask')}</button></footer>
        </>}
        {page.action === 'saved' && <>
          <div className={css.clue} role="status"><strong>{page.task.title}</strong>
            <p>{page.note || t('island.work.savedHint')}</p></div>
          <footer><button type="button" data-island-open-task="" onClick={() => check(page.task.id)}>{t('island.work.viewTask')}</button>
            {!page.note && !trip && <button type="button" className={css.primary} data-island-take=""
              onClick={() => change({ action: 'focus', taskId: page.task.id })}>{t('island.work.takeAlong')}</button>}
            {(page.note || trip) && <button type="button" data-work-done="" className={css.primary} onClick={close}>{t('island.done')}</button>}
          </footer>
        </>}
      </fieldset>
    </section>
  </dialog>
}
