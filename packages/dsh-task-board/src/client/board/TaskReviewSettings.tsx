import { useEffect, useRef, useState } from 'react'
import { isTaskReviewMode, parseTaskReviewStats, TASK_REVIEW_OPPORTUNITIES_PATH, type SkillOpportunity,
  type TaskReviewMode, type TaskReviewStats } from '../../core/task-review-stats.ts'
import type { SkillCandidate } from '../../core/skill-candidates.ts'
import { t, type TaskBoardKey } from '../locales.ts'
import css from '../board.module.css'
import { formatTime } from './TaskCard.tsx'
import { SkillDraftForm } from './SkillDraftForm.tsx'
import { getCandidateData, SkillCandidateHistory, skillCandidateVersionUrl } from './SkillCandidateHistory.tsx'
import type { TaskRecord } from '../../core/tasks.ts'

interface DraftSelection {
  id: string
  title: string
  canExport: boolean
  canSave: boolean
  initial?: SkillCandidate
}

export function TaskReviewSettings({ tasks, onOpenTask }: {
  tasks: readonly TaskRecord[]
  onOpenTask: (id: string) => void
}) {
  const [open, setOpen] = useState(false)
  const [stats, setStats] = useState<TaskReviewStats | null>()
  const [saving, setSaving] = useState(false)
  const [draftTask, setDraftTask] = useState<DraftSelection>()
  const draftForm = useRef<HTMLFormElement>(null)
  const revisionRequest = useRef<AbortController>()
  const [loadingRevision, setLoadingRevision] = useState(false)
  const [historyOpen, setHistoryOpen] = useState(false)
  const [historyRevision, setHistoryRevision] = useState(0)
  const [savedVersion, setSavedVersion] = useState<number>()
  const [error, setError] = useState<TaskBoardKey>()

  useEffect(() => {
    if (!open) return
    const controller = new AbortController()
    void fetch(TASK_REVIEW_OPPORTUNITIES_PATH, { signal: controller.signal, cache: 'no-store' })
      .then(async response => response.ok ? parseTaskReviewStats(await response.json()) ?? null : null)
      .then(value => { if (!controller.signal.aborted) setStats(value) })
      .catch(() => { if (!controller.signal.aborted) setStats(null) })
    return () => { controller.abort() }
  }, [open])
  useEffect(() => () => revisionRequest.current?.abort(), [])

  function cancelRevision(): void {
    revisionRequest.current?.abort()
    revisionRequest.current = undefined
    setLoadingRevision(false)
  }

  function confirmDiscardDraft(): boolean {
    const form = draftForm.current
    const edited = form !== null && [...form.elements].some(field =>
      (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) && field.value !== field.defaultValue)
    return !edited
      || window.confirm(t('taskReview.draftDiscard'))
  }

  function close(): boolean {
    if (saving || !confirmDiscardDraft()) return false
    cancelRevision()
    setOpen(false)
    setDraftTask(undefined)
    setHistoryOpen(false)
    setSavedVersion(undefined)
    setStats(undefined)
    setError(undefined)
    return true
  }

  async function setMode(mode: TaskReviewMode): Promise<void> {
    if (stats == null || saving) return
    cancelRevision()
    setSaving(true)
    setError(undefined)
    try {
      const response = await fetch(TASK_REVIEW_OPPORTUNITIES_PATH, {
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
    return task === undefined ? [] : [{ ...receipt, task }]
  }) ?? []
  const draftRevision = (stats?.canExportSkillDraft || stats?.canSaveSkillCandidate) && repeats.some(item => item.task.id === draftTask?.id)
    ? stats.revision
    : undefined

  function openDraft(task: Pick<TaskRecord, 'id' | 'title'>, initial?: SkillCandidate): void {
    cancelRevision()
    if (draftTask?.id === task.id && draftTask.initial?.name === initial?.name && draftTask.initial?.version === initial?.version) return
    if (!confirmDiscardDraft()) return
    setSavedVersion(undefined)
    setDraftTask({ id: task.id, title: task.title, canExport: stats?.canExportSkillDraft === true, canSave: stats?.canSaveSkillCandidate === true, initial })
  }

  async function reviseSuggestion(task: TaskRecord, version: NonNullable<SkillOpportunity['candidate']>): Promise<void> {
    if (saving || revisionRequest.current !== undefined) return
    const request = new AbortController()
    revisionRequest.current = request
    setLoadingRevision(true)
    setError(undefined)
    try {
      const candidate = await getCandidateData<SkillCandidate>(skillCandidateVersionUrl(version.name, version.version), request.signal)
      if (request.signal.aborted) return
      if (candidate?.taskId !== task.id || candidate.name !== version.name || candidate.version !== version.version
        || candidate.latestVersion !== version.version || candidate.digest !== version.digest) throw new Error('Candidate version changed')
      openDraft(task, candidate)
    } catch {
      if (!request.signal.aborted) setError('taskReview.candidateReadFailed')
    } finally {
      if (revisionRequest.current === request) cancelRevision()
    }
  }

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
                      {repeats.map(({ task, accepted, skillOpportunity }) => (
                        <li key={task.id}>
                          <button className={css.ghostButton} type="button" disabled={saving} onClick={() => {
                            if (close()) onOpenTask(task.id)
                          }}>{task.title}</button>
                          <span>{t('taskReview.accepted')} {accepted}</span>
                          {(stats.canExportSkillDraft || stats.canSaveSkillCandidate) && <button className={css.ghostButton} type="button" disabled={saving}
                            onClick={() => openDraft(task)}>{t('taskReview.skillDraft')}</button>}
                          {skillOpportunity && (stats.canSaveSkillCandidate || (stats.canExportSkillDraft && !skillOpportunity.candidate)) && (
                            <div className={css.reviewOpportunity} data-task-skill-opportunity>
                              <p className={css.fieldHint}>{t(skillOpportunity.candidate ? 'taskReview.skillOpportunity' : 'taskReview.skillOpportunityCreate',
                                { count: String(skillOpportunity.accepted) })}</p>
                              {skillOpportunity.candidate && <button className={css.ghostButton} type="button" disabled={saving || loadingRevision}
                                onClick={() => { void reviseSuggestion(task, skillOpportunity.candidate!) }}>
                                {t('taskReview.skillOpportunityRevise', { name: skillOpportunity.candidate.name, version: String(skillOpportunity.candidate.version) })}
                              </button>}
                            </div>
                          )}
                        </li>
                      ))}
                    </ul>
                  </section>
                )}
                {draftTask && <SkillDraftForm key={`${draftTask.id}:${draftTask.initial?.name ?? ''}:${draftTask.initial?.version ?? 0}`}
                  taskId={draftTask.id} title={draftTask.title} initial={draftTask.initial}
                  revision={draftRevision} canExport={draftTask.canExport} canSave={draftTask.canSave} formRef={draftForm}
                  onClose={() => { if (confirmDiscardDraft()) { cancelRevision(); setDraftTask(undefined) } }}
                  onExported={() => { cancelRevision(); setDraftTask(undefined) }}
                  onSaved={version => {
                    cancelRevision()
                    setDraftTask(undefined)
                    setStats(current => current?.repeatedTasks === undefined ? current : { ...current,
                      repeatedTasks: current.repeatedTasks.map(item => item.taskId === draftTask.id ? { taskId: item.taskId, accepted: item.accepted } : item),
                    })
                    setSavedVersion(version)
                    setHistoryOpen(true)
                    setHistoryRevision(value => value + 1)
                  }} />}
                {stats.hasSkillCandidates && <>
                  <button className={css.ghostButton} type="button" aria-expanded={historyOpen}
                    onClick={() => setHistoryOpen(!historyOpen)}>{t('taskReview.candidates')}</button>
                  {savedVersion !== undefined && <p role="status">{t('taskReview.candidateSaved')} v{savedVersion}</p>}
                  {historyOpen && <SkillCandidateHistory key={`${stats.revision}:${historyRevision}`}
                    canArchive={stats.canSaveSkillCandidate === true}
                    canRevise={taskId => !saving && stats.canSaveSkillCandidate === true && repeats.some(({ task }) => task.id === taskId)}
                    onRevise={candidate => {
                      const task = repeats.find(item => item.task.id === candidate.taskId)?.task
                      if (task) openDraft(task, candidate)
                    }} />}
                </>}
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
