/**
 * Shared Pilot workflow form state + field grid used by both NewTaskModal
 * and TaskDetail rule editing.
 */
import { isValidCron } from '../../core/schedule.ts'
import type {
  WorkflowApprovalMode,
  WorkflowDefinition,
  WorkflowRecoveryAction,
  WorkflowTriggerKind,
} from '../../core/tasks.ts'
import { t } from '../locales.ts'
import css from '../board.module.css'

export interface WorkflowDraftState {
  triggerKind: WorkflowTriggerKind
  cron: string
  folderPath: string
  webUrl: string
  intervalMinutes: string
  sourceTaskId: string
  onTaskState: 'done' | 'failed'
  maxRequests: string
  maxCostUsd: string
  approvalMode: WorkflowApprovalMode
  maxRetries: string
  onFailure: WorkflowRecoveryAction
}

export function workflowDraftFromDefinition(workflow?: WorkflowDefinition): WorkflowDraftState {
  return {
    triggerKind: workflow?.trigger.kind ?? 'manual',
    cron: workflow?.trigger.cron ?? '0 9 * * *',
    folderPath: workflow?.trigger.folderPath ?? '',
    webUrl: workflow?.trigger.url ?? '',
    intervalMinutes: String(workflow?.trigger.intervalMinutes ?? 60),
    sourceTaskId: workflow?.trigger.sourceTaskId ?? '*',
    onTaskState: workflow?.trigger.onTaskState ?? 'done',
    maxRequests: String(workflow?.budget.maxRequests ?? 12),
    maxCostUsd: workflow?.budget.maxCostUsd !== undefined ? String(workflow.budget.maxCostUsd) : '',
    approvalMode: workflow?.approval.mode ?? 'before-write',
    maxRetries: String(workflow?.recovery.maxRetries ?? 1),
    onFailure: workflow?.recovery.onFailure ?? 'notify',
  }
}

export function buildWorkflowFromDraft(
  draft: WorkflowDraftState,
  options: { requireNonManual?: boolean; intentSummary?: string } = {},
): WorkflowDefinition | undefined {
  if (options.requireNonManual && draft.triggerKind === 'manual') return undefined
  const trigger: WorkflowDefinition['trigger'] = { kind: draft.triggerKind }
  if (draft.triggerKind === 'cron' && isValidCron(draft.cron.trim())) {
    trigger.cron = draft.cron.trim()
  }
  if (draft.triggerKind === 'folder-change' && draft.folderPath.trim()) {
    trigger.folderPath = draft.folderPath.trim()
  }
  if (draft.triggerKind === 'web-change' && /^https:\/\//iu.test(draft.webUrl.trim())) {
    trigger.url = draft.webUrl.trim()
    const mins = Number.parseInt(draft.intervalMinutes, 10)
    if (Number.isFinite(mins)) trigger.intervalMinutes = Math.max(15, Math.min(10_080, mins))
  }
  if (draft.triggerKind === 'task-state') {
    trigger.sourceTaskId = draft.sourceTaskId.trim() || '*'
    trigger.onTaskState = draft.onTaskState
  }
  const parsedReq = Number.parseInt(draft.maxRequests, 10)
  const parsedCost = Number.parseFloat(draft.maxCostUsd)
  const parsedRetries = Number.parseInt(draft.maxRetries, 10)
  const summary = options.intentSummary?.trim()
  return {
    trigger,
    budget: {
      ...(Number.isSafeInteger(parsedReq) && parsedReq > 0 ? { maxRequests: Math.min(500, parsedReq) } : {}),
      ...(Number.isFinite(parsedCost) && parsedCost > 0 ? { maxCostUsd: Math.min(1000, parsedCost) } : {}),
    },
    approval: { mode: draft.approvalMode },
    recovery: {
      maxRetries: Number.isSafeInteger(parsedRetries) ? Math.max(0, Math.min(5, parsedRetries)) : 1,
      backoffSeconds: 30,
      onFailure: draft.onFailure,
    },
    ...(summary ? { intentSummary: summary.slice(0, 240) } : {}),
    compiledAt: Date.now(),
  }
}

