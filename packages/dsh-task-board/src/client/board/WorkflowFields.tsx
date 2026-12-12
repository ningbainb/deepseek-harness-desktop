/**
 * Shared Pilot workflow form state + field grid used by both NewTaskModal
 * and TaskDetail rule editing.
 */
import { useEffect, useId, useRef, type InputHTMLAttributes, type ReactNode } from 'react'
import { nextRunAtMs } from '../../core/schedule.ts'
import { ScheduleTiming } from './ScheduleTiming.tsx'
import type {
  WorkflowApprovalMode,
  WorkflowDefinition,
  WorkflowRecoveryAction,
  WorkflowTriggerKind,
} from '../../core/tasks.ts'
import { t, taskBoardLanguage, type TaskBoardKey } from '../locales.ts'
import css from '../board.module.css'
import styles from './WorkflowFields.module.css'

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
  // The intent compiler can set these even though the editor has no controls for them.
  maxTokens?: number
  backoffSeconds?: number
  fallbackPrompt?: string
}

export type WorkflowDraftError = { field: keyof WorkflowDraftState; message: string }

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
    maxTokens: workflow?.budget.maxTokens,
    backoffSeconds: workflow?.recovery.backoffSeconds,
    fallbackPrompt: workflow?.recovery.fallbackPrompt,
  }
}

// Match the desktop webpage watcher before saving. The host still checks the
// destination independently, including DNS, when it starts a watch.
function allowedPage(value: string): boolean {
  if (!/^https:\/\/[^/]/iu.test(value) || /[\u0000-\u0020\u007f\\]/u.test(value)) return false
  let url: URL
  try { url = new URL(value) } catch { return false }
  const host = url.hostname.replace(/\.$/u, '')
  if (url.username || url.password || url.port || !host.includes('.') || /^\d+(\.\d+){3}$/u.test(host)
    || /(?:^|\.)(?:localhost|local|internal|home\.arpa)$/iu.test(host)) return false
  return ![...url.searchParams.keys()].some(key => /(?:api.?key|token|password|secret|signature|credential|authorization|^auth$|^session$|^x-amz-)/iu.test(key))
}

function amount(raw: string): number {
  return /^\+?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/iu.test(raw.trim()) ? Number(raw) : NaN
}

function whole(raw: string, min: number, max: number): boolean {
  const value = amount(raw)
  return Number.isInteger(value) && value >= min && value <= max
}

export function validateWorkflowDraft(draft: WorkflowDraftState): WorkflowDraftError | undefined {
  const issue = (field: keyof WorkflowDraftState, zh: string, en: string) => ({ field, message: taskBoardLanguage() === 'en' ? en : zh })
  if (draft.triggerKind === 'cron' && nextRunAtMs(draft.cron, Date.now()) === undefined) {
    return issue('cron', '请选择常用时间，或填写能实际执行的五段 Cron 表达式。', 'Choose a preset or enter a five-field cron expression with a future run.')
  }
  if (draft.triggerKind === 'folder-change') {
    const path = draft.folderPath.trim()
    if (!path || path.includes('\0')) return issue('folderPath', '请填写工作区内的文件夹路径，例如 docs。', 'Enter a folder in this workspace, such as docs.')
    if (path.length > 512) return issue('folderPath', '文件夹路径不能超过 512 个字符。', 'Use a folder path of at most 512 characters.')
  }
  if (draft.triggerKind === 'web-change') {
    const page = draft.webUrl.trim()
    if (page.length > 1024) return issue('webUrl', '网页地址不能超过 1024 个字符。', 'Use a URL of at most 1,024 characters.')
    if (!allowedPage(page)) return issue('webUrl', '请填写使用标准端口的公开 HTTPS 网页地址，去掉账号、密码或密钥。', 'Enter a public HTTPS URL on the standard port without credentials or access keys.')
    if (!whole(draft.intervalMinutes, 15, 10_080)) return issue('intervalMinutes', '检查间隔应为 15 到 10080 之间的整数分钟。', 'Enter a whole number of minutes from 15 to 10,080.')
  }
  if (draft.triggerKind === 'task-state' && draft.sourceTaskId.trim().length > 128) {
    return issue('sourceTaskId', '关联任务 ID 不能超过 128 个字符。', 'Use a task ID of at most 128 characters.')
  }
  if (!whole(draft.maxRequests, 1, 500)) return issue('maxRequests', '请求次数应为 1 到 500 之间的整数。', 'Enter a whole number of requests from 1 to 500.')
  const cost = amount(draft.maxCostUsd)
  if (draft.maxCostUsd.trim() && (!(cost > 0 && cost <= 1000) || Math.round(cost * 10_000) / 10_000 !== cost)) {
    return issue('maxCostUsd', '请留空或填写 0.0001 到 1000 美元，最多保留四位小数。', 'Leave blank or enter 0.0001 to 1,000 USD with up to four decimal places.')
  }
  if (!whole(draft.maxRetries, 0, 5)) return issue('maxRetries', '重试次数应为 0 到 5 之间的整数。', 'Enter a whole number of retries from 0 to 5.')
  return undefined
}

