/**
 * Task card: the board's column item. Clicking opens the task detail — it
 * never executes anything directly (detail holds the Run button).
 *
 * Memoized: the card re-renders only when its own task record changes, so a
 * status/filter update on one card (or scrolling) never re-renders every
 * card on the board. The per-card onClick is built with a stable task reference
 * by the board, so the memo boundary is effective.
 */
import { memo } from 'react'
import type { TaskRecord } from '../../core/tasks.ts'
import { executionLabel } from '../../core/tasks.ts'
import { t } from '../locales.ts'
import css from '../board.module.css'

export function formatScheduleTime(ms: number, timeZone?: string): string {
  return new Date(ms).toLocaleString(undefined, { timeZone })
}

/** Compact relative/absolute time label. */
export function formatTime(ms: number): string {
  const date = new Date(ms)
  const now = Date.now()
  const minutes = Math.floor((now - ms) / 60000)
  if (minutes < 1) return t('time.justNow')
  if (minutes < 60) return `${minutes}m`
  if (minutes < 60 * 24) return `${Math.floor(minutes / 60)}h`
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

function workflowBadgeInfo(kind: NonNullable<TaskRecord['workflow']>['trigger']['kind']): { short: string; full: string } | undefined {
  switch (kind) {
    case 'folder-change': return { short: t('card.workflow.folder-change'), full: t('workflow.trigger.folder-change') }
    case 'web-change': return { short: t('card.workflow.web-change'), full: t('workflow.trigger.web-change') }
    case 'task-state': return { short: t('card.workflow.task-state'), full: t('workflow.trigger.task-state') }
    case 'cron': return { short: t('card.scheduled'), full: t('card.scheduled') }
    default: return undefined
  }
}

export function taskCardId(id: string) {
  return 'dsh-task-card-' + id
}

/** One card in a column. */
function TaskCardInner({ task, onClick }: { task: TaskRecord; onClick: () => void }) {
  const latest = task.executions[task.executions.length - 1]
  const runs = task.executions.length
  const workflowKind = task.workflow?.trigger.kind
  const workflowBadge = workflowKind && workflowKind !== 'manual' && !(workflowKind === 'cron' && task.schedule?.enabled)
    ? workflowBadgeInfo(workflowKind)
    : undefined
  return (
    <button
      type="button"
      className={css.card}
      data-status={task.status}
      id={taskCardId(task.id)}
      aria-haspopup="dialog"
      onClick={onClick}
      title={task.description !== '' ? task.description : task.title}
    >
      <span className={css.cardTitle}>{task.title}</span>
      {task.description !== '' && <span className={css.cardExcerpt}>{task.description}</span>}
      <span className={css.cardMeta}>
        <span className={css.cardTime}>{t('board.updated')} {formatTime(task.updatedAt)}</span>
        {task.schedule?.enabled === true && (
          <span
            className={css.cardSchedule}
            title={task.schedule.nextRunAt !== undefined
              ? [t('card.scheduled'), formatScheduleTime(task.schedule.nextRunAt, task.schedule.timezone), task.schedule.timezone].filter(Boolean).join(' · ')
              : t('card.scheduled')}
          >
            {t('card.scheduled')}
          </span>
        )}
        {workflowBadge !== undefined && (
          <span className={css.cardWorkflow} title={task.workflow?.intentSummary ?? workflowBadge.full}>
            {workflowBadge.short}
          </span>
        )}
        {latest !== undefined && (
          <span className={css.cardRun} data-result={latest.result}>
            {runs} {t(runs === 1 ? 'board.run' : 'board.runs')}
          </span>
        )}
        {latest?.sessionId !== undefined && (
          <span className={css.cardSession} title={latest.sessionId}>
            <svg width="13" height="13" viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round">
              <path d="M4 2.5h8A2 2 0 0 1 14 4.5v5a2 2 0 0 1-2 2H7L3 14v-2.75a2 2 0 0 1-1-1.75v-5a2 2 0 0 1 2-2Z"/>
            </svg>
          </span>
        )}
        {task.status === 'running' && <span className={css.cardSpinner} aria-hidden="true" />}
      </span>
      {latest !== undefined && executionLabel(latest) === 'running' && (
        <span className={css.cardRunningLabel}>{t('detail.result.running')}…</span>
      )}
    </button>
  )
}

/** Memoized card: re-renders only when the card's own task record changes. */
export const TaskCard = memo(TaskCardInner)
