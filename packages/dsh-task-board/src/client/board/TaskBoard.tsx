/**
 * Board view: the multi-column kanban that replaces the middle column while
 * active. Cards open the task detail (never execute directly); the header
 * offers filter, new-task, and a back-to-chat escape.
 */
import { memo, useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactElement } from 'react'
import { WorkHome, type WorkDrafts } from './WorkHome.tsx'
import type { NewTaskInput } from '../../core/tasks.ts'
import { selectedTaskOf, type BoardController } from '../../core/controller.ts'
import { COLUMNS, type TaskRecord, type TaskStatus } from '../../core/tasks.ts'
import { taskWorkspace } from '../../core/work-context.ts'
import { t, type TaskBoardKey } from '../locales.ts'
import css from '../board.module.css'
import { NewTaskModal } from './NewTaskModal.tsx'
import { useWorkflowSync } from './workflow-sync.tsx'
import { formatTime, TaskCard, taskCardId } from './TaskCard.tsx'
import {
  TaskDetail,
  type WorkflowPendingApproval,
  type WorkflowRuntimeInfo,
  type WorkflowTriggerReceiptItem,
} from './TaskDetail.tsx'
import { TaskReviewSettings } from './TaskReviewSettings.tsx'
import { PersistenceNotice } from './PersistenceNotice.tsx'
import { EmptyStateWhaleArt } from './empty-state-art.tsx'

const PILOT_WORKFLOWS_PATH = '/api/dsh-desktop-compat/workflows'
const PILOT_WORKFLOWS_APPROVE_PATH = '/api/dsh-desktop-compat/workflows/approve'

interface WorkflowsState {
  loaded?: boolean
  workflows: readonly WorkflowRuntimeInfo[]
  recentTriggers: readonly WorkflowTriggerReceiptItem[]
  pendingApprovals: readonly WorkflowPendingApproval[]
  focusWorkflow?: string
}

const EMPTY_WORKFLOWS: WorkflowsState = { workflows: [], recentTriggers: [], pendingApprovals: [] }

/** Column status → locale key. */
const STATUS_KEY: Record<TaskStatus, TaskBoardKey> = {
  backlog: 'board.status.backlog',
  todo: 'board.status.todo',
  running: 'board.status.running',
  done: 'board.status.done',
  failed: 'board.status.failed',
}

// Records are immutable. Reuse folded text between keystrokes without retaining
// deleted tasks or their contents after a session changes.
const searchable = new WeakMap<TaskRecord, { title: string; description?: string }>()
function matchesFilter(task: TaskRecord, words: readonly string[]): boolean {
  if (!words.length) return true
  let text = searchable.get(task)
  if (!text) {
    text = { title: task.title.normalize('NFKC').toLowerCase() }
    searchable.set(task, text)
  }
  for (const word of words) {
    if (text.title.includes(word)) continue
    text.description ??= task.description.normalize('NFKC').toLowerCase()
    if (!text.description.includes(word)) return false
  }
  return true
}

/** Leave Tab and Enter native. Arrows move between cards without opening them. */
function focusAdjacentTask(event: KeyboardEvent<HTMLDivElement>) {
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.nativeEvent.isComposing) return
  const card = event.target
  if (!(card instanceof HTMLButtonElement) || !card.hasAttribute('data-status') || !card.parentElement) return
  let target: Element | null = null
  if (event.key === 'ArrowUp') target = card.previousElementSibling
  if (event.key === 'ArrowDown') target = card.nextElementSibling
  if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
    const row = Array.prototype.indexOf.call(card.parentElement.children, card)
    const next = event.key === 'ArrowRight' ? 'nextElementSibling' : 'previousElementSibling'
    let column = card.closest('section')?.[next]
    while (column) {
      const cards = column.querySelectorAll('button[data-status]')
      if (cards.length) { target = cards[Math.min(row, cards.length - 1)]; break }
      column = column[next]
    }
  }
  if (target instanceof HTMLButtonElement) {
    event.preventDefault()
    target.focus()
  }
}

