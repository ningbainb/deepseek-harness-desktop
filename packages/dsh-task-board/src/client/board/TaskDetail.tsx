/**
 * Task detail: the full view of one task — content, prompt, execution
 * history — and the only place execution can be triggered. Also offers
 * delete (with confirmation), manual status moves, and a jump to the
 * execution's session transcript.
 */
import { useEffect, useState } from 'react'
import type { BoardController } from '../../core/controller.ts'
import type { Evidence } from '../../core/runs.ts'
import { isValidCron } from '../../core/schedule.ts'
import { reviewableExecution } from '../../core/run-feedback.ts'
import { PERSONAL_ROUTINE_REQUEST_ALLOWANCE_EXHAUSTED, PERSONAL_ROUTINE_REQUEST_ALLOWANCE_UNAVAILABLE } from '../../core/task-scheduler-contract.ts'
import { MANUAL_STATUSES, type ExecutionRecord, type TaskRecord, type TaskStatus } from '../../core/tasks.ts'
import { t, type TaskBoardKey } from '../locales.ts'
import css from '../board.module.css'
import { ConfirmDialog } from './ConfirmDialog.tsx'
import { formatScheduleTime, formatTime } from './TaskCard.tsx'
import { EvidencePanel } from './EvidencePanel.tsx'
import { PersistenceNotice } from './PersistenceNotice.tsx'
import { RunFeedback } from './RunFeedback.tsx'
import type { PersistenceStatus } from '../../core/persistence.ts'

/** Execution outcome → locale key. */
const RESULT_KEY: Record<NonNullable<ExecutionRecord['result']>, TaskBoardKey> = {
  succeeded: 'detail.result.succeeded',
  failed: 'detail.result.failed',
  cancelled: 'detail.result.cancelled',
}

/** Status → locale key (detail badge). */
const STATUS_KEY: Record<TaskStatus, TaskBoardKey> = {
  backlog: 'board.status.backlog',
  todo: 'board.status.todo',
  running: 'board.status.running',
  done: 'board.status.done',
  failed: 'board.status.failed',
}

function routineAllowanceNotice(error: string | undefined, personalRoutine: boolean): string | undefined {
  if (!personalRoutine || error === undefined) return undefined
  if (error.startsWith(PERSONAL_ROUTINE_REQUEST_ALLOWANCE_EXHAUSTED)) return t('detail.personalRoutine.allowanceExhausted')
  if (error.startsWith(PERSONAL_ROUTINE_REQUEST_ALLOWANCE_UNAVAILABLE)) return t('detail.personalRoutine.allowanceUnavailable')
  return undefined
}

/** One execution-history row. */
function ExecutionRow({ execution, personalRoutine, onOpen }: {
  execution: ExecutionRecord
  personalRoutine: boolean
  onOpen: (sessionId: string) => void
}) {
  const result = execution.result
  const error = routineAllowanceNotice(execution.error, personalRoutine) ?? execution.error
  return (
    <li className={css.executionRow} data-result={result}>
      <span className={css.executionBadge} data-result={result}>
        {result === undefined ? t('detail.result.running') : t(RESULT_KEY[result])}
      </span>
      <span className={css.executionTimes}>
        {t('detail.executionStarted')} {formatTime(execution.startedAt)}
        {(execution.finishedAt ?? execution.endedAt) !== undefined && ` · ${t('detail.executionEnded')} ${formatTime((execution.finishedAt ?? execution.endedAt) as number)}`}
      </span>
      {execution.sessionId !== undefined && (
        <button
          type="button"
          className={css.linkButton}
          onClick={() => { onOpen(execution.sessionId as string) }}
          title={execution.sessionId}
        >
          {t('detail.viewSession')} ⌁
        </button>
      )}
      {error !== undefined && error !== '' && (
        <span className={css.executionError}>{error}</span>
      )}
    </li>
  )
}

/** Common scheduled-run presets (cron → locale label). */
const SCHEDULE_PRESETS: ReadonlyArray<{ cron: string; label: TaskBoardKey }> = [
  { cron: '0 9 * * *', label: 'detail.schedule.preset.daily9' },
  { cron: '0 * * * *', label: 'detail.schedule.preset.hourly' },
  { cron: '*/10 * * * *', label: 'detail.schedule.preset.tenMin' },
  { cron: '0 9 * * 1', label: 'detail.schedule.preset.weeklyMon9' },
]

