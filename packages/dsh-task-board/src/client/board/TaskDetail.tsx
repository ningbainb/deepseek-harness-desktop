/**
 * Task detail: the full view of one task — content, prompt, execution
 * history — and the only place execution can be triggered. Also offers
 * delete (with confirmation), manual status moves, and a jump to the
 * execution's session transcript.
 */
import { useEffect, useId, useState } from 'react'
import type { BoardController } from '../../core/controller.ts'
import type { Evidence } from '../../core/runs.ts'
import { nextRunAtMs } from '../../core/schedule.ts'
import { ScheduleTiming } from './ScheduleTiming.tsx'
import { TaskEdits, useTaskEdit, useWhaleTask } from './WhaleTask.tsx'
import { reviewableExecution } from '../../core/run-feedback.ts'
import { PERSONAL_ROUTINE_REQUEST_ALLOWANCE_EXHAUSTED, PERSONAL_ROUTINE_REQUEST_ALLOWANCE_UNAVAILABLE } from '../../core/task-scheduler-contract.ts'
import { MANUAL_STATUSES, type ExecutionRecord, type TaskRecord, type TaskStatus } from '../../core/tasks.ts'
import { describeWorkflow } from '../../core/workflow-compiler.ts'
import { t, taskBoardLanguage, type TaskBoardKey } from '../locales.ts'
import css from '../board.module.css'
import { ConfirmDialog } from './ConfirmDialog.tsx'
import { useDialogFocus } from './dialog-focus.ts'
import { formatScheduleTime, formatTime } from './TaskCard.tsx'
import { EvidencePanel } from './EvidencePanel.tsx'
import { PersistenceNotice } from './PersistenceNotice.tsx'
import { RunFeedback } from './RunFeedback.tsx'
import { BROWSER_START_INTERRUPTED } from '../../core/execution.ts'
import { ForgetDeliveryChecks } from './DeliveryReview.tsx'
import { effectiveWorkflow, type useWorkflowSync } from './workflow-sync.tsx'
import reviewStyles from './DeliveryReview.module.css'
import {
  buildWorkflowFromDraft,
  validateWorkflowDraft,
  type WorkflowDraftError,
  workflowDraftFromDefinition,
  WorkflowRuleFields,
  type WorkflowDraftState,
} from './WorkflowFields.tsx'
import type { PersistenceStatus } from '../../core/persistence.ts'

export interface WorkflowRuntimeInfo {
  id: string
  enabled: boolean
  monitorState?: 'watching' | 'listening' | 'unavailable' | 'checking' | 'paused' | 'board'
  runsCount: number
  lastTriggeredAt?: number
  lastSessionId?: string
  lastOutcome?: 'succeeded' | 'failed'
  lastError?: string
}

export interface WorkflowPendingApproval {
  approvalId: string
  workflowId: string
  title: string
  eventKind: string
  approvalMode: string
  at: number
  detail?: string
}