/**
 * Memoized per-card adapter: with a stable `onOpen` from the board and an
 * immutable task record (only the changed card gets a new object ref), a card
 * re-renders only when its own task changes — not when a sibling card status,
 * the filter, or the selection moves.
 */
const MemoTaskCard = memo(function MemoTaskCard({ task, onOpen }: { task: TaskRecord; onOpen: (id: string) => void }) {
  const onClick = useCallback(() => { onOpen(task.id) }, [task.id, onOpen])
  return <TaskCard task={task} onClick={onClick} />
})

/** Board component; subscribes to the controller snapshot. */
export function TaskBoard({ controller }: { controller: BoardController }) {
  const [snapshot, setSnapshot] = useState(() => controller.getSnapshot())
  useEffect(() => {
    // Keep editors mounted on close, but do not render intermediate scheduler
    // snapshots behind the conversation. Direct detail links can precede open.
    const initial = controller.getSnapshot()
    let last = initial
    let paused = !initial.boardOpen && !initial.selectedTaskId
    const unsubscribe = controller.subscribe(() => {
      const next = controller.getSnapshot()
      if (paused && !next.boardOpen && next.selectedTaskId === last.selectedTaskId) return
      paused = !next.boardOpen && (last.boardOpen || !next.selectedTaskId)
      last = next
      setSnapshot(next)
    })
    // Catch a change between the first render and subscription.
    setSnapshot(previous => previous.tasks === initial.tasks && previous.boardOpen === initial.boardOpen
      && previous.persistence === initial.persistence && previous.selectedTaskId === initial.selectedTaskId ? previous : initial)
    return unsubscribe
  }, [controller])
  const [filter, setFilter] = useState('')
  const search = useRef<HTMLInputElement>(null)
  const createdId = useRef<string>(undefined)
  const board = useRef<HTMLDivElement>(null)
  const cardGrid = useRef<HTMLDivElement>(null)
  const needle = filter.normalize('NFKC').trim().toLowerCase()
  const words = useMemo(() => needle ? [...new Set(needle.split(/\s+/u))] : [], [needle])
  const [showNew, setShowNew] = useState(false)
  const [draft, setDraft] = useState<NewTaskInput>()
  const [home, setHome] = useState(false)
  const [scope, setScope] = useState('')
  const workspace = home ? scope : ''
  const [homeTask, setHomeTask] = useState('')
  const remembered = useMemo(() => new Map<string, string>(), [controller])
  const journalTarget = useRef<string>(undefined)
  useEffect(() => {
    if (!journalTarget.current) return
    const target = journalTarget.current
    journalTarget.current = undefined
    if (!snapshot.boardOpen || !home || snapshot.selectedTaskId || showNew) return
    const journal = board.current?.querySelector<HTMLElement>('[data-dsh-work-journal]')
    if (journal?.dataset.dshWorkJournal === target) journal.querySelector('input')?.focus()
  }, [home, homeTask, snapshot.selectedTaskId, snapshot.boardOpen, showNew])
  // Unfinished notes and template edits stay in this board's memory.
  const drafts = useMemo<WorkDrafts>(() => ({ notes: new Map(), templates: new Map() }), [controller])
  const [approvalError, setApprovalError] = useState(false)
  useEffect(() => {
    const open = () => { controller.closeTask(); setHome(true) }
    window.addEventListener('dsh:task-board:home', open)
    return () => window.removeEventListener('dsh:task-board:home', open)
  }, [controller])
  const [wfState, setWfState] = useState<WorkflowsState>(EMPTY_WORKFLOWS)
  const [wfRefresh, setWfRefresh] = useState(0)
  const [decidingId, setDecidingId] = useState<string>()
  const approvalTarget = useRef<string | undefined>(undefined)
  const approvalBanner = useRef<HTMLElement>(null)
  const refreshWorkflows = useCallback((): void => { setWfRefresh(value => value + 1) }, [])
  const workflowSync = useWorkflowSync(controller, refreshWorkflows)
  useEffect(() => {
    function openApprovals(event: Event) {
      const id = (event as CustomEvent<{ taskId?: unknown }>).detail?.taskId
      approvalTarget.current = typeof id === 'string' && id.length > 0 && id.length <= 128 ? 'task:' + id : ''
      setWfState(state => ({ ...state, pendingApprovals: [], focusWorkflow: undefined }))
      setApprovalError(false)
      refreshWorkflows()
    }
    window.addEventListener('dsh:task-board:approvals', openApprovals)
    return () => window.removeEventListener('dsh:task-board:approvals', openApprovals)
  }, [refreshWorkflows])
  const focusIndex = wfState.focusWorkflow ? wfState.pendingApprovals.findIndex(row => row.workflowId === wfState.focusWorkflow) : -1
  useEffect(() => {
    if (wfState.focusWorkflow === undefined || !snapshot.boardOpen) return
    const banner = approvalBanner.current
    const target = banner?.querySelectorAll('li')[focusIndex] ?? banner
    target?.focus()
  }, [wfState, focusIndex, snapshot.boardOpen])
  useEffect(() => {
    if (!snapshot.boardOpen) {
      approvalTarget.current = undefined
      setWfState(state => state.loaded || state.pendingApprovals.length || state.focusWorkflow !== undefined
        ? { ...state, loaded: false, pendingApprovals: [], focusWorkflow: undefined } : state)
      setApprovalError(false)
      return
    }
    if (typeof fetch !== 'function') return
    let disposed = false
    let activeController: AbortController | undefined
    const loadWorkflows = async (): Promise<void> => {
      if (document.hidden) return
      activeController?.abort()
      const abort = new AbortController()
      activeController = abort
      try {
        const res = await fetch(PILOT_WORKFLOWS_PATH, { signal: abort.signal, cache: 'no-store' })
        if (disposed || abort.signal.aborted) return
        if (!res.ok) throw new Error('Workflow approvals unavailable')
        const body = await res.json() as Partial<WorkflowsState> & { ok?: boolean }
        if (disposed || abort.signal.aborted) return
        if (body?.ok !== true) throw new Error('Invalid workflow response')
        if (approvalTarget.current !== undefined) setApprovalError(false)
        setWfState({
          loaded: Array.isArray(body.workflows),
          workflows: Array.isArray(body.workflows) ? body.workflows : [],
          recentTriggers: Array.isArray(body.recentTriggers) ? body.recentTriggers : [],
          pendingApprovals: Array.isArray(body.pendingApprovals) ? body.pendingApprovals : [],
          focusWorkflow: approvalTarget.current,
        })
        approvalTarget.current = undefined
      } catch {
        // The companion service is optional until a user explicitly navigates to it.
        if (!disposed && !abort.signal.aborted) {
          setWfState(state => state.loaded ? { ...state, loaded: false } : state)
          if (approvalTarget.current !== undefined) setApprovalError(true)
        }
      } finally {
        if (activeController === abort) activeController = undefined
      }
    }
    let timer: ReturnType<typeof setInterval> | undefined
    const onFocus = (): void => { if (!activeController) void loadWorkflows() }
    const onVisibility = () => {
      clearInterval(timer)
      if (document.hidden) {
        activeController?.abort()
        activeController = undefined
        return
      }
      onFocus()
      timer = setInterval(() => { void loadWorkflows() }, 15_000)
    }
    onVisibility()
    window.addEventListener('focus', onFocus)
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      disposed = true
      activeController?.abort()
      clearInterval(timer)
      window.removeEventListener('focus', onFocus)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [wfRefresh, snapshot.boardOpen])
  const decideApproval = async ({ workflowId, approvalId }: WorkflowPendingApproval, decision: 'approve' | 'deny'): Promise<void> => {
    if (!snapshot.boardOpen || typeof fetch !== 'function' || decidingId !== undefined) return
    if (!approvalId) { setApprovalError(true); return }
    setApprovalError(false)
    setDecidingId(workflowId)
    try {
      const response = await fetch(PILOT_WORKFLOWS_APPROVE_PATH, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ workflowId, approvalId, decision }),
      })
      if (!response.ok) setApprovalError(true)
      if (response.ok || response.status === 404 || response.status === 409) {
        setWfState(state => ({
          ...state,
          pendingApprovals: state.pendingApprovals.filter(item => item.approvalId !== approvalId),
          focusWorkflow: undefined,
        }))
      }
    } catch {
      setApprovalError(true)
    } finally {
      refreshWorkflows()
      setDecidingId(undefined)
    }
  }
  const selected = selectedTaskOf(snapshot)
  const approvalTasks = useMemo(() => {
    if (!wfState.pendingApprovals.length) return
    const ids = new Set(wfState.pendingApprovals.map(item => item.workflowId))
    const tasks = new Map<string, string>()
    for (const task of snapshot.tasks) {
      const key = 'task:' + task.id
      if (ids.has(key)) tasks.set(key, task.id)
    }
    return tasks
  }, [snapshot.tasks, wfState.pendingApprovals])
  const selectedWfId = selected ? `task:${selected.id}` : undefined
  const selectedWorkflowRuntime = selectedWfId ? wfState.workflows.find(item => item.id === selectedWfId) : undefined
  const selectedWorkflowTriggers = selectedWfId ? wfState.recentTriggers.filter(item => item.workflowId === selectedWfId) : []
  const worktreeAvailability = controller.getWorktreeAvailability()
  const openTask = useCallback((id: string): void => { controller.openTask(id) }, [controller])
  // A direct detail link also needs the underlying cards. Keep the same
  // elements through unrelated approvals, editor changes and selections.
  const showCards = snapshot.boardOpen || !!snapshot.selectedTaskId
  const columns = useMemo(() => {
    const result = new Map(COLUMNS.map(column => [column.status, [] as ReactElement[]]))
    if (showCards) for (const task of snapshot.tasks) {
      if (workspace && taskWorkspace(task) !== workspace) continue
      if (matchesFilter(task, words)) result.get(task.status)?.push(<MemoTaskCard key={task.id} task={task} onOpen={openTask} />)
    }
    return result
  }, [snapshot.tasks, showCards, words, workspace, openTask])
  const matches = needle ? [...columns.values()].reduce((sum, cards) => sum + cards.length, 0) : 0
  useEffect(() => {
    if (showNew || !snapshot.boardOpen || !createdId.current) return
    const id = createdId.current
    createdId.current = undefined
    document.getElementById(taskCardId(id))?.focus()
  }, [columns, showNew, snapshot.boardOpen])

  // Keep editors mounted across navigation. A direct task selection can also precede the board-open notification.
  if (!snapshot.boardOpen && !selected && !showNew && !home) return null
  return (
    <div ref={board} className={css.board} data-dsh-taskboard-board="" onKeyDown={event => {
      if (event.defaultPrevented || event.nativeEvent.isComposing || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return
      const target = event.target
      if (!(target instanceof HTMLButtonElement) || !target.closest('[data-dsh-note-results]')) return
      const next = event.key === 'ArrowDown' ? target.nextElementSibling
        : event.key === 'ArrowUp' ? target.previousElementSibling : null
      if (event.key !== 'Escape' && !(next instanceof HTMLButtonElement)) return
      event.preventDefault()
      event.stopPropagation()
      if (next instanceof HTMLButtonElement) next.focus()
      else search.current?.focus()
    }}>
      <header className={css.boardHeader}>
        <div className={css.boardViews}>
          <h2 className={css.boardTitle}>{t('board.title')}</h2>
          <button type="button" className={css.ghostButton} aria-expanded={home} data-dsh-work-toggle=""
            onClick={() => setHome(!home)}>
            {t('work.home')}
            <svg aria-hidden="true" width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.4">
              <path d={home ? 'M2 8l4-4 4 4' : 'M2 4l4 4 4-4'} />
            </svg>
          </button>
        </div>
        <div className={css.searchField}>
          <svg aria-hidden="true" width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">
            <circle cx="6.75" cy="6.75" r="4.75"/><path d="M10.3 10.3L14 14" strokeLinecap="round"/>
          </svg>
          <input
            ref={search}
            className={css.search}
            type="search"
            placeholder={t(home ? 'work.search' : 'board.search')}
            value={filter}
            onChange={event => { setFilter(event.target.value) }}
            onKeyDown={event => {
              if (event.nativeEvent.isComposing || event.defaultPrevented || event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return
              if (event.key === 'ArrowDown' || (event.key === 'ArrowUp' && home && needle)
                || (event.key === 'Enter' && needle && !event.repeat)) {
                const card = event.key === 'ArrowUp' || (needle && !matches)
                  ? null : cardGrid.current?.querySelector<HTMLButtonElement>('button[data-status]')
                const first = card ?? board.current?.querySelector<HTMLButtonElement>('[data-dsh-note-results] button')
                if (!first) return
                event.preventDefault()
                event.stopPropagation()
                const unique = card ? matches === 1 : !first.nextElementSibling
                if (event.key === 'Enter' && unique) first.click()
                else first.focus()
              } else if (event.key === 'Escape' && filter) {
                event.preventDefault()
                event.stopPropagation()
                setFilter('')
              }
            }}
            aria-label={t('board.search')}
            aria-description={home ? t('work.search') + ' ' + t('work.searchHint') : t('board.searchHint')}
            title={home ? t('work.searchHint') : t('board.searchHint')}
          />
          {filter && <button type="button" className={css.iconButton} aria-label={t('board.clearSearch')}
            title={t('board.clearSearch')} onClick={() => { setFilter(''); search.current?.focus() }}>×</button>}
        </div>
        <div className={css.boardActions}>
          <button type="button" className={css.primaryButton} onClick={() => { setShowNew(true) }}>
            + {t('board.new')}
          </button>
          {controller.hasReviewService() && <TaskReviewSettings tasks={snapshot.tasks} onOpenTask={openTask} />}
          <button type="button" className={css.ghostButton} onClick={() => { controller.closeBoard() }}>
            {t('board.close')}
          </button>
        </div>
      </header>

      <PersistenceNotice controller={controller} status={snapshot.persistence} />
      {[...workflowSync.jobs.values()].map(job => job.task.id !== selected?.id && workflowSync.notice(job))}
      {approvalError && <span role="alert">{t('work.failed')}</span>}
      {wfState.focusWorkflow !== undefined && (!wfState.pendingApprovals.length || (wfState.focusWorkflow && focusIndex < 0))
        && <span role="status">{t('work.approvalGone')}</span>}

      {wfState.pendingApprovals.length > 0 && (
        <section ref={approvalBanner} tabIndex={-1} className={css.workflowApprovalsBanner} data-dsh-workflow-approvals="" role="region" aria-label={t('workflow.pendingApprovals.title', { count: String(wfState.pendingApprovals.length) })}>
          <div className={css.workflowApprovalsHead}>
            <strong>{t('workflow.pendingApprovals.title', { count: String(wfState.pendingApprovals.length) })}</strong>
          </div>
          <ul className={css.workflowApprovalsList}>
            {wfState.pendingApprovals.map(item => {
              const taskId = approvalTasks?.get(item.workflowId)
              return <li key={item.approvalId ?? item.workflowId} tabIndex={-1} className={css.workflowApprovalRow}>
                <div className={css.workflowApprovalMeta}>
                  <span className={css.workflowApprovalTitle}>{item.title}
                    {taskId && <> <button type="button" className={css.linkButton} aria-haspopup="dialog"
                      data-dsh-approval-task="" onClick={() => openTask(taskId)}>{t('work.details')}</button></>}
                  </span>
                  <span className={css.workflowApprovalDetail}>
                    {t('workflow.pendingApprovals.triggeredAt', { time: formatTime(item.at) })}
                    {item.detail ? ` · ${item.detail}` : ''}
                  </span>
                </div>
                <div className={css.workflowApprovalActions}>
                  <button
                    type="button"
                    className={css.primaryButton}
                    disabled={decidingId !== undefined}
                    onClick={() => { void decideApproval(item, 'approve') }}
                  >
                    {t('workflow.pendingApprovals.approve')}
                  </button>
                  <button
                    type="button"
                    className={css.ghostButton}
                    disabled={decidingId !== undefined}
                    onClick={() => { void decideApproval(item, 'deny') }}
                  >
                    {t('workflow.pendingApprovals.deny')}
                  </button>
                </div>
              </li>
            })}
          </ul>
        </section>
      )}

      {home && <WorkHome id={homeTask} setId={setHomeTask} remembered={remembered} controller={controller} snapshot={snapshot} drafts={drafts} scope={scope} setScope={setScope}
        filter={filter} clearFilter={() => setFilter('')}
        draft={input => { setDraft(input); setShowNew(true) }}/>}
      {snapshot.tasks.length === 0 && wfState.pendingApprovals.length === 0 && (
        <section className={css.emptyHero} data-dsh-board-empty-hero="" aria-label={t('board.emptyHero.title')}>
          <EmptyStateWhaleArt className={css.emptyHeroArt} />
          <div className={css.emptyHeroCopy}>
            <h3>{t('board.emptyHero.title')}</h3>
            <p>{t('board.emptyHero.desc')}</p>
          </div>
          <button type="button" className={css.primaryButton} onClick={() => { setShowNew(true) }}>
            + {t('board.emptyHero.start')}
          </button>
        </section>
      )}

      {needle && <div className={css.matchCount} role="status">
        {matches ? t('board.matchCount', { count: String(matches) }) : t('board.noMatches')}
      </div>}
      <div ref={cardGrid} className={css.columns} onKeyDown={event => {
        if (event.key === 'Escape' && needle && !event.nativeEvent.isComposing && !event.defaultPrevented) {
          event.preventDefault()
          event.stopPropagation()
          search.current?.focus()
        } else focusAdjacentTask(event)
      }}>
        {COLUMNS.map(column => {
          const cards = columns.get(column.status)!
          return (
            <section key={column.status} className={css.column} data-status={column.status} aria-label={t(STATUS_KEY[column.status])}>
              <header className={css.columnHeader}>
                <span className={css.statusDot} data-status={column.status} aria-hidden="true" />
                <h3 className={css.columnTitle}>{t(STATUS_KEY[column.status])}</h3>
                <span className={css.columnCount}>{cards.length}</span>
              </header>
              <div className={css.cards}>
                {cards}
                {!needle && snapshot.tasks.length > 0 && !cards.length && <div className={css.columnEmpty}>{t('board.empty')}</div>}
              </div>
            </section>
          )
        })}
      </div>

      {selected !== undefined && (
        <TaskDetail
          key={selected.id}
          active={snapshot.boardOpen && !showNew}
          controller={controller}
          task={selected}
          onHandoff={() => {
            journalTarget.current = selected.id
            if (scope && taskWorkspace(selected) !== scope) setScope(taskWorkspace(selected) ?? '')
            setHomeTask(selected.id)
            setHome(true)
            controller.closeTask()
          }}
          evidence={controller.getLatestEvidence(selected.id)}
          persistence={snapshot.persistence}
          workflowRuntime={selectedWorkflowRuntime}
          workflowTriggers={selectedWorkflowTriggers}
          workflowSync={workflowSync}
          workflowsLoaded={!!wfState.loaded}
        />
      )}
      {showNew && (
        <NewTaskModal
          active={snapshot.boardOpen}
          controller={controller}
          draft={draft}
          onClose={created => {
            if (created) {
              createdId.current = created.id
              if (created.workflow && created.workflow.trigger.kind !== 'manual') {
                workflowSync.sync(created, created.workflow.trigger.kind !== 'cron' || !!created.schedule?.enabled)
              }
              if (workspace && taskWorkspace(created) !== workspace) setScope('')
              if (!matchesFilter(created, words)) setFilter('')
            }
            setDraft(undefined)
            setShowNew(false)
          }}
          worktreeAvailable={worktreeAvailability.available}
          worktreeReason={worktreeAvailability.reason}
        />
      )}
    </div>
  )
}