/** The scheduled-runs editor: enable toggle, cron input + presets, next-run info. */
function ScheduleSection({ controller, task }: { controller: BoardController; task: TaskRecord }) {
  const schedule = task.schedule
  const [cron, setCron] = useState(schedule?.cron ?? '0 9 * * *')
  const [enabled, setEnabled] = useState(schedule?.enabled ?? false)
  const [nextRunAt, setNextRunAt] = useState<number | undefined>(schedule?.nextRunAt)
  const [lastTriggeredAt, setLastTriggeredAt] = useState<number | undefined>(schedule?.lastTriggeredAt)
  const [error, setError] = useState<string | undefined>(undefined)

  // Keep the editor in sync when the task record changes underneath (the
  // schedule rolls forward as runs trigger).
  useEffect(() => {
    setCron(schedule?.cron ?? '0 9 * * *')
    setEnabled(schedule?.enabled ?? false)
    setNextRunAt(schedule?.nextRunAt)
    setLastTriggeredAt(schedule?.lastTriggeredAt)
    setError(undefined)
  }, [task.id, schedule?.enabled, schedule?.cron, schedule?.nextRunAt, schedule?.lastTriggeredAt])

  /** Validate + persist the current cron text (Enter or blur). */
  const saveCron = (value: string): void => {
    const trimmed = value.trim()
    setCron(trimmed)
    if (trimmed === '' || !isValidCron(trimmed)) {
      setError(t('detail.schedule.invalid'))
      return
    }
    setError(undefined)
    if (trimmed !== schedule?.cron) controller.setSchedule(task.id, { cron: trimmed })
  }

  /** Arm/disarm the schedule (arming first persists the edited cron). */
  const toggleEnabled = (next: boolean): void => {
    const trimmed = cron.trim()
    if (next && (trimmed === '' || !isValidCron(trimmed))) {
      setError(t('detail.schedule.invalid'))
      return
    }
    setError(undefined)
    if (next && trimmed !== schedule?.cron) controller.setSchedule(task.id, { cron: trimmed })
    if (controller.setSchedule(task.id, { enabled: next })) setEnabled(next)
  }

  const applyPreset = (preset: string): void => {
    if (preset !== '') saveCron(preset)
  }

  const nextLabel = !enabled || nextRunAt === undefined
    ? t('detail.schedule.notScheduled')
    : nextRunAt <= Date.now()
      ? t('detail.schedule.dueSoon')
      : formatScheduleTime(nextRunAt, schedule?.timezone)
  const lastLabel = lastTriggeredAt === undefined ? '—' : formatScheduleTime(lastTriggeredAt, schedule?.timezone)
  const failure = schedule?.lastFailure?.message
  const failureNotice = routineAllowanceNotice(failure, task.personalRoutineOwner !== undefined) ?? failure

  return (
    <section className={css.detailSection}>
      <h4>{t('detail.schedule')}</h4>
      <label className={css.scheduleToggle}>
        <input
          type="checkbox"
          checked={enabled}
          onChange={event => { toggleEnabled(event.target.checked) }}
        />
        <span>{t('detail.schedule.enable')}</span>
      </label>
      <div className={css.scheduleRow}>
        <input
          className={`${css.input} ${css.scheduleInput}${error !== undefined ? ` ${css.scheduleInputInvalid}` : ''}`}
          value={cron}
          placeholder="0 9 * * *"
          spellCheck={false}
          aria-label={t('detail.schedule.cron')}
          onChange={event => { setCron(event.target.value); setError(undefined) }}
          onBlur={() => { saveCron(cron) }}
          onKeyDown={event => { if (event.key === 'Enter') saveCron(cron) }}
        />
        <select
          className={css.schedulePreset}
          value=""
          aria-label={t('detail.schedule.presets')}
          onChange={event => { applyPreset(event.target.value) }}
        >
          <option value="">{t('detail.schedule.presets')}…</option>
          {SCHEDULE_PRESETS.map(preset => (
            <option key={preset.cron} value={preset.cron}>{t(preset.label)}</option>
          ))}
        </select>
      </div>
      {error !== undefined && <p className={css.formError}>{error}</p>}
      <p className={css.scheduleMeta}>
        {t('detail.schedule.nextRun')} {nextLabel}
        {' · '}{t('detail.schedule.lastTriggered')} {lastLabel}
        {schedule?.timezone !== undefined && <>{' · '}{t('detail.schedule.timezone')} {schedule.timezone}</>}
      </p>
      {failureNotice !== undefined && (
        <p className={css.executionError}>
          {t('detail.schedule.lastFailure')}: {failureNotice}
        </p>
      )}
    </section>
  )
}