export interface WorkflowTriggerReceiptItem {
  workflowId: string
  title: string
  eventKind: string
  at: number
  detail?: string
}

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
  if (error === BROWSER_START_INTERRUPTED) return t('work.interrupted')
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
  const savedCron = schedule?.cron ?? task.suggestedCron ?? task.workflow?.trigger.cron ?? '0 9 * * *'
  const [cron, setCron] = useState(savedCron)
  const [error, setError] = useState<string>()
  const errorId = useId()
  const { enabled, nextRunAt, lastTriggeredAt } = schedule ?? {}
  useTaskEdit(cron !== savedCron || !!error)
  // A background run advancing the next occurrence must not reset text being edited.
  useEffect(() => { setCron(savedCron); setError(undefined) }, [task.id, savedCron])

  const apply = (value: string, next?: boolean) => {
    const trimmed = value.trim()
    setCron(trimmed)
    if (next === undefined && trimmed === savedCron) { setError(undefined); return }
    if (next !== false && nextRunAtMs(trimmed, Date.now()) === undefined) {
      setError(t('detail.schedule.invalid'))
      return
    }
    const ok = controller.setSchedule(task.id, {
      ...(next === undefined ? {} : { enabled: next }), ...(next === false ? {} : { cron: trimmed }),
    })
    setError(ok ? undefined : t('detail.schedule.invalid'))
  }
  const saveCron = (value: string) => apply(value)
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
          checked={!!enabled}
          onChange={event => { apply(cron, event.target.checked) }}
        />
        <span>{t('detail.schedule.enable')}</span>
      </label>
      <div className={css.scheduleEditor}>
        <div className={css.scheduleRow}>
          <input
            className={`${css.input} ${css.scheduleInput}${error !== undefined ? ` ${css.scheduleInputInvalid}` : ''}`}
            value={cron}
            placeholder="0 9 * * *"
            spellCheck={false}
            aria-label={t('detail.schedule.cron')}
            aria-invalid={!!error}
            aria-describedby={error ? errorId : undefined}
            onChange={event => { setCron(event.target.value); setError(undefined) }}
            onBlur={() => { saveCron(cron) }}
            onKeyDown={event => {
              if (event.nativeEvent.isComposing) return
              if (event.key === 'Enter') saveCron(cron)
              if (event.key === 'Escape' && (cron !== savedCron || error)) {
                event.preventDefault()
                event.stopPropagation()
                setCron(savedCron)
                setError(undefined)
              }
            }}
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
        <ScheduleTiming cron={cron} onChange={saveCron} />
      </div>
      {error !== undefined && <p id={errorId} role="alert" className={css.formError}>{error}</p>}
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
export function TaskDetail({
  onHandoff,
  controller,
  task,
  active = true,
  evidence,
  persistence = 'saved',
  workflowRuntime,
  workflowTriggers = [],
  workflowSync,
  workflowsLoaded,
}: {
  controller: BoardController
  task: TaskRecord
  onHandoff(): void
  active?: boolean
  evidence?: Evidence
  persistence?: PersistenceStatus
  workflowRuntime?: WorkflowRuntimeInfo
  workflowTriggers?: readonly WorkflowTriggerReceiptItem[]
  workflowSync: ReturnType<typeof useWorkflowSync>
  workflowsLoaded: boolean
}) {
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [edits, setEdits] = useState(0)
  const focus = useDialogFocus(active)
  const [editingRule, setEditingRule] = useState<string>()
  const [wfDraft, setWfDraft] = useState<WorkflowDraftState>(() => workflowDraftFromDefinition(effectiveWorkflow(task)))
  const [ruleError, setRuleError] = useState<WorkflowDraftError>()
  const [saveError, setSaveError] = useState(false)
  const running = task.status === 'running'
  const current = task
  const rule = effectiveWorkflow(current)
  const manual = rule?.trigger.kind === 'manual'
  const local = rule?.trigger.kind === 'cron'
  const sync = workflowSync.jobs.get(task.id)
  const wfBusy = sync?.phase === 'pending'
  const workflowEnabled = local ? !!current.schedule?.enabled : !manual && !!workflowRuntime?.enabled
  const unknown = !local && !manual && (!workflowsLoaded || !!sync)
  const monitor = workflowRuntime?.monitorState
  const status = unknown ? t('workflow.unconfirmed') : manual ? t('workflow.trigger.manual')
    : !local && !workflowRuntime ? t('workflow.unregistered') : !workflowEnabled ? t('detail.workflow.statusPaused')
    : local ? t('detail.workflow.statusActive')
    : monitor === 'watching' || monitor === 'listening' || monitor === 'unavailable' || monitor === 'checking'
      ? t(`workflow.${monitor}`) : t('workflow.registered')
  // Session progress can replace a task while a user is typing. Only changes
  // to the actual rule or its inputs invalidate the current editing session.
  const editingWorkflow = editingRule !== undefined
  const hasPendingEdits = edits > 0 || confirmDelete || editingWorkflow || wfBusy || saveError || persistence !== 'saved'
  const island = useWhaleTask(controller, current, active, hasPendingEdits)
  const ruleVersion = () => JSON.stringify([rule, current.title, current.prompt, workflowEnabled])
  const changed = editingWorkflow && editingRule !== ruleVersion()
  const editRule = () => {
    if (!local && !manual && !workflowsLoaded) {
      workflowSync.refresh()
      return
    }
    setWfDraft(workflowDraftFromDefinition(rule))
    setRuleError(undefined)
    setSaveError(false)
    setEditingRule(ruleVersion())
  }
  const toggleWorkflowEnabled = () => {
    if (!rule || wfBusy) return
    if (manual) { editRule(); return }
    if (!local && !workflowsLoaded) { workflowSync.refresh(); return }
    const enabled = !workflowEnabled
    if (local && !controller.setSchedule(current.id, { enabled, ...(enabled ? { cron: rule.trigger.cron } : {}) })) {
      setSaveError(true)
      return
    }
    setSaveError(false)
    workflowSync.sync(current, enabled)
  }

  const saveWorkflowRule = () => {
    if (wfBusy || changed) return
    if (!local && !manual && !workflowsLoaded) {
      workflowSync.refresh()
      return
    }
    const invalid = validateWorkflowDraft(wfDraft)
    if (invalid) { setRuleError(invalid); return }
    const next = buildWorkflowFromDraft(wfDraft, { intentSummary: current.prompt || current.title })
    if (!next) return
    const schedule = next.trigger.kind === 'cron'
    const enabled = schedule && next.approval.mode !== 'auto' ? false
      : manual ? next.trigger.kind !== 'manual' : workflowEnabled
    const updated = controller.saveWorkflow(current, next, enabled)
    if (!updated) { setSaveError(true); return }
    workflowSync.sync(updated, enabled)
    setSaveError(false)
    setEditingRule(undefined)
  }
  const personalRoutine = current.personalRoutineOwner !== undefined
  const fallbackReason = current.runs?.at(-1)?.fallbackReason
  // The Host also copies the execution error into the run's fallback reason.
  const isolationFallback = routineAllowanceNotice(fallbackReason, personalRoutine) === undefined ? fallbackReason : undefined
  const lastExecution = controller.getCommittedExecution(current.id)
  const reviewable = lastExecution === undefined ? undefined : reviewableExecution(lastExecution)
  const feedback = lastExecution !== undefined && reviewable !== undefined && current.executions.at(-1)?.id === lastExecution.id

  return (
    <div className={css.modalBackdrop} onMouseDown={event => { if (event.target === event.currentTarget) controller.closeTask() }}>
      <div {...focus} className={`${css.detail} ${reviewStyles.detail}`} role="dialog" aria-label={t('detail.title')}>
        <header className={css.detailHeader}>
          <h2 className={css.detailTitle}>{current.title}</h2>
          <span className={css.statusBadge} data-status={current.status}>{t(STATUS_KEY[current.status])}</span>
          <button
            type="button"
            className={css.iconButton}
            data-dialog-start=""
            aria-label={t('detail.close')}
            onClick={() => { controller.closeTask() }}
          >
            ×
          </button>
        </header>

        <TaskEdits.Provider value={setEdits}><div className={css.detailBody}>
          <PersistenceNotice controller={controller} status={persistence} />
          {/* Keep the decision for the saved run above settings and older executions. */}
          {feedback && <RunFeedback
            key={JSON.stringify([current.id, lastExecution.id, reviewable])}
            taskId={current.id}
            executionId={lastExecution.id}
            {...reviewable}
          />}
          {island?.next && <section className={css.detailSection} data-dsh-whale-next="">
            <h4>{t('work.next')}</h4>
            <p className={css.detailText} dir="auto">{island.next}</p>
          </section>}
          <section className={css.detailSection}>
            <div className={css.workflowDetailHead}>
              <h4>{t('detail.description')}</h4>
              {!personalRoutine && <button type="button" data-dsh-task-handoff="" className={css.linkButton}
                disabled={hasPendingEdits || !active} onClick={onHandoff}>{t('work.journal')}</button>}
            </div>
            <p className={css.detailText}>{current.description !== '' ? current.description : '—'}</p>
          </section>

          <section className={css.detailSection}>
            <h4>{t('detail.prompt')}</h4>
            <pre className={css.promptBlock}>{current.prompt !== '' ? current.prompt : current.title}</pre>
            {current.scheduleUsesRunDate && <span className={css.fieldHint}>{t('work.dateHint')}</span>}
          </section>

          {current.workflow !== undefined ? (
            current.workflow.trigger.kind === 'cron'
              ? <ScheduleSection controller={controller} task={current} />
              : (
                <details className={css.workflowAccordion}>
                  <summary className={css.workflowSummary}>
                    <span>{t('detail.schedule.optional')}</span>
                  </summary>
                  <ScheduleSection controller={controller} task={current} />
                </details>
              )
          ) : (
            <ScheduleSection controller={controller} task={current} />
          )}

          {rule !== undefined && (
            <section className={css.detailSection} data-dsh-task-workflow="">
              <div className={css.workflowDetailHead}>
                <h4>{t('detail.workflow')}</h4>
                <div className={css.workflowDetailActions}>
                  <span className={css.workflowStatusPill} role="status"
                    data-enabled={workflowEnabled && !unknown && monitor !== 'unavailable' && monitor !== 'checking'}>
                    {status}
                  </span>
                  <button
                    type="button"
                    className={css.ghostButton}
                    disabled={wfBusy || editingWorkflow}
                    onClick={toggleWorkflowEnabled}
                  >
                    {manual ? t('workflow.chooseTrigger') : !local && !workflowsLoaded ? t('workflow.refresh')
                      : t(workflowEnabled ? 'detail.workflow.pause' : 'detail.workflow.resume')}
                  </button>
                  {!editingWorkflow && (
                    <button
                      type="button"
                      className={css.ghostButton}
                      disabled={wfBusy || (!local && !manual && !workflowsLoaded)}
                      onClick={editRule}
                    >
                      {t('detail.workflow.edit')}
                    </button>
                  )}
                </div>
              </div>
              {sync && workflowSync.notice(sync)}
              {!unknown && !local && workflowEnabled && monitor === 'unavailable' && <p className={css.fieldHint}>
                {t(rule.trigger.kind === 'web-change' ? 'workflow.checkPage' : 'workflow.checkFolder')}
              </p>}
              {saveError && <p role="alert" className={css.formError}>{t('detail.schedule.invalid')}</p>}
              {local && !editingWorkflow && <p className={css.fieldHint}>{t('workflow.localSchedule')}</p>}
              {editingWorkflow ? (
                <div className={css.workflowEditBox} data-dsh-task-workflow-editor="">
                  <WorkflowRuleFields draft={wfDraft} error={ruleError} onChange={patch => {
                    setRuleError(undefined)
                    setSaveError(false)
                    setWfDraft(prev => ({ ...prev, ...patch }))
                  }} />
                  {wfDraft.triggerKind === 'cron' && <p className={css.fieldHint}>
                    {t(wfDraft.approvalMode === 'auto' ? 'workflow.localSchedule' : 'workflow.schedulePaused')}
                  </p>}
                  {changed && <p role="alert" className={css.formError}>{t('workflow.changed')}</p>}
                  <div className={css.workflowEditFooter}>
                    <button
                      type="button"
                      className={css.ghostButton}
                      disabled={wfBusy}
                      onClick={() => { setEditingRule(undefined); setSaveError(false) }}
                    >
                      {t('detail.workflow.cancel')}
                    </button>
                    <button
                      type="button"
                      className={css.primaryButton}
                      disabled={wfBusy || changed}
                      onClick={saveWorkflowRule}
                    >
                      {t('detail.workflow.save')}
                    </button>
                  </div>
                </div>
              ) : (
                <ul className={css.workflowRuleList}>
                  {describeWorkflow(rule, taskBoardLanguage()).map((line, index) => (
                    <li key={index}>{line}</li>
                  ))}
                </ul>
              )}
              {workflowRuntime?.lastSessionId && (
                <div className={css.workflowSessionRow}>
                  <button
                    type="button"
                    className={css.linkButton}
                    onClick={() => { controller.openSession(workflowRuntime.lastSessionId as string) }}
                    title={workflowRuntime.lastSessionId}
                  >
                    {t('detail.workflow.lastSession')} ⌁
                  </button>
                  {workflowRuntime.lastOutcome && (
                    <span className={css.executionBadge} data-result={workflowRuntime.lastOutcome}>
                      {t(RESULT_KEY[workflowRuntime.lastOutcome])}
                    </span>
                  )}
                </div>
              )}
              {workflowRuntime?.lastError && (
                <p className={css.executionError}>{workflowRuntime.lastError}</p>
              )}
              {workflowTriggers.length > 0 && (
                <ul className={css.workflowTriggerHistory} aria-label={t('detail.workflow.recentTriggers')}>
                  {workflowTriggers.slice(-3).reverse().map((item, idx) => (
                    <li key={`${item.at}-${idx}`}>
                      <span>{formatTime(item.at)}</span>
                      {item.detail && <span> · {item.detail}</span>}
                    </li>
                  ))}
                </ul>
              )}
            </section>
          )}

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

          {!feedback && !personalRoutine && !running && current.executions.length > 0 && <ForgetDeliveryChecks key={current.id} taskId={current.id} />}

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
        </div></TaskEdits.Provider>

        <footer className={css.detailFooter}>
          {personalRoutine && <span className={css.detailMeta}>{t('detail.personalRoutine')}</span>}
          <button
            type="button"
            className={feedback ? css.ghostButton : css.primaryButton}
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
          {island?.action}
          <button
            type="button"
            className={`${css.ghostButton} ${reviewStyles.deleteTask}`}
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
          active={active}
          title={t('delete.title')}
          message={t('delete.confirm', { name: current.title })}
          confirmLabel={t('delete.ok')}
          danger
          onCancel={() => { setConfirmDelete(false) }}
          onConfirm={() => {
            setConfirmDelete(false)
            controller.deleteTask(current.id)
            if (rule || sync || workflowRuntime) workflowSync.sync(current)
            controller.closeTask()
          }}
        />
      )}
    </div>
  )
}
