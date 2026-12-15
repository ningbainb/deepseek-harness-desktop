import { useEffect, useId, useRef, useState } from 'react'
import { isTaskReviewMode, parseTaskReviewStats, TASK_REVIEW_OPPORTUNITIES_PATH, type SkillOpportunity,
  type TaskReviewMode, type TaskReviewStats } from '../../core/task-review-stats.ts'
import type { SkillCandidate } from '../../core/skill-candidates.ts'
import { parseSkillDistillationReply, TASK_SKILL_DISTILLATION_PATH } from '../../core/skill-distillation.ts'
import { applySkillReflection, type SkillReflectionSuggestion } from '../../core/skill-reflection.ts'
import { TASK_SKILL_AUTOMATION_PATH, type SkillAutomationSummary } from '../../core/skill-automation.ts'
import { t, taskBoardLanguage, type TaskBoardKey } from '../locales.ts'
import css from '../board.module.css'
import { formatTime } from './TaskCard.tsx'
import { SkillDraftForm, type SkillDraftInitial } from './SkillDraftForm.tsx'
import { SkillAutomationSettings, useSkillAutomationSettings } from './SkillAutomationSettings.tsx'
import { getCandidateData, SkillCandidateHistory, skillCandidateVersionUrl } from './SkillCandidateHistory.tsx'
import type { TaskRecord } from '../../core/tasks.ts'

interface DraftSelection {
  key: string
  id: string
  title: string
  canExport: boolean
  canSave: boolean
  initial?: SkillDraftInitial
  pending?: SkillAutomationSummary
}

interface DraftRequest {
  taskId: string
  kind: 'revision' | 'generation' | 'automation'
  controller: AbortController
}