/** Task detail overlay. */
export function TaskDetail({ controller, task, evidence, persistence = 'saved' }: { controller: BoardController; task: TaskRecord; evidence?: Evidence; persistence?: PersistenceStatus }) {
  const [confirmDelete, setConfirmDelete] = useState(false)
  const running = task.status === 'running'

  // Keep the overlay in sync if the task record changes underneath.
  const [latest, setLatest] = useState(task)
  useEffect(() => { setLatest(task) }, [task])
  const current = latest
  const personalRoutine = current.personalRoutineOwner !== undefined
  const fallbackReason = current.runs?.at(-1)?.fallbackReason
  // The Host also copies the execution error into the run's fallback reason.
  const isolationFallback = routineAllowanceNotice(fallbackReason, personalRoutine) === undefined ? fallbackReason : undefined
  const lastExecution = controller.getCommittedExecution(current.id)
  const reviewable = lastExecution === undefined ? undefined : reviewableExecution(lastExecution)

  return (
    <div className={css.modalBackdrop} onMouseDown={event => { if (event.target === event.currentTarget) controller.closeTask() }}>
      <div className={css.detail} role="dialog" aria-label={t('detail.title')}>
        <header className={css.detailHeader}>
          <h2 className={css.detailTitle}>{current.title}</h2>
          <span className={css.statusBadge} data-status={current.status}>{t(STATUS_KEY[current.status])}</span>
          <button
            type="button"
            className={css.iconButton}
            aria-label={t('detail.close')}
            onClick={() => { controller.closeTask() }}
          >
            ×
          </button>
        </header>

        <div className={css.detailBody}>
          <PersistenceNotice controller={controller} status={persistence} />
          <section className={css.detailSection}>
            <h4>{t('detail.description')}</h4>
            <p className={css.detailText}>{current.description !== '' ? current.description : '—'}</p>
          </section>

          <section className={css.detailSection}>
            <h4>{t('detail.prompt')}</h4>
            <pre className={css.promptBlock}>{current.prompt !== '' ? current.prompt : current.title}</pre>
          </section>

          <ScheduleSection controller={controller} task={current} />

          <section className={css.detailSection}>
            <h4>{t('detail.isolation')}</h4>
            <p className={css.detailText}>
              {current.isolationMode === 'git-worktree' ? t('detail.isolation.worktree') : t('detail.isolation.shared')}
            </p>
            {isolationFallback !== undefined && (
              <p className={css.executionError}>{t('detail.isolation.fallback')}: {isolationFallback}</p>
            )}
          </section>

          {evidence !== undefined && (
            <EvidencePanel
              evidence={evidence}
              onOpenSession={sessionId => { controller.openSession(sessionId) }}
              onOpenWorktree={() => { controller.openRun(evidence.runId) }}
              onCommit={controller.hasReviewService() ? async evidenceId => { await controller.commitEvidence(evidenceId) } : undefined}
              onMerge={controller.hasReviewService() ? async evidenceId => { await controller.mergeEvidence(evidenceId) } : undefined}
              onKeep={controller.hasReviewService() ? async evidenceId => { await controller.keepEvidence(evidenceId) } : undefined}
              onDiscard={controller.hasReviewService() ? async evidenceId => { await controller.discardEvidence(evidenceId, true) } : undefined}
            />
          )}

          <section className={css.detailSection}>
            <h4>{t('detail.execution')}</h4>
            {current.executions.length === 0 ? (
              <p className={css.detailText}>{t('detail.noExecution')}</p>
            ) : (
              <ul className={css.executionList}>
                {[...current.executions].reverse().map(execution => (
                  <ExecutionRow
                    key={execution.id}
                    execution={execution}
                    personalRoutine={personalRoutine}
                    onOpen={sessionId => { controller.openSession(sessionId) }}
                  />
                ))}
              </ul>
            )}
          </section>

          {/* A saved execution can still be reviewed while its task has an unsaved edit. */}
          {lastExecution !== undefined && reviewable !== undefined && persistence !== 'saving' && (
            <RunFeedback
              key={JSON.stringify([current.id, lastExecution.id, reviewable])}
              taskId={current.id}
              executionId={lastExecution.id}
              {...reviewable}
            />
          )}

          <section className={css.detailSection}>
            <h4>{t('board.status')}</h4>
            <div className={css.moveRow}>
              {MANUAL_STATUSES.map(status => (
                <button
                  key={status}
                  type="button"
                  className={css.ghostButton}
                  disabled={current.status === status || running}
                  onClick={() => { controller.moveTask(current.id, status) }}
                >
                  {t(`status.move.${status}` as TaskBoardKey)}
                </button>
              ))}
            </div>
          </section>
        </div>

        <footer className={css.detailFooter}>
          {personalRoutine && <span className={css.detailMeta}>{t('detail.personalRoutine')}</span>}
          <button
            type="button"
            className={css.primaryButton}
            disabled={personalRoutine || running || persistence !== 'saved'}
            onClick={() => {
              // Running kicks off a real agent session; close the detail so
              // the whole board stays visible while the task executes.
              controller.closeTask()
              void controller.rerunTask(current.id)
            }}
          >
            {current.executions.length === 0 ? t('detail.run') : t('detail.rerun')}
          </button>
          <button
            type="button"
            className={css.dangerButton}
            onClick={() => { setConfirmDelete(true) }}
          >
            {t('detail.delete')}
          </button>
          <span className={css.detailMeta}>
            {t('board.created')} {formatTime(current.createdAt)}
          </span>
        </footer>
      </div>

      {confirmDelete && (
        <ConfirmDialog
          title={t('delete.title')}
          message={t('delete.confirm', { name: current.title })}
          confirmLabel={t('delete.ok')}
          danger
          onCancel={() => { setConfirmDelete(false) }}
          onConfirm={() => {
            setConfirmDelete(false)
            controller.deleteTask(current.id)
            controller.closeTask()
          }}
        />
      )}
    </div>
  )
}
