import { useDeferredValue, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { BoardController, ControllerSnapshot } from '../../core/controller.ts'
import { digestExecutionPrompt } from '../../core/execution.ts'
import { taskExecutionPrompt, type TaskRecord, type NewTaskInput, type JournalEntry } from '../../core/tasks.ts'
import { Templates, type TemplateDrafts } from './WorkTemplates.tsx'
import { JOURNAL_PREVIEW_SIZE, searchJournalPage, selectContext, taskWorkspace } from '../../core/work-context.ts'
import { promptDay, rhythmCron, type WorkRhythm } from '../../core/work-rhythm.ts'
import { TASK_REVIEW_OPPORTUNITIES_PATH, parseTaskReviewStats, type TaskReviewStats } from '../../core/task-review-stats.ts'
import { formatScheduleTime, formatTime } from './TaskCard.tsx'
import { t, taskBoardLanguage, type TaskBoardKey } from '../locales.ts'
import css from '../board.module.css'
import styles from './work-home.module.css'

export function WorkEntry({ open }: { open: () => void }) {
  return <button type="button" className={styles.entry} onClick={open} data-dsh-work-entry="">
    <svg width="15" height="15" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
      <rect x="2.5" y="3.5" width="15" height="13" rx="3"/><path d="M3 8h14M8 8v8"/>
    </svg>{t('work.home')}
  </button>
}

async function readStats(signal?: AbortSignal) {
  const res = await fetch(TASK_REVIEW_OPPORTUNITIES_PATH, { signal, cache: 'no-store' })
  if (res.ok) return parseTaskReviewStats(await res.json())
}

function rhythmLabel(item: WorkRhythm) {
  const day = new Intl.DateTimeFormat(taskBoardLanguage(), { weekday: 'long' }).format(new Date(2024, 0, 7 + item.weekday))
  const time = [item.hour, item.minute].map(value => String(value).padStart(2,'0')).join(':')
  return t('work.repeat', { days: String(item.days), when: t(`work.${item.cadence}`, { day }) + ' ' + time })
}

function Suggestion({ task, item, controller, onConfirm }: {
  task: TaskRecord; item: WorkRhythm; controller: BoardController; onConfirm: (id: string) => void
}) {
  const [state, setState] = useState<'closed' | 'preview' | 'checking' | 'failed'>('closed')
  const checking = useRef<AbortController | undefined>(undefined)
  useEffect(() => () => checking.current?.abort(), [])
  const last = task.executions.at(-1)
  if (task.workflow || task.schedule || !last?.workspaceId || task.status !== 'done') return null
  const slot = item.useRunDate && promptDay(taskExecutionPrompt(task))
  if (item.useRunDate && !slot) return null
  const confirm = async () => {
    if (checking.current) return
    const lifetime = checking.current = new AbortController()
    setState('checking')
    try {
      const stats = await readStats(lifetime.signal)
      const current = stats?.rhythms?.find(row => row.taskId === task.id)
      if (current && current.useRunDate === item.useRunDate && rhythmCron(current) === rhythmCron(item) && last.promptDigest
        && last.promptDigest === await digestExecutionPrompt(taskExecutionPrompt(task))
        && !lifetime.signal.aborted && controller.getSnapshot().boardOpen
        && controller.armRhythm(task, rhythmCron(item), item.useRunDate)) {
        onConfirm(task.id)
        return
      }
    } catch { /* Consent or ledger could not be rechecked. */ }
    checking.current = undefined
    setState('failed')
  }
  return <div className={styles.suggestion} data-dsh-work-rhythm="">
    <div className={styles.row}>
      <strong>{task.title}</strong><span>{rhythmLabel(item)}</span>
      <button type="button" className={css.ghostButton} aria-expanded={state !== 'closed'}
        disabled={state === 'checking'} onClick={() => setState(state === 'closed' ? 'preview' : 'closed')}>{t('work.review')}</button>
    </div>
    {state !== 'closed' && <>
      <p>{t('work.origin', { workspace: controller.workspaceTitle(last.workspaceId) })}</p>
      <pre>{slot ? <>{slot.before}<strong>{t('work.today')}</strong>{slot.after}</> : taskExecutionPrompt(task)}</pre>
      {slot && <p>{t('work.dateHint')}</p>}
      <div className={styles.row}><span>{t('work.cost')}</span>
        <button type="button" className={css.primaryButton} disabled={state !== 'preview'} onClick={() => void confirm()}>{t(slot ? 'work.enableDated' : 'work.enable')}</button>
      </div>
      {state === 'failed' && <p role="alert">{t('work.recheck')}</p>}
    </>}
  </div>
}

type Draft = (input: NewTaskInput) => void
type NoteContent = Pick<JournalEntry, 'kind' | 'text'>
type JournalDraft = NoteContent & { taskId: string; edit?: NoteContent & { original: JournalEntry } }
type NoteDrafts = Map<string, JournalDraft>
export type WorkDrafts = { notes: NoteDrafts; templates: TemplateDrafts }

function Journal({ task, controller, snapshot, draft, drafts, identity }: {
  task: TaskRecord; controller: BoardController; snapshot: ControllerSnapshot; draft: Draft; drafts: NoteDrafts; identity: string
}) {
  // Editing an existing note must never replace an unfinished new note.
  const [input, setInput] = useState<JournalDraft>(() => drafts.get(identity) ?? { taskId: task.id, text: '', kind: 'next' })
  const field = useRef<HTMLInputElement>(null)
  const composing = useRef(false)
  const returnTo = useRef<HTMLButtonElement | null>(null)
  const hint = useId()
  const { edit } = input
  const { text, kind } = edit ?? input
  useLayoutEffect(() => {
    const invoker = returnTo.current
    if (!invoker) return
    if (edit) {
      field.current?.focus()
      field.current?.setSelectionRange(edit.text.length, edit.text.length)
      return
    }
    const target = invoker.disabled ? invoker.closest<HTMLElement>('[data-dsh-note]') : invoker
    if (target?.isConnected) target.focus()
    else field.current?.focus()
    returnTo.current = null
  }, [edit?.original])
  function update(next: JournalDraft) {
    setInput(next)
    setFailed(false)
    if (next.text || next.edit) drafts.set(identity, next)
    else drafts.delete(identity)
  }
  function change(value: Partial<NoteContent>) {
    update(edit ? { ...input, edit: { ...edit, ...value } } : { ...input, ...value })
  }
  function finishEdit() {
    update({ taskId: task.id, text: input.text, kind: input.kind })
    if (!returnTo.current) field.current?.focus()
  }
  const [removed, setRemoved] = useState<JournalEntry>()
  const [failed, setFailed] = useState(false)
  const language = taskBoardLanguage()
  const fullDate = useMemo(() => new Intl.DateTimeFormat(language, { dateStyle: 'medium', timeStyle: 'short' }), [language])
  const notes = task.journal ?? []
  const workspaceId = taskWorkspace(task)
  const current = notes.filter(note => note.workspaceId === workspaceId).reverse()
  const previous = notes.filter(note => note.workspaceId !== workspaceId).reverse()
  const save = (next: JournalEntry[]) => {
    const ok = controller.saveJournal(task, next)
    setFailed(!ok)
    return ok
  }
  const disabled = snapshot.persistence !== 'saved'
  // A storage refresh may replace the objects without changing their contents.
  // Never pick one of two indistinguishable records after such a refresh.
  const original = edit?.original
  const matches = original && !current.includes(original) ? current.filter(row => row.at === original.at
    && row.workspaceId === original.workspaceId && row.kind === original.kind && row.text === original.text) : undefined
  const editing = matches ? (matches.length === 1 ? matches[0] : undefined) : original
  const stale = edit && !editing
  const canSave = !disabled && !!text.trim() && (edit
    ? !stale && (text.trim() !== edit.original.text || kind !== edit.original.kind)
    : notes.length < 32)
  function commit() {
    if (!canSave) return
    if (edit) {
      if (save(notes.map(row => row === editing ? { ...row, kind, text: text.trim() } : row))) finishEdit()
    } else if (save([...notes, { kind, text: text.trim(), at: Date.now(), ...(workspaceId ? { workspaceId } : {}) }])) {
      change({ text: '' })
      field.current?.focus()
    }
  }
  const followUp = () => {
    const context = selectContext(task, snapshot.tasks)
    const body = context.map(({ title, note }) => [title, t(`work.${note.kind}`), note.text].join(' · ')).join('\n')
    draft({ title: t('work.follow', { title: task.title }), description: task.description,
      prompt: [t('work.question'), task.title, ...(body ? [t('work.context'), body] : [])].join('\n'),
      ...(body ? { hasJournalContext: true } : {}),
      ...(workspaceId ? { pinnedWorkspace: workspaceId } : {}) })
  }
  const renderNote = (note: JournalEntry, i: number) => <div className={styles.noteRow} key={note.at + '-' + i}
    tabIndex={-1} data-dsh-note={i} data-editing={editing === note || undefined}>
    <span className={styles.kind}>{note.workspaceId !== workspaceId && (note.workspaceId ? controller.workspaceTitle(note.workspaceId) : t('work.unbound')) + ' · '}
      {t(`work.${note.kind}`)}</span>
    <span className={styles.note} dir="auto">{note.text}</span>
    {Number.isFinite(new Date(note.at).getTime()) && <time title={fullDate.format(note.at)}>{formatTime(note.at)}</time>}
    <div className={styles.noteActions}>
      {note.workspaceId === workspaceId && <button type="button" className={css.ghostButton}
        disabled={disabled || !!edit}
        onClick={event => {
          returnTo.current = event.currentTarget
          update({ ...input, edit: { original: note, kind: note.kind, text: note.text } })
        }}>{t('work.edit')}</button>}
      <button type="button" className={css.ghostButton} disabled={disabled || editing === note}
        onClick={() => {
          if (save(notes.filter(entry => entry !== note))) {
            setRemoved(note)
            field.current?.focus()
          }
        }}>{t('work.remove')}</button>
    </div>
  </div>
  return <div className={styles.journal} data-dsh-work-journal={task.id}>
    <div className={styles.composerRow}>
      <strong>{t(edit ? 'work.editNote' : 'work.journal')}</strong>
      <form className={styles.composer} onSubmit={event => { event.preventDefault(); if (!composing.current) commit() }}
        onKeyDown={event => {
          if (event.key === 'Escape' && edit && !event.nativeEvent.isComposing) {
            event.preventDefault()
            event.stopPropagation()
            finishEdit()
          }
        }}>
        <select aria-label={t('work.journal')} value={kind} onChange={e => change({ kind: e.target.value as JournalEntry['kind'] })}>
          {(['next','decision','reference'] as const).map(k => <option value={k} key={k}>{t(`work.${k}`)}</option>)}
        </select>
        <input ref={field} dir="auto" maxLength={600} placeholder={t('work.note')} aria-label={t('work.note')}
          onCompositionStart={() => { composing.current = true }} onCompositionEnd={() => { composing.current = false }}
          onBlur={() => { composing.current = false }}
          aria-describedby={edit || text ? hint : undefined} value={text} onChange={e => change({ text: e.target.value })}/>
        <button type="submit" className={css.ghostButton} disabled={!canSave}>{t(edit ? 'work.saveEdit' : 'work.add')}</button>
        {edit && <button type="button" className={css.ghostButton} onClick={finishEdit}>{t('work.cancelEdit')}</button>}
      </form>
      <button className={`${css.ghostButton} ${styles.draft}`} type="button" onClick={followUp}>{t('work.resume')}</button>
    </div>
    {(edit || text) && <span id={hint} className={styles.composerHint}>
      {t(edit ? 'work.editHint' : 'work.addHint')}
      {text.length >= 500 && <span>{text.length}/600</span>}
    </span>}
    {(failed || stale) && <span role="alert">{t(stale ? 'work.changed' : 'work.failed')}</span>}
    {!edit && notes.length >= 32 && <span>{t('work.limit')}</span>}
    {removed && <div className={styles.undo}>
      <span role="status">{t('work.removed')}</span>
      <button type="button" className={css.ghostButton} disabled={disabled || notes.length >= 32} onClick={() => {
        if (save([...notes, removed].sort((a,b) => a.at - b.at))) { setRemoved(undefined); field.current?.focus() }
      }}>{t('work.undo')}</button>
      <button type="button" className={css.ghostButton} onClick={() => { setRemoved(undefined); field.current?.focus() }}>
        {t('work.dismiss')}
      </button>
    </div>}
    {current.map(renderNote)}
    {previous.length > 0 && <details className={styles.templates}>
      <summary>{t('work.previous', { count: String(previous.length) })}</summary>
      {previous.map(renderNote)}
    </details>}
  </div>
}

function NoteMatches({ tasks, query, controller, open }: {
  tasks: TaskRecord[]; query: string; controller: BoardController; open(task: TaskRecord, note: JournalEntry): void
}) {
  const [limit, setLimit] = useState(JOURNAL_PREVIEW_SIZE)
  const preview = limit === JOURNAL_PREVIEW_SIZE
  const { matches, total } = useMemo(() => searchJournalPage(tasks, query, preview), [tasks, query, preview])
  return <div className={styles.matches} data-dsh-note-results="">
    <span role="status">{t('work.matches', { count: String(total) })}</span>
    {matches.slice(0, limit).map(({ task, note }, index) => <button key={index} type="button"
      onClick={() => open(task, note)}>
      <span>{note.workspaceId ? controller.workspaceTitle(note.workspaceId) : t('work.unbound')} · {task.title} · {t(`work.${note.kind}`)} · {formatTime(note.at)}</span>
      <strong>{note.text}</strong>
    </button>)}
    {total > limit && <button type="button" onClick={() => setLimit(limit + 8)}>{t('work.moreNotes')}</button>}
  </div>
}

export function WorkHome({ controller, snapshot, draft, drafts, scope, setScope, filter, clearFilter, id, setId, remembered }: {
  remembered: Map<string, string>
  id: string; setId(id: string): void
  controller: BoardController; snapshot: ControllerSnapshot; draft: Draft; drafts: WorkDrafts
  scope: string; setScope(scope: string): void
  filter: string; clearFilter(): void
}) {
  const home = useRef<HTMLElement>(null)
  const jump = useRef<{ id: string; note: JournalEntry }>(undefined)
  const query = useDeferredValue(snapshot.boardOpen ? filter.trim() : '')
  const [stats, setStats] = useState<TaskReviewStats>()
  const [notice, setNotice] = useState<TaskBoardKey>()
  const tasks = useMemo(() => snapshot.tasks.filter(row => row.personalRoutineOwner === undefined)
    .sort((a,b) => b.updatedAt - a.updatedAt), [snapshot.tasks])
  const projects = useMemo(() => [...new Set(tasks.map(taskWorkspace).filter((value): value is string => !!value))], [tasks])
  const visible = useMemo(() => scope ? tasks.filter(row => taskWorkspace(row) === scope) : tasks, [tasks, scope])
  const visibleById = useMemo(() => new Map(visible.map(row => [row.id, row])), [visible])
  // After the last member moves out, keep the selected scope explicit. Do
  // not silently switch to a different project's content.
  const missingProject = !!scope && !projects.includes(scope)
  const task = visibleById.get(id) ?? visible[0]
  const workspace = task && taskWorkspace(task)
  const identity = JSON.stringify([task?.id, workspace])
  useEffect(() => {
    if (query || !jump.current) return
    const target = jump.current
    jump.current = undefined
    if (!task || target.id !== task.id) return
    const index = task.journal?.filter(note => note.workspaceId === workspace).reverse().indexOf(target.note)
    if (index !== undefined && index >= 0) home.current?.querySelector<HTMLElement>(`[data-dsh-work-journal] [data-dsh-note="${index}"]`)?.focus()
  }, [query, task, workspace])
  // An unrelated completion can move a row to the top while the user is editing this project.
  useEffect(() => {
    if (!task) return
    remembered.set(scope, task.id)
    if (id !== task.id) setId(task.id)
  }, [scope, task?.id, id, remembered, setId])
  useEffect(() => {
    if (!drafts.notes.size && !drafts.templates.size) return
    // A task can acquire a new workspace, or have none during session startup.
    // Retain its drafts under their original scope until the task is deleted.
    const live = new Set(tasks.map(row => row.id))
    for (const collection of [drafts.notes, drafts.templates]) {
      for (const [key, entry] of collection) if (!live.has(entry.taskId)) collection.delete(key)
    }
  }, [tasks, drafts])
  useEffect(() => {
    // Do not accumulate project IDs once their tasks leave this board.
    if (remembered.size <= 1) return
    const active = new Set(projects)
    for (const key of remembered.keys()) if (key && !active.has(key)) remembered.delete(key)
  }, [projects, remembered])
  const session = task?.executions.at(-1)?.sessionId
  const pendingLabel = t('work.pending')
  const choices = useMemo(() => {
    const pending = new Set(stats?.followUpRuns ? [] : stats?.followUpTasks)
    for (const { taskId, eventId } of stats?.followUpRuns ?? []) {
      const latest = visibleById.get(taskId)?.executions.at(-1)
      if (eventId === (latest?.runId ?? latest?.id)) pending.add(taskId)
    }
    return visible.map(row => <option key={row.id} value={row.id}>
      {row.status === 'done' && pending.has(row.id) ? pendingLabel + ' · ' : ''}{row.title}
    </option>)
  }, [visible, visibleById, stats?.followUpRuns, stats?.followUpTasks, pendingLabel])
  useEffect(() => {
    if (!snapshot.boardOpen || !controller.hasReviewService()) return
    let current: AbortController | undefined
    function refresh() {
      current?.abort()
      const request = current = new AbortController()
      setStats(undefined)
      void readStats(request.signal).then(value => { if (!request.signal.aborted) setStats(value) }).catch(() => {})
    }
    refresh()
    window.addEventListener('dsh:task-board:review-changed', refresh)
    window.addEventListener('focus', refresh)
    return () => {
      current?.abort()
      window.removeEventListener('dsh:task-board:review-changed', refresh)
      window.removeEventListener('focus', refresh)
    }
  }, [controller, snapshot.boardOpen])
  return <section ref={home} className={styles.home} lang={taskBoardLanguage()} aria-label={t('work.home')} data-dsh-work-home="">
    <div className={`${styles.row} ${styles.toolbar}`}>
      <strong className={styles.brand}>ningbainb</strong>
      <select className={styles.project} aria-label={t('work.project')} value={scope}
        title={scope ? controller.workspaceTitle(scope) : t('work.all')} onChange={e => {
          setScope(e.target.value)
          setId(remembered.get(e.target.value) ?? '')
          setNotice(undefined)
        }}>
        <option value="">{t('work.all')}</option>
        {missingProject && <option value={scope}>{controller.workspaceTitle(scope)}</option>}
        {projects.map(key => <option key={key} value={key}>{controller.workspaceTitle(key)}</option>)}
      </select>
      <button type="button" className={css.ghostButton} onClick={() => {
        const opened = !window.dispatchEvent(new Event('dsh:workbench:open', { cancelable: true }))
        setNotice(opened ? undefined : 'work.missing')
      }}>{t('work.inbox')}</button>
      {stats && <>
        <span className={styles.summary}>{stats.mode === 'off' ? t('work.off') : t('work.verified', { accepted: String(stats.accepted), needsWork: String(stats.needsWork) })}</span>
        {!!stats.reassessed && <span>{t('work.recovered', { count: String(stats.reassessed) })}</span>}
        <button type="button" className={css.ghostButton} onClick={() => window.dispatchEvent(new Event('dsh:task-board:open-review'))}>{t('work.manage')}</button>
      </>}
    </div>
    {notice && <span role="status">{t(notice)}</span>}
    {query && query === filter.trim() && snapshot.boardOpen && <NoteMatches key={JSON.stringify([scope, query])} tasks={visible} query={query} controller={controller}
      open={(row, note) => { jump.current = { id: row.id, note }; setId(row.id); clearFilter() }}/>}
    {stats?.rhythms?.map(item => {
      const row = visibleById.get(item.taskId)
      return row && snapshot.boardOpen && <Suggestion key={row.id + ':' + row.updatedAt} item={item} task={row} controller={controller} onConfirm={setId}/>
    })}
    {task ? <>
      <div className={styles.taskRow}>
        <label className={styles.taskLabel}>
          <strong>{t('work.focus')}</strong>
          <select className={styles.focus} aria-label={t('work.focus')} value={task.id} title={task.title} onChange={e => {
            setId(e.target.value)
            setNotice(undefined)
          }}>{choices}</select>
        </label>
        <span className={styles.taskMeta}>{!scope && workspace && controller.workspaceTitle(workspace) + ' · '}{t(`board.status.${task.status}`)} · {formatTime(task.updatedAt)}</span>
        <div className={styles.taskLinks}>
          <button type="button" className={css.ghostButton} onClick={() => controller.openTask(task.id)}>{t('work.details')}</button>
          {session && <button type="button" className={css.ghostButton} onClick={() => {
            try { controller.openSession(session); setNotice(undefined) }
            catch { setNotice('work.sessionUnavailable') }
          }}>{t('work.continue')}</button>}
        </div>
      </div>
      {snapshot.persistence === 'saved' && task.schedule?.enabled && task.schedule.nextRunAt !== undefined &&
        <span role="status">{t('work.scheduled', { time: formatScheduleTime(task.schedule.nextRunAt, task.schedule.timezone) })}</span>}
      <Journal key={identity} drafts={drafts.notes} {...{ task, controller, snapshot, draft, identity }}/>
    </> : <div className={`${styles.row} ${styles.firstSteps}`}>
      <p>{t(missingProject ? 'work.noTasks' : 'work.empty')}</p>
      {(['brief', 'compare', 'check'] as const).map(kind => <button key={kind} type="button" className={css.ghostButton}
        onClick={() => draft({ title: t(`work.${kind}`), prompt: t(`work.${kind}Prompt`), description: '' })}>
        {t(`work.${kind}`)}
      </button>)}
    </div>}
    <Templates key={identity} identity={identity} drafts={drafts.templates} task={task} draft={draft}/>
  </section>
}
