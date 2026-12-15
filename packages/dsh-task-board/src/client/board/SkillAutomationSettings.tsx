import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { parseSkillAutomationState, TASK_SKILL_AUTOMATION_PATH, type SkillAutomationCommand,
  type SkillAutomationSummary } from '../../core/skill-automation.ts'
import type { TaskRecord } from '../../core/tasks.ts'
import { t, type TaskBoardKey } from '../locales.ts'
import css from '../board.module.css'

type State = ReturnType<typeof parseSkillAutomationState>
type Change = Extract<SkillAutomationCommand, { kind: 'settings' }>
  | ({ kind: 'dismiss' } & Pick<SkillAutomationSummary, 'taskId' | 'sourceProof'>)

export function useSkillAutomationSettings(supported: boolean) {
  const active = useRef<AbortController>(undefined)
  const refreshPending = useRef(false)
  const [status, setStatus] = useState<State>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<TaskBoardKey>()

  const request = useCallback(async function requestState(change?: Change): Promise<void> {
    if (active.current !== undefined) {
      if (change === undefined) refreshPending.current = true
      return
    }
    const controller = new AbortController()
    const { signal } = controller
    active.current = controller
    setBusy(true)
    setError(undefined)
    try {
      const response = await fetch(TASK_SKILL_AUTOMATION_PATH, change === undefined ? {
        signal, cache: 'no-store',
      } : {
        method: 'POST', signal,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(change),
      })
      if (!response.ok && response.status !== 409) throw new Error('Skill automation request failed')
      const body = await response.json()
      if (signal.aborted) return
      const value = parseSkillAutomationState(response.ok ? body : body?.current)
      if (value === undefined) throw new Error('Invalid skill automation status')
      setStatus(value)
      if (response.status === 409) setError('taskReview.automationConflict')
    } catch {
      if (!signal.aborted) {
        if (change === undefined) setStatus(undefined)
        setError(change === undefined ? 'taskReview.automationUnavailable' : 'taskReview.automationUpdateFailed')
      }
    } finally {
      if (active.current === controller) {
        active.current = undefined
        if (refreshPending.current) {
          refreshPending.current = false
          void requestState()
        } else setBusy(false)
      }
    }
  }, [])

  useEffect(() => {
    if (!supported) {
      setStatus(undefined)
      setBusy(false)
      setError(undefined)
      return
    }
    void request()
    return () => {
      active.current?.abort()
      active.current = undefined
      refreshPending.current = false
    }
  }, [supported, request])

  return { status, busy, error, request }
}

export function SkillAutomationSettings({ automation, tasks, disabled, canReview, previewingTaskId,
  onRefresh, onChange, onPreview, onDismiss }: {
  automation: ReturnType<typeof useSkillAutomationSettings>
  tasks: readonly TaskRecord[]
  disabled: boolean
  canReview: boolean
  previewingTaskId?: string
  onRefresh: () => void
  onChange: (enabled: boolean) => void
  onPreview: (task: TaskRecord, summary: SkillAutomationSummary) => void
  onDismiss: (summary: SkillAutomationSummary) => void
}) {
  const { status, busy, error } = automation
  const headingId = useId()
  const noticeId = useId()
  const blocked = disabled || busy
  const drafts = canReview ? status?.drafts.flatMap(summary => {
    const task = tasks.find(task => task.id === summary.taskId)
    return task === undefined ? [] : [{ task, summary }]
  }) : undefined

  return <section className={css.skillAutomation} aria-labelledby={headingId}>
    <div className={css.skillAutomationHead}>
      <h3 className={css.fieldLabel} id={headingId}>{t('taskReview.automationTitle')}</h3>
      <button className={css.ghostButton} type="button" disabled={blocked} onClick={onRefresh}>
        {t('taskReview.automationRefresh')}
      </button>
    </div>
    <label className={`${css.nativeSettingRow} ${css.nativeSettingRowFlush}`}>
      <span className={css.nativeSettingCopy}>
        <span className={css.nativeSettingTitle}>{t('taskReview.automationPermission')}</span>
        <span className={css.fieldHint} id={noticeId}>{t('taskReview.automationNotice')}</span>
      </span>
      <input className={css.nativeSwitch} type="checkbox" aria-label={t('taskReview.automationPermission')} checked={status?.enabled === true} aria-describedby={noticeId}
        disabled={blocked || status === undefined || ((!status.available || !canReview) && !status.enabled)}
        onChange={event => onChange(event.currentTarget.checked)} />
    </label>
    {status?.available === false && <p className={css.fieldHint}>{t('taskReview.automationBackgroundUnavailable')}</p>}
    {status && !canReview && <p className={css.fieldHint}>{t('taskReview.automationReviewInactive')}</p>}
    {busy && <span className={css.fieldHint} role="status">{t('taskReview.automationLoading')}</span>}
    {drafts && (drafts.length === 0 ? <p className={css.fieldHint}>{t('taskReview.automationNoSuggestions')}</p>
      : <ul className={css.reviewTasks} aria-label={t('taskReview.automationPending')}>
        {drafts.map(({ task, summary }) => <li key={`${task.id}:${summary.sourceProof}`}>
          <span className={css.skillAutomationSummary}>
            <strong>{task.title}</strong>
            <span className={css.fieldHint}>{summary.name}{summary.baseVersion > 0 ? ` v${summary.baseVersion}` : ''}</span>
          </span>
          <button className={css.ghostButton} type="button" disabled={blocked || previewingTaskId === task.id}
            onClick={() => onPreview(task, summary)}>{t('taskReview.automationPreview')}</button>
          <button className={css.ghostButton} type="button" disabled={blocked}
            onClick={() => onDismiss(summary)}>{t('taskReview.automationDismiss')}</button>
          {previewingTaskId === task.id && (
            <span className={css.fieldHint} role="status">{t('taskReview.automationPreviewLoading')}</span>
          )}
        </li>)}
      </ul>)}
    {error && <p className={css.executionError} role="alert">{t(error)}</p>}
  </section>
}
