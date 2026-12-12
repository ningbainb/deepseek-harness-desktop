/**
 * Board view: the multi-column kanban that replaces the middle column while
 * active. Cards open the task detail (never execute directly); the header
 * offers filter, new-task, and a back-to-chat escape.
 */
import { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from 'react'
import { WorkHome, type WorkDrafts } from './WorkHome.tsx'
import type { NewTaskInput } from '../../core/tasks.ts'
import { selectedTaskOf, type BoardController } from '../../core/controller.ts'
import { COLUMNS, type TaskRecord, type TaskStatus } from '../../core/tasks.ts'
import { taskWorkspace } from '../../core/work-context.ts'
import { t, type TaskBoardKey } from '../locales.ts'
import css from '../board.module.css'
import { NewTaskModal } from './NewTaskModal.tsx'
import { formatTime, TaskCard } from './TaskCard.tsx'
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

/** Case-insensitive title/description match. */
function matchesFilter(task: TaskRecord, needle: string): boolean {
  if (!needle) return true
  return task.title.toLowerCase().includes(needle) || task.description.toLowerCase().includes(needle)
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
  const needle = filter.trim().toLowerCase()
  const [showNew, setShowNew] = useState(false)
  const [draft, setDraft] = useState<NewTaskInput>()
  const [home, setHome] = useState(false)
  const [scope, setScope] = useState('')
  const workspace = home ? scope : ''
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
      setWfState(state => state.pendingApprovals.length || state.focusWorkflow !== undefined
        ? { ...state, pendingApprovals: [], focusWorkflow: undefined } : state)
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
          workflows: Array.isArray(body.workflows) ? body.workflows : [],
          recentTriggers: Array.isArray(body.recentTriggers) ? body.recentTriggers : [],
          pendingApprovals: Array.isArray(body.pendingApprovals) ? body.pendingApprovals : [],
          focusWorkflow: approvalTarget.current,
        })
        approvalTarget.current = undefined
      } catch {
        // The companion service is optional until a user explicitly navigates to it.
        if (!disposed && !abort.signal.aborted && approvalTarget.current !== undefined) setApprovalError(true)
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
      if (matchesFilter(task, needle)) result.get(task.status)?.push(<MemoTaskCard key={task.id} task={task} onOpen={openTask} />)
    }
    return result
  }, [snapshot.tasks, showCards, needle, workspace, openTask])

  // Keep editors mounted across navigation. A direct task selection can also precede the board-open notification.
  if (!snapshot.boardOpen && !selected && !showNew && !home) return null
  return (
    <div className={css.board} data-dsh-taskboard-board="">
      <header className={css.boardHeader}>
        <h2 className={css.boardTitle}>{t('board.title')}</h2>
        <button type="button" className={css.ghostButton} aria-expanded={home} data-dsh-work-toggle=""
          onClick={() => { setHome(!home); setScope('') }}>{t('work.home')}</button>
        <input
          className={css.search}
          type="search"
          placeholder={t(home ? 'work.search' : 'board.search')}
          value={filter}
          onChange={event => { setFilter(event.target.value) }}
          aria-label={t('board.search')}
          aria-description={home ? t('work.search') : undefined}
          title={home ? t('work.search') : undefined}
        />
        <button
          type="button"
          className={css.primaryButton}
          onClick={() => { setShowNew(true) }}
        >
          + {t('board.new')}
        </button>
        {controller.hasReviewService() && <TaskReviewSettings tasks={snapshot.tasks} onOpenTask={openTask} />}
        <button
          type="button"
          className={css.ghostButton}
          onClick={() => { controller.closeBoard() }}
        >
          {t('board.close')}
        </button>
      </header>

      <PersistenceNotice controller={controller} status={snapshot.persistence} />
      {approvalError && <span role="alert">{t('work.failed')}</span>}
      {wfState.focusWorkflow !== undefined && (!wfState.pendingApprovals.length || (wfState.focusWorkflow && focusIndex < 0))
        && <span role="status">{t('work.approvalGone')}</span>}

      {wfState.pendingApprovals.length > 0 && (
        <section ref={approvalBanner} tabIndex={-1} className={css.workflowApprovalsBanner} data-dsh-workflow-approvals="" role="region" aria-label={t('workflow.pendingApprovals.title', { count: String(wfState.pendingApprovals.length) })}>
          <div className={css.workflowApprovalsHead}>
            <strong>{t('workflow.pendingApprovals.title', { count: String(wfState.pendingApprovals.length) })}</strong>
          </div>
          <ul className={css.workflowApprovalsList}>
            {wfState.pendingApprovals.map(item => (
              <li key={item.approvalId ?? item.workflowId} tabIndex={-1} className={css.workflowApprovalRow}>
                <div className={css.workflowApprovalMeta}>
                  <span className={css.workflowApprovalTitle}>{item.title}</span>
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
            ))}
          </ul>
        </section>
      )}

      {home && <WorkHome controller={controller} snapshot={snapshot} drafts={drafts} scope={scope} setScope={setScope}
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

      <div className={css.columns}>
        {COLUMNS.map(column => {
          const cards = columns.get(column.status)!
          return (
            <section key={column.status} className={css.column} data-status={column.status}>
              <header className={css.columnHeader}>
                <span className={css.statusDot} data-status={column.status} aria-hidden="true" />
                <h3 className={css.columnTitle}>{t(STATUS_KEY[column.status])}</h3>
                <span className={css.columnCount}>{cards.length}</span>
              </header>
              <div className={css.cards}>
                {cards}
                {cards.length === 0 && <div className={css.columnEmpty}>{t('board.empty')}</div>}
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
          evidence={controller.getLatestEvidence(selected.id)}
          persistence={snapshot.persistence}
          workflowRuntime={selectedWorkflowRuntime}
          workflowTriggers={selectedWorkflowTriggers}
          onRefreshWorkflows={refreshWorkflows}
        />
      )}
      {showNew && (
        <NewTaskModal
          controller={controller}
          draft={draft}
          onClose={created => {
            if (created) {
              if (workspace && taskWorkspace(created) !== workspace) setScope('')
              if (!matchesFilter(created, needle)) setFilter('')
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
