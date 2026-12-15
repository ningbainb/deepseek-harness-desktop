import { useEffect, useRef, useState, type FormEvent, type RefObject } from 'react'
import { TASK_SKILL_DRAFT_PATH } from '../../core/task-review-stats.ts'
import { TASK_SKILL_CANDIDATES_PATH, type SkillDraftInput } from '../../core/skill-candidates.ts'
import { t, type TaskBoardKey } from '../locales.ts'
import css from '../board.module.css'

export interface SkillDraftInitial extends SkillDraftInput {
  version: number
  generation?: { sourceProof: string; sources: number; reviewRevision: number }
  reflectionEvaluationId?: string
}

export function SkillDraftForm({ taskId, title, revision, initial, canExport, canSave, formRef, onClose, onExported, onSaved }: {
  taskId: string
  title: string
  revision: number | undefined
  initial?: SkillDraftInitial
  canExport: boolean
  canSave: boolean
  formRef: RefObject<HTMLFormElement | null>
  onClose: () => void
  onExported: () => void
  onSaved: (version: number) => void
}) {
  const activeRequest = useRef<AbortController>(undefined)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<TaskBoardKey>()
  const generation = initial?.generation
  useEffect(() => () => activeRequest.current?.abort(), [])
  useEffect(() => {
    if (revision !== undefined || activeRequest.current === undefined) return
    activeRequest.current.abort()
    activeRequest.current = undefined
    setSaving(false)
  }, [revision])

  async function submitDraft(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault()
    if (revision === undefined || activeRequest.current !== undefined) return
    const save = (event.nativeEvent as SubmitEvent).submitter?.getAttribute('value') === 'save'
    if (save ? !canSave : !canExport) return
    const data = new FormData(event.currentTarget)
    const name = String(data.get('name') ?? '')
    const description = String(data.get('description') ?? '')
    const body = String(data.get('instructions') ?? '')
    const reason = String(data.get('reason') ?? '').trim()
    if (save && reason === '') {
      setError('taskReview.candidateReasonRequired')
      return
    }
    const request = new AbortController()
    const { signal } = request
    activeRequest.current = request
    setSaving(true)
    setError(undefined)
    try {
      const draft = { taskId, revision, name, description, body }
      const baseVersion = initial?.version ?? 0
      const payload = save ? { ...draft, reason, baseVersion,
        sourceProof: generation?.sourceProof, reflectionEvaluationId: initial?.reflectionEvaluationId }
        : generation ? { ...draft, baseVersion, sourceProof: generation.sourceProof } : draft
      const response = await fetch(save ? TASK_SKILL_CANDIDATES_PATH : TASK_SKILL_DRAFT_PATH, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
        signal,
      })
      if (save) {
        const result: { version?: unknown; code?: string } | null = await response.json().catch(() => null)
        if (signal.aborted) return
        if (response.ok && typeof result?.version === 'number' && Number.isSafeInteger(result.version) && result.version > 0) {
          onSaved(result.version)
        } else if (result?.code === 'skill-candidate-conflict') setError('taskReview.candidateConflict')
        else if (generation && response.status === 409) setError('taskReview.distillationConflict')
        else if (generation && (response.status === 403 || response.status === 503)) setError('taskReview.distillationUnavailable')
        else setError('taskReview.candidateSaveFailed')
        return
      }
      if (signal.aborted) return
      if (generation && response.status === 409) {
        setError('taskReview.distillationConflict')
        return
      }
      if (!response.ok || !response.headers.get('content-type')?.startsWith('application/zip')) throw new Error('Skill draft unavailable')
      const archive = await response.blob()
      if (signal.aborted) return
      const url = URL.createObjectURL(archive)
      const link = document.createElement('a')
      link.href = url
      link.download = name + '-draft.zip'
      document.body.append(link)
      try { link.click() } finally {
        link.remove()
        setTimeout(() => URL.revokeObjectURL(url), 10_000)
      }
      onExported()
    } catch {
      if (!signal.aborted) setError(save ? 'taskReview.candidateSaveFailed' : 'taskReview.draftFailed')
    } finally {
      if (activeRequest.current === request) {
        activeRequest.current = undefined
        if (!signal.aborted) setSaving(false)
      }
    }
  }

  return <section aria-label={t('taskReview.skillDraft')} className={css.skillDraftForm}>
    <h3 className={css.fieldLabel}>{t('taskReview.skillDraft')}</h3>
    <p className={css.fieldHint}>{title}</p>
    {generation && <p className={css.fieldHint}>{t('taskReview.distillationSources', { count: String(generation.sources) })}</p>}
    <form ref={formRef} onSubmit={event => { void submitDraft(event) }}>
      <label className={css.field}>
        <span className={css.fieldLabel}>{t('taskReview.draftName')}</span>
        <input className={css.input} name="name" defaultValue={initial?.name} readOnly={(initial?.version ?? 0) > 0} required maxLength={64} autoFocus />
      </label>
      <label className={css.field}>
        <span className={css.fieldLabel}>{t('taskReview.draftDescription')}</span>
        <input className={css.input} name="description" defaultValue={initial?.description} required maxLength={1024} />
      </label>
      <label className={css.field}>
        <span className={css.fieldLabel}>{t('taskReview.draftInstructions')}</span>
        <textarea className={css.input} name="instructions" defaultValue={initial?.body} required rows={5} maxLength={24576} />
      </label>
      {canSave && <label className={css.field}>
        <span className={css.fieldLabel}>{t('taskReview.candidateReason')}</span>
        <input className={css.input} name="reason" maxLength={512} />
      </label>}
      {revision === undefined && <p className={css.fieldHint} role="status">
        {t(generation ? 'taskReview.distilledDraftUnavailable' : 'taskReview.draftUnavailable')}
      </p>}
      {revision !== undefined && error && <p className={css.executionError} role="alert">{t(error)}</p>}
      <footer className={css.modalFooter}>
        {canExport && <button className={css.primaryButton} type="submit" disabled={saving || revision === undefined}>{t('taskReview.exportDraft')}</button>}
        {canSave && <button className={css.ghostButton} type="submit" value="save" disabled={saving || revision === undefined}>{t('taskReview.saveCandidate')}</button>}
        <button className={css.ghostButton} type="button" onClick={onClose}>{t('detail.close')}</button>
      </footer>
    </form>
  </section>
}