export function buildWorkflowFromDraft(
  draft: WorkflowDraftState,
  options: { requireNonManual?: boolean; intentSummary?: string } = {},
): WorkflowDefinition | undefined {
  if (options.requireNonManual && draft.triggerKind === 'manual') return undefined
  if (validateWorkflowDraft(draft)) return undefined
  const trigger: WorkflowDefinition['trigger'] = { kind: draft.triggerKind }
  if (draft.triggerKind === 'cron') {
    trigger.cron = draft.cron.trim()
  }
  if (draft.triggerKind === 'folder-change') {
    trigger.folderPath = draft.folderPath.trim()
  }
  if (draft.triggerKind === 'web-change') {
    trigger.url = draft.webUrl.trim()
    trigger.intervalMinutes = Number(draft.intervalMinutes)
  }
  if (draft.triggerKind === 'task-state') {
    trigger.sourceTaskId = draft.sourceTaskId.trim() || '*'
    trigger.onTaskState = draft.onTaskState
  }
  const summary = options.intentSummary?.trim()
  return {
    trigger,
    budget: {
      maxRequests: Number(draft.maxRequests),
      ...(draft.maxTokens !== undefined ? { maxTokens: draft.maxTokens } : {}),
      ...(draft.maxCostUsd.trim() ? { maxCostUsd: Number(draft.maxCostUsd) } : {}),
    },
    approval: { mode: draft.approvalMode },
    recovery: {
      maxRetries: Number(draft.maxRetries),
      backoffSeconds: draft.backoffSeconds ?? 30,
      onFailure: draft.onFailure,
      ...(draft.onFailure === 'fallback-prompt' && draft.fallbackPrompt ? { fallbackPrompt: draft.fallbackPrompt } : {}),
    },
    ...(summary ? { intentSummary: summary.slice(0, 240) } : {}),
    compiledAt: Date.now(),
  }
}

export function WorkflowRuleFields({
  draft,
  onChange,
  error,
}: {
  draft: WorkflowDraftState
  onChange: (patch: Partial<WorkflowDraftState>) => void
  error?: WorkflowDraftError
}) {
  const prefix = useId()
  const invalid = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (!error || !invalid.current) return
    invalid.current.focus({ preventScroll: true })
    invalid.current.scrollIntoView?.({ block: 'nearest' })
  }, [error])

  function input(
    field: 'cron' | 'folderPath' | 'webUrl' | 'intervalMinutes' | 'sourceTaskId' | 'maxRequests' | 'maxCostUsd' | 'maxRetries',
    label: TaskBoardKey,
    attributes: InputHTMLAttributes<HTMLInputElement>,
    presets?: ReactNode,
  ) {
    const id = `${prefix}-${field}`
    const problem = error?.field === field ? error.message : undefined
    return (
      <div className={`${css.field} ${presets ? css.workflowSpanFull : ''}`}>
        <label id={id + '-label'} htmlFor={id} className={css.fieldLabel}>{t(label)}</label>
        {presets}
        <input {...attributes} id={id} className={css.input} value={draft[field]} ref={problem ? invalid : undefined}
          aria-labelledby={id + '-label'} aria-invalid={!!problem} aria-describedby={problem ? id + '-error' : undefined}
          onChange={event => { onChange({ [field]: event.target.value }) }} />
        {problem && <label htmlFor={id} className={styles.error}>
          <span id={id + '-error'} role="alert">{problem}</span>
        </label>}
      </div>
    )
  }

  return (
    <div className={`${css.workflowGrid} ${styles.fields}`}>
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

      {draft.triggerKind === 'cron' && input('cron', 'detail.schedule.cron', { placeholder: '0 9 * * *' },
        <>
          <span className={css.workflowSubHint}>{t('workflow.cronHint')}</span>
          <ScheduleTiming cron={draft.cron} onChange={cron => onChange({ cron })} />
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
                aria-pressed={draft.cron.trim() === expr}
                className={`${css.workflowChip} ${draft.cron.trim() === expr ? css.workflowChipActive : ''}`}
                onClick={() => { onChange({ cron: expr }) }}
              >
                {t(key)}
              </button>
            ))}
          </div>
        </>,
      )}

      {draft.triggerKind === 'folder-change' && input('folderPath', 'workflow.folderPath', { placeholder: 'docs/inbox' })}

      {draft.triggerKind === 'web-change' && (
        <>
          {input('webUrl', 'workflow.url', { inputMode: 'url', placeholder: 'https://example.com/changelog' })}
          {input('intervalMinutes', 'workflow.intervalMinutes', { type: 'number', min: 15, max: 10080 })}
        </>
      )}

      {draft.triggerKind === 'task-state' && (
        <>
          {input('sourceTaskId', 'workflow.sourceTask', { placeholder: '*' })}
          <label className={css.field}>
            <span className={css.fieldLabel}>{t('workflow.onTaskState')}</span>
            <select className={css.input} value={draft.onTaskState} onChange={event => { onChange({ onTaskState: event.target.value as 'done' | 'failed' }) }}>
              <option value="done">{t('workflow.onTaskState.done')}</option>
              <option value="failed">{t('workflow.onTaskState.failed')}</option>
            </select>
          </label>
        </>
      )}

      {input('maxRequests', 'workflow.maxRequests', { type: 'number', min: 1, max: 500 })}
      {/* A number input reports malformed values as an empty optional cap. Keep the actual text for validation. */}
      {input('maxCostUsd', 'workflow.maxCostUsd', { inputMode: 'decimal', placeholder: '0.50' })}
      {input('maxRetries', 'workflow.retries', { type: 'number', min: 0, max: 5 })}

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
