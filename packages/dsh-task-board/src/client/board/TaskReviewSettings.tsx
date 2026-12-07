import { useEffect, useState } from 'react'
import { isTaskReviewMode, parseTaskReviewStats, TASK_REVIEW_STATS_PATH, type TaskReviewMode, type TaskReviewStats } from '../../core/task-review-stats.ts'
import { t, type TaskBoardKey } from '../locales.ts'
import css from '../board.module.css'
import { formatTime } from './TaskCard.tsx'
import { SkillDraftForm } from './SkillDraftForm.tsx'
import type { TaskRecord } from '../../core/tasks.ts'

export function TaskReviewSettings({ tasks, onOpenTask }: {
  tasks: readonly TaskRecord[]
  onOpenTask: (id: string) => void
}) {
  const [open, setOpen] = useState(false)
  const [stats, setStats] = useState<TaskReviewStats | null>()
  const [saving, setSaving] = useState(false)
  const [draftTaskId, setDraftTaskId] = useState<string>()
  const [error, setError] = useState<TaskBoardKey>()

  useEffect(() => {
    if (!open) return
    const controller = new AbortController()
    void fetch(TASK_REVIEW_STATS_PATH, { signal: controller.signal, cache: 'no-store' })
      .then(async response => response.ok ? parseTaskReviewStats(await response.json()) ?? null : null)
      .then(value => { if (!controller.signal.aborted) setStats(value) })
      .catch(() => { if (!controller.signal.aborted) setStats(null) })
    return () => { controller.abort() }
  }, [open])

  function close(): void {
    if (saving) return
    setOpen(false)
    setDraftTaskId(undefined)
    setStats(undefined)
    setError(undefined)
  }

  async function setMode(mode: TaskReviewMode): Promise<void> {
    if (stats == null || saving) return
    setSaving(true)
    setError(undefined)
    try {
      const response = await fetch(TASK_REVIEW_STATS_PATH, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ mode, revision: stats.revision }),
      })
      if (!response.ok && response.status !== 409) throw new Error('Task review settings could not be saved')
      const value = await response.json()
      const next = parseTaskReviewStats(response.ok ? value : value?.current)
      if (next === undefined) throw new Error('Invalid task review settings')
      setStats(next)
      if (response.status === 409) setError('taskReview.conflict')
    } catch {
      setError('taskReview.saveFailed')
    } finally {
      setSaving(false)
    }
  }

  const repeats = stats?.repeatedTasks?.flatMap(receipt => {
    const task = tasks.find(item => item.id === receipt.taskId)
    return task === undefined ? [] : [{ task, accepted: receipt.accepted }]
  }) ?? []
  const draftTask = stats?.canExportSkillDraft ? repeats.find(item => item.task.id === draftTaskId)?.task : undefined

  return (
    <>
      <button className={css.ghostButton} type="button" onClick={() => { setOpen(true) }}>{t('taskReview.title')}</button>
      {open && (
        <div className={css.modalBackdrop} onMouseDown={event => { if (event.target === event.currentTarget) close() }}>
          <section className={css.modal} role="dialog" aria-modal="true" aria-label={t('taskReview.title')}>
            <h2 className={css.modalTitle}>{t('taskReview.title')}</h2>
            {stats == null ? (
              <p className={css.detailText} role="status">
                {t(stats === undefined ? 'taskReview.loading' : 'taskReview.unavailable')}
              </p>
            ) : (
              <>
                <label className={css.field}>
                  <span className={css.fieldLabel}>{t('taskReview.mode')}</span>
                  <select className={css.input} value={stats.mode} disabled={saving} onChange={event => {
                    const mode = event.currentTarget.value
                    if (isTaskReviewMode(mode)) void setMode(mode)
                  }}>
                    <option value="off">{t('taskReview.off')}</option>
                    <option value="active">{t('taskReview.active')}</option>
                    <option value="paused">{t('taskReview.paused')}</option>
                  </select>
                </label>
                <p className={css.fieldHint}>{t('taskReview.notice')}</p>
                {stats.mode !== 'off' && (
                  <p className={css.detailText} role="status">
                    {t('taskReview.accepted')} {stats.accepted} · {t('taskReview.needsWork')} {stats.needsWork}
                  </p>
                )}
                {stats.firstReviews && (
                  <p className={css.detailText}>
                    {t('taskReview.firstPass')} {stats.firstReviews.accepted}/{stats.firstReviews.accepted + stats.firstReviews.needsWork}
                  </p>
                )}
                {stats.acceptedDuration && (
                  <p className={css.detailText} data-task-review-duration>
                    {t('taskReview.medianDuration')} {(stats.acceptedDuration.medianMs / 1_000).toLocaleString(undefined, { maximumFractionDigits: 3 })} s
                  </p>
                )}
                {stats.lastRecap && (
                  <p className={css.detailText}>
                    {t('taskReview.lastRecap')} {formatTime(stats.lastRecap.completedAt)}
                    {' · '}{t('taskReview.accepted')} {stats.lastRecap.accepted} · {t('taskReview.needsWork')} {stats.lastRecap.needsWork}
                  </p>
                )}
                {repeats.length > 0 && (
                  <section aria-label={t('taskReview.repeatedTasks')}>
                    <h3 className={css.fieldLabel}>{t('taskReview.repeatedTasks')}</h3>
                    <ul className={css.reviewTasks}>
                      {repeats.map(({ task, accepted }) => (
                        <li key={task.id}>
                          <button className={css.ghostButton} type="button" disabled={saving} onClick={() => {
                            close()
                            onOpenTask(task.id)
                          }}>{task.title}</button>
                          <span>{t('taskReview.accepted')} {accepted}</span>
                          {stats.canExportSkillDraft && <button className={css.ghostButton} type="button" disabled={saving}
                            onClick={() => setDraftTaskId(task.id)}>{t('taskReview.skillDraft')}</button>}
                        </li>
                      ))}
                    </ul>
                  </section>
                )}
                {draftTask && <SkillDraftForm key={draftTask.id} taskId={draftTask.id} title={draftTask.title}
                  revision={stats.revision} onClose={() => setDraftTaskId(undefined)} />}
              </>
            )}
            {error && <p className={css.executionError} role="alert">{t(error)}</p>}
            <footer className={css.modalFooter}>
              <button className={css.ghostButton} type="button" disabled={saving} onClick={close}>{t('detail.close')}</button>
            </footer>
          </section>
        </div>
      )}
    </>
  )
}