export function WorkflowRuleFields({
  draft,
  onChange,
}: {
  draft: WorkflowDraftState
  onChange: (patch: Partial<WorkflowDraftState>) => void
}) {
  return (
    <div className={css.workflowGrid}>
      <label className={css.field}>
        <span className={css.fieldLabel}>{t('workflow.trigger')}</span>
        <select
          className={css.input}
          value={draft.triggerKind}
          onChange={event => { onChange({ triggerKind: event.target.value as WorkflowTriggerKind }) }}
        >
          <option value="manual">{t('workflow.trigger.manual')}</option>
          <option value="cron">{t('workflow.trigger.cron')}</option>
          <option value="folder-change">{t('workflow.trigger.folder-change')}</option>
          <option value="web-change">{t('workflow.trigger.web-change')}</option>
          <option value="task-state">{t('workflow.trigger.task-state')}</option>
        </select>
      </label>

      <label className={css.field}>
        <span className={css.fieldLabel}>{t('workflow.approval')}</span>
        <select
          className={css.input}
          value={draft.approvalMode}
          onChange={event => { onChange({ approvalMode: event.target.value as WorkflowApprovalMode }) }}
        >
          <option value="before-write">{t('workflow.approval.before-write')}</option>
          <option value="before-run">{t('workflow.approval.before-run')}</option>
          <option value="auto">{t('workflow.approval.auto')}</option>
        </select>
      </label>

      {draft.triggerKind === 'cron' && (
        <div className={`${css.field} ${css.workflowSpanFull}`}>
          <span className={css.fieldLabel}>{t('detail.schedule.cron')}</span>
          <span className={css.workflowSubHint}>{t('workflow.cronHint')}</span>
          <div className={css.workflowChipRow}>
            {([
              ['0 9 * * *', 'workflow.cron.daily9'],
              ['0 9 * * 1-5', 'workflow.cron.weekday9'],
              ['0 * * * *', 'workflow.cron.hourly'],
              ['0 9 * * 1', 'workflow.cron.weeklyMon9'],
            ] as const).map(([expr, key]) => (
              <button
                key={expr}
                type="button"
                className={`${css.workflowChip} ${draft.cron.trim() === expr ? css.workflowChipActive : ''}`}
                onClick={() => { onChange({ cron: expr }) }}
              >
                {t(key)}
              </button>
            ))}
          </div>
          <input className={css.input} value={draft.cron} placeholder="0 9 * * *" onChange={event => { onChange({ cron: event.target.value }) }} />
        </div>
      )}

      {draft.triggerKind === 'folder-change' && (
        <label className={css.field}>
          <span className={css.fieldLabel}>{t('workflow.folderPath')}</span>
          <input className={css.input} value={draft.folderPath} placeholder="docs/inbox" onChange={event => { onChange({ folderPath: event.target.value }) }} />
        </label>
      )}

      {draft.triggerKind === 'web-change' && (
        <>
          <label className={css.field}>
            <span className={css.fieldLabel}>{t('workflow.url')}</span>
            <input className={css.input} value={draft.webUrl} placeholder="https://example.com/changelog" onChange={event => { onChange({ webUrl: event.target.value }) }} />
          </label>
          <label className={css.field}>
            <span className={css.fieldLabel}>{t('workflow.intervalMinutes')}</span>
            <input className={css.input} type="number" min={15} max={10080} value={draft.intervalMinutes} onChange={event => { onChange({ intervalMinutes: event.target.value }) }} />
          </label>
        </>
      )}

      {draft.triggerKind === 'task-state' && (
        <>
          <label className={css.field}>
            <span className={css.fieldLabel}>{t('workflow.sourceTask')}</span>
            <input className={css.input} value={draft.sourceTaskId} placeholder="*" onChange={event => { onChange({ sourceTaskId: event.target.value }) }} />
          </label>
          <label className={css.field}>
            <span className={css.fieldLabel}>{t('workflow.onTaskState')}</span>
            <select className={css.input} value={draft.onTaskState} onChange={event => { onChange({ onTaskState: event.target.value as 'done' | 'failed' }) }}>
              <option value="done">{t('workflow.onTaskState.done')}</option>
              <option value="failed">{t('workflow.onTaskState.failed')}</option>
            </select>
          </label>
        </>
      )}

      <label className={css.field}>
        <span className={css.fieldLabel}>{t('workflow.maxRequests')}</span>
        <input className={css.input} type="number" min={1} max={500} value={draft.maxRequests} onChange={event => { onChange({ maxRequests: event.target.value }) }} />
      </label>

      <label className={css.field}>
        <span className={css.fieldLabel}>{t('workflow.maxCostUsd')}</span>
        <input className={css.input} type="number" min={0} step="0.05" placeholder="0.50" value={draft.maxCostUsd} onChange={event => { onChange({ maxCostUsd: event.target.value }) }} />
      </label>

      <label className={css.field}>
        <span className={css.fieldLabel}>{t('workflow.retries')}</span>
        <input className={css.input} type="number" min={0} max={5} value={draft.maxRetries} onChange={event => { onChange({ maxRetries: event.target.value }) }} />
      </label>

      <label className={css.field}>
        <span className={css.fieldLabel}>{t('workflow.onFailure')}</span>
        <select className={css.input} value={draft.onFailure} onChange={event => { onChange({ onFailure: event.target.value as WorkflowRecoveryAction }) }}>
          <option value="notify">{t('workflow.onFailure.notify')}</option>
          <option value="pause">{t('workflow.onFailure.pause')}</option>
          <option value="fallback-prompt">{t('workflow.onFailure.fallback-prompt')}</option>
        </select>
      </label>
    </div>
  )
}
