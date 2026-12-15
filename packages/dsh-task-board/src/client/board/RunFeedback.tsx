import { useEffect, useState } from 'react'
import { parseRunFeedbackChange, TASK_RUN_FEEDBACK_PATH, type RunFeedbackChange, type RunFeedbackDecision, type RunFeedbackExecution, type RunFeedbackKey } from '../../core/run-feedback.ts'
import { t, type TaskBoardKey } from '../locales.ts'
import css from '../board.module.css'
import { TaskRunCost } from './TaskRunCost.tsx'
import { DeliveryReview, ForgetDeliveryChecks } from './DeliveryReview.tsx'
import { useTaskEdit } from './WhaleTask.tsx'

export function RunFeedback({ taskId, executionId, sessionId, startedAt, finishedAt }: RunFeedbackKey & RunFeedbackExecution) {
  const [receipt, setReceipt] = useState<RunFeedbackChange | null>()
  const [saving, setSaving] = useState(false)
  useTaskEdit(saving)
  const [error, setError] = useState<TaskBoardKey>()
  const url = `${TASK_RUN_FEEDBACK_PATH}?${new URLSearchParams({ taskId, executionId })}`

  useEffect(() => {
    const controller = new AbortController()
    void fetch(url, { signal: controller.signal, cache: 'no-store' })
      .then(async response => {
        if (!response.ok) return undefined
        const value = await response.json()
        if (value?.sessionId !== sessionId || value.startedAt !== startedAt || value.finishedAt !== finishedAt) return undefined
        return parseRunFeedbackChange(value)
      })
      .then(value => { if (!controller.signal.aborted) setReceipt(value ?? null) })
      .catch(() => { if (!controller.signal.aborted) setReceipt(null) })
    return () => { controller.abort() }
  }, [url, sessionId, startedAt, finishedAt])

  async function submit(decision: RunFeedbackDecision): Promise<void> {
    if (!receipt || saving) return
    setSaving(true)
    setError(undefined)
    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ...receipt, decision }),
      })
      if (!response.ok && response.status !== 409) throw new Error('Run feedback could not be saved')
      const value = await response.json()
      const next = parseRunFeedbackChange(response.ok ? value : value.current)
      if (next === undefined || next.sourceVersion !== receipt.sourceVersion) throw new Error('Invalid run feedback')
      setReceipt(next)
      window.dispatchEvent(new Event('dsh:task-board:review-changed'))
      if (response.status === 409) setError('detail.feedback.conflict')
    } catch {
      setError('detail.feedback.saveFailed')
    } finally {
      setSaving(false)
    }
  }

  if (receipt === undefined) return null
  // The owner can still remove private checks after the run history expires.
  if (receipt === null) return <ForgetDeliveryChecks key={taskId} taskId={taskId} />
  const state = receipt.decision === 'accepted' ? 'detail.feedback.accepted'
    : receipt.decision === 'needs-work' ? 'detail.feedback.needsWork' : 'detail.feedback.pending'
  return (
    <section className={`${css.detailSection} ${css.feedbackCard}`} aria-label={t('detail.feedback.title')}>
      <div className={css.feedbackHeader}>
        <h4>{t('detail.feedback.title')}</h4>
        <p className={css.feedbackBadge} data-decision={receipt.decision ?? 'pending'} role="status">{t(state)}</p>
      </div>
      <div className={css.moveRow}>
        <button className={`${css.ghostButton} ${css.feedbackAcceptBtn}`} type="button" disabled={saving || receipt.decision === 'accepted'} onClick={() => { void submit('accepted') }}>
          {t('detail.feedback.accept')}
        </button>
        <button className={`${css.ghostButton} ${css.feedbackReviseBtn}`} type="button" disabled={saving || receipt.decision === 'needs-work'} onClick={() => { void submit('needs-work') }}>
          {t('detail.feedback.requestChanges')}
        </button>
        {receipt.decision !== null && (
          <button className={css.ghostButton} type="button" disabled={saving} onClick={() => { void submit(null) }}>
            {t('detail.feedback.clear')}
          </button>
        )}
      </div>
      {error && <p className={css.executionError} role="alert">{t(error)}</p>}
      <DeliveryReview key={receipt.sourceVersion} taskId={taskId} executionId={executionId} sourceVersion={receipt.sourceVersion} />
      {receipt.decision === 'accepted' && <TaskRunCost key={receipt.sourceVersion + ':' + receipt.revision}
        taskId={taskId} executionId={executionId} sourceVersion={receipt.sourceVersion} revision={receipt.revision} />}
    </section>
  )
}