function sameSuggestion(left: SkillAutomationSummary, right: SkillAutomationSummary): boolean {
  return left.taskId === right.taskId && left.sourceProof === right.sourceProof
    && left.name === right.name && left.baseVersion === right.baseVersion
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
  const draftRequest = useRef<DraftRequest>(undefined)
  const [loadingDraft, setLoadingDraft] = useState<DraftRequest>()
  const generationNoticeId = useId()
  const [historyOpen, setHistoryOpen] = useState(false)
  const [historyRevision, setHistoryRevision] = useState(0)
  const [savedVersion, setSavedVersion] = useState<number>()
  const [error, setError] = useState<TaskBoardKey>()
  const supportsAutomation = open && stats?.supportsSkillAutomation === true
  const automation = useSkillAutomationSettings(supportsAutomation)

  useEffect(() => {
    const onOpenReview = (): void => { setOpen(true) }
    window.addEventListener('dsh:task-board:open-review', onOpenReview)
    return () => { window.removeEventListener('dsh:task-board:open-review', onOpenReview) }
  }, [])
  useEffect(() => {
    if (!open) return
    const controller = new AbortController()
    void fetch(TASK_REVIEW_OPPORTUNITIES_PATH, { signal: controller.signal, cache: 'no-store' })
      .then(async response => response.ok ? parseTaskReviewStats(await response.json()) ?? null : null)
      .then(value => { if (!controller.signal.aborted) setStats(value) })
      .catch(() => { if (!controller.signal.aborted) setStats(null) })
    return () => { controller.abort() }
  }, [open])
  useEffect(() => () => {
    draftRequest.current?.controller.abort()
    draftRequest.current = undefined
  }, [])

  function clearDraftRequest(): void {
    draftRequest.current = undefined
    setLoadingDraft(undefined)
  }

  function cancelDraftRequest(): void {
    draftRequest.current?.controller.abort()
    clearDraftRequest()
  }

  function cancelPreview(): void {
    if (draftRequest.current?.kind === 'automation') cancelDraftRequest()
  }

  function startDraftRequest(taskId: string, kind: DraftRequest['kind']): AbortController {
    draftRequest.current?.controller.abort()
    const request = { taskId, kind, controller: new AbortController() }
    draftRequest.current = request
    setLoadingDraft(request)
    setError(undefined)
    return request.controller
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
    cancelDraftRequest()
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
    cancelDraftRequest()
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
      window.dispatchEvent(new Event('dsh:task-board:review-changed'))
      if (supportsAutomation && next.supportsSkillAutomation === true && next.revision !== stats.revision) {
        void automation.request()
      }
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
  const canGenerate = stats?.mode === 'active' && stats.canDistillSkill === true && stats.canSaveSkillCandidate === true
  const canReviewAutomation = supportsAutomation && stats.mode === 'active' && stats.canSaveSkillCandidate === true
  const generatingTaskId = loadingDraft?.kind === 'generation' ? loadingDraft.taskId : undefined
  const previewingTaskId = loadingDraft?.kind === 'automation' ? loadingDraft.taskId : undefined
  const draftRepeat = repeats.find(item => item.task.id === draftTask?.id)
  const generation = draftTask?.initial?.generation
  const pending = draftTask?.pending
  const pendingTask = pending && tasks.find(task => task.id === pending.taskId)
  const canUseGeneratedDraft = pending === undefined ? canGenerate && draftRepeat?.skillOpportunity !== undefined
    : canReviewAutomation && pendingTask !== undefined && automation.status?.drafts.some(row => sameSuggestion(row, pending))
  const canUseDraft = generation === undefined || (!saving && stats?.revision === generation.reviewRevision && canUseGeneratedDraft)
  const draftRevision = canUseDraft && (draftRepeat || pendingTask) && (stats?.canExportSkillDraft || stats?.canSaveSkillCandidate)
    ? stats.revision
    : undefined

  useEffect(() => {
    if (previewingTaskId !== undefined && !tasks.some(task => task.id === previewingTaskId)
      && draftRequest.current?.kind === 'automation' && draftRequest.current.taskId === previewingTaskId) {
      draftRequest.current.controller.abort()
      draftRequest.current = undefined
      setLoadingDraft(undefined)
    }
  }, [previewingTaskId, tasks])

  function openDraft(task: Pick<TaskRecord, 'id' | 'title'>, initial?: SkillDraftInitial, pending?: SkillAutomationSummary): void {
    cancelDraftRequest()
    const source = initial?.generation
    const key = JSON.stringify([task.id, initial?.name, initial?.version, source?.sourceProof, source?.reviewRevision,
      initial?.reflectionEvaluationId, pending !== undefined])
    if (draftTask?.key === key || !confirmDiscardDraft()) return
    setSavedVersion(undefined)
    const canExport = stats?.canExportSkillDraft === true && (pending === undefined || repeats.some(row => row.task.id === task.id))
    setDraftTask({ key, id: task.id, title: task.title, canExport, canSave: stats?.canSaveSkillCandidate === true, initial, pending })
  }

  function reviseCandidate(candidate: SkillCandidate, reflection?: SkillReflectionSuggestion): void {
    const task = repeats.find(item => item.task.id === candidate.taskId)?.task
    if (!task) return
    if (reflection === undefined) {
      openDraft(task, candidate)
      return
    }
    const body = applySkillReflection(candidate.body, reflection.kind, taskBoardLanguage())
    if (body === undefined) {
      setError('skillEvaluation.reflectionUnavailable')
      return
    }
    setError(undefined)
    openDraft(task, { name: candidate.name, description: candidate.description, version: candidate.version, body,
      reflectionEvaluationId: reflection.evaluationId })
  }

  async function reviseSuggestion(task: TaskRecord, version: NonNullable<SkillOpportunity['candidate']>): Promise<void> {
    if (saving || draftRequest.current?.kind === 'revision') return
    const request = startDraftRequest(task.id, 'revision')
    try {
      const candidate = await getCandidateData<SkillCandidate>(skillCandidateVersionUrl(version.name, version.version), request.signal)
      if (request.signal.aborted) return
      if (candidate?.taskId !== task.id || candidate.name !== version.name || candidate.version !== version.version
        || candidate.latestVersion !== version.version || candidate.digest !== version.digest) throw new Error('Candidate version changed')
      clearDraftRequest()
      openDraft(task, candidate)
    } catch {
      if (!request.signal.aborted) setError('taskReview.candidateReadFailed')
    } finally {
      if (draftRequest.current?.controller === request) clearDraftRequest()
    }
  }

  async function generateDraft(task: TaskRecord, opportunity: SkillOpportunity): Promise<void> {
    const pending = draftRequest.current
    if (!canGenerate || saving || (pending?.kind === 'generation' && pending.taskId === task.id)) return
    const request = startDraftRequest(task.id, 'generation')
    const { revision } = stats
    const { signal } = request
    try {
      const response = await fetch(TASK_SKILL_DISTILLATION_PATH, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ taskId: task.id, revision, locale: taskBoardLanguage(), approved: true }),
        signal,
      })
      if (signal.aborted) return
      if (!response.ok) {
        if (response.status === 422) setError('taskReview.distillationInsufficient')
        else if (response.status === 409) setError('taskReview.distillationConflict')
        else setError('taskReview.distillationUnavailable')
        return
      }
      const result = parseSkillDistillationReply(await response.json())
      if (signal.aborted) return
      if (result === undefined) throw new Error('Invalid skill distillation reply')
      const { baseVersion, sourceProof, ...draft } = result.draft
      const candidate = opportunity.candidate
      if (baseVersion !== (candidate?.version ?? 0) || (candidate && draft.name !== candidate.name)) {
        setError('taskReview.distillationConflict')
        return
      }
      clearDraftRequest()
      openDraft(task, { ...draft, version: baseVersion, generation: { sourceProof, sources: result.sources, reviewRevision: revision } })
    } catch {
      if (!signal.aborted) setError('taskReview.distillationUnavailable')
    } finally {
      if (draftRequest.current?.controller === request) clearDraftRequest()
    }
  }

  function changeAutomation(enabled: boolean): void {
    const status = automation.status
    if (saving || automation.busy || status === undefined || (enabled && (!status.available || stats?.mode !== 'active'))) return
    cancelPreview()
    void automation.request({ kind: 'settings', enabled, revision: status.revision, locale: taskBoardLanguage() })
  }

  function dismissSuggestion(summary: SkillAutomationSummary): void {
    if (saving || automation.busy) return
    if (pending && sameSuggestion(pending, summary)) {
      if (!confirmDiscardDraft()) return
      setDraftTask(undefined)
    }
    cancelPreview()
    void automation.request({ kind: 'dismiss', taskId: summary.taskId, sourceProof: summary.sourceProof })
  }

  async function previewSuggestion(task: TaskRecord, summary: SkillAutomationSummary): Promise<void> {
    const request = draftRequest.current
    if (!canReviewAutomation || saving || automation.busy
      || (request?.kind === 'automation' && request.taskId === task.id)) return
    const { signal } = startDraftRequest(task.id, 'automation')
    const { revision } = stats
    const query = new URLSearchParams({ taskId: task.id, sourceProof: summary.sourceProof })
    try {
      const response = await fetch(`${TASK_SKILL_AUTOMATION_PATH}?${query}`, { signal, cache: 'no-store' })
      if (signal.aborted) return
      if (response.status === 409 || response.status === 404) {
        setError('taskReview.automationPreviewChanged')
        return
      }
      if (!response.ok) throw new Error('Skill draft preview unavailable')
      const result = parseSkillDistillationReply(await response.json())
      if (signal.aborted) return
      if (result === undefined) throw new Error('Invalid skill draft preview')
      const { baseVersion, sourceProof, ...draft } = result.draft
      if (draft.name !== summary.name || baseVersion !== summary.baseVersion || sourceProof !== summary.sourceProof) {
        setError('taskReview.automationPreviewChanged')
        return
      }
      clearDraftRequest()
      openDraft(task, { ...draft, version: baseVersion, generation: { sourceProof, sources: result.sources, reviewRevision: revision } }, summary)
    } catch {
      if (!signal.aborted) setError('taskReview.automationPreviewFailed')
    } finally {
      if (draftRequest.current?.controller.signal === signal) clearDraftRequest()
    }
  }

  return (
    <>
      <button className={css.ghostButton} type="button" onClick={() => { setOpen(true) }}>{t('taskReview.title')}</button>
      {open && (
        <div className={css.modalBackdrop} onMouseDown={event => { if (event.target === event.currentTarget) close() }}>
          <section className={`${css.modal} ${css.reviewModal}`} role="dialog" aria-modal="true" aria-label={t('taskReview.title')}>
            <h2 className={css.modalTitle}>{t('taskReview.title')}</h2>
            {stats == null ? (
              <p className={css.detailText} role="status">
                {t(stats === undefined ? 'taskReview.loading' : 'taskReview.unavailable')}
              </p>
            ) : (
              <>
                <div className={css.nativeSettingGroup}>
                  <label className={css.nativeSettingRow}>
                    <span className={css.nativeSettingCopy}>
                      <span className={css.nativeSettingTitle}>{t('taskReview.mode')}</span>
                      <span className={css.fieldHint}>{t('taskReview.notice')}</span>
                    </span>
                    <select className={css.compactSelect} aria-label={t('taskReview.mode')} value={stats.mode} disabled={saving} onChange={event => {
                      const mode = event.currentTarget.value
                      if (isTaskReviewMode(mode)) void setMode(mode)
                    }}>
                      <option value="off">{t('taskReview.off')}</option>
                      <option value="active">{t('taskReview.active')}</option>
                      <option value="paused">{t('taskReview.paused')}</option>
                    </select>
                  </label>
                </div>
                {stats.mode !== 'off' && (
                  <div className={css.reviewStatsStrip}>
                    <div className={css.reviewStatCard} role="status">
                      <span>{t('taskReview.accepted')} / {t('taskReview.needsWork')}</span>
                      <strong>{t('taskReview.accepted')} {stats.accepted} · {t('taskReview.needsWork')} {stats.needsWork}</strong>
                    </div>
                    {stats.firstReviews && (
                      <div className={css.reviewStatCard}>
                        <span>{t('taskReview.firstPass')}</span>
                        <strong>{stats.firstReviews.accepted}/{stats.firstReviews.accepted + stats.firstReviews.needsWork}</strong>
                      </div>
                    )}
                    {stats.acceptedDuration && (
                      <div className={css.reviewStatCard} data-task-review-duration>
                        <span>{t('taskReview.medianDuration')}</span>
                        <strong>{(stats.acceptedDuration.medianMs / 1_000).toLocaleString(undefined, { maximumFractionDigits: 3 })} s</strong>
                      </div>
                    )}
                  </div>
                )}
                {stats.lastRecap && (
                  <p className={css.fieldHint}>
                    {t('taskReview.lastRecap')} {formatTime(stats.lastRecap.completedAt)}
                    {' · '}{t('taskReview.accepted')} {stats.lastRecap.accepted} · {t('taskReview.needsWork')} {stats.lastRecap.needsWork}
                  </p>
                )}
                {repeats.length > 0 && (
                  <section aria-label={t('taskReview.repeatedTasks')}>
                    <h3 className={css.fieldLabel}>{t('taskReview.repeatedTasks')}</h3>
                    {canGenerate && repeats.some(item => item.skillOpportunity !== undefined) && (
                      <p className={css.fieldHint} id={generationNoticeId}>{t('taskReview.distillationNotice')}</p>
                    )}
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
                              {skillOpportunity.candidate && <button className={css.ghostButton} type="button" disabled={saving || loadingDraft?.kind === 'revision'}
                                onClick={() => { void reviseSuggestion(task, skillOpportunity.candidate!) }}>
                                {t('taskReview.skillOpportunityRevise', { name: skillOpportunity.candidate.name, version: String(skillOpportunity.candidate.version) })}
                              </button>}
                              {canGenerate && <>
                                <button className={css.ghostButton} type="button" aria-describedby={generationNoticeId}
                                  disabled={saving || generatingTaskId === task.id}
                                  onClick={() => { void generateDraft(task, skillOpportunity) }}>
                                  {t('taskReview.distillSkill')}
                                </button>
                                {generatingTaskId === task.id && (
                                  <span className={css.fieldHint} role="status">{t('taskReview.distillationLoading')}</span>
                                )}
                              </>}
                            </div>
                          )}
                        </li>
                      ))}
                    </ul>
                  </section>
                )}
                {supportsAutomation && <SkillAutomationSettings automation={automation} tasks={tasks} disabled={saving}
                  canReview={canReviewAutomation} previewingTaskId={previewingTaskId}
                  onRefresh={() => { cancelPreview(); setError(undefined); void automation.request() }}
                  onChange={changeAutomation} onPreview={previewSuggestion} onDismiss={dismissSuggestion} />}
                {draftTask && (pending === undefined || pendingTask !== undefined) && <SkillDraftForm key={draftTask.key}
                  taskId={draftTask.id} title={pendingTask?.title ?? draftTask.title} initial={draftTask.initial}
                  revision={draftRevision} canExport={draftTask.canExport} canSave={draftTask.canSave} formRef={draftForm}
                  onClose={() => { if (confirmDiscardDraft()) { cancelDraftRequest(); setDraftTask(undefined) } }}
                  onExported={() => { cancelDraftRequest(); setDraftTask(undefined) }}
                  onSaved={version => {
                    cancelDraftRequest()
                    setDraftTask(undefined)
                    setStats(current => current?.repeatedTasks === undefined ? current : { ...current,
                      repeatedTasks: current.repeatedTasks.map(item => item.taskId === draftTask.id ? { taskId: item.taskId, accepted: item.accepted } : item),
                    })
                    setSavedVersion(version)
                    setHistoryOpen(true)
                    setHistoryRevision(value => value + 1)
                    if (pending !== undefined || automation.status?.drafts.some(row => row.taskId === draftTask.id)) {
                      void automation.request()
                    }
                  }} />}
                {stats.hasSkillCandidates && <>
                  <button className={css.ghostButton} type="button" aria-expanded={historyOpen}
                    onClick={() => setHistoryOpen(!historyOpen)}>{t('taskReview.candidates')}</button>
                  {savedVersion !== undefined && <p role="status">{t('taskReview.candidateSaved')} v{savedVersion}</p>}
                  {historyOpen && <SkillCandidateHistory key={`${stats.revision}:${historyRevision}`}
                    canArchive={stats.canSaveSkillCandidate === true}
                    canRevise={taskId => !saving && stats.canSaveSkillCandidate === true && repeats.some(({ task }) => task.id === taskId)}
                    onRevise={reviseCandidate} />}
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
