import { useEffect, useRef, useState, type FormEvent, type RefObject } from 'react'
import { TASK_SKILL_DRAFT_PATH } from '../../core/task-review-stats.ts'
import { t } from '../locales.ts'
import css from '../board.module.css'

export function SkillDraftForm({ taskId, title, revision, formRef, onClose, onExported }: {
  taskId: string
  title: string
  revision: number | undefined
  formRef: RefObject<HTMLFormElement>
  onClose: () => void
  onExported: () => void
}) {
  const activeRequest = useRef<AbortController>()
  const [saving, setSaving] = useState(false)
  const [failed, setFailed] = useState(false)
  useEffect(() => () => activeRequest.current?.abort(), [])
  useEffect(() => {
    if (revision !== undefined || activeRequest.current === undefined) return
    activeRequest.current.abort()
    activeRequest.current = undefined
    setSaving(false)
  }, [revision])

  async function exportDraft(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault()
    if (revision === undefined || activeRequest.current !== undefined) return
    const data = new FormData(event.currentTarget)
    const name = String(data.get('name') ?? '')
    const description = String(data.get('description') ?? '')
    const body = String(data.get('instructions') ?? '')
    const request = new AbortController()
    const { signal } = request
    activeRequest.current = request
    setSaving(true)
    setFailed(false)
    try {
      const response = await fetch(TASK_SKILL_DRAFT_PATH, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ taskId, revision, name, description, body }),
        signal,
      })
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
      if (!signal.aborted) setFailed(true)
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
    <form ref={formRef} onSubmit={event => { void exportDraft(event) }}>
      <label className={css.field}>
        <span className={css.fieldLabel}>{t('taskReview.draftName')}</span>
        <input className={css.input} name="name" required maxLength={64} autoFocus />
      </label>
      <label className={css.field}>
        <span className={css.fieldLabel}>{t('taskReview.draftDescription')}</span>
        <input className={css.input} name="description" required maxLength={1024} />
      </label>
      <label className={css.field}>
        <span className={css.fieldLabel}>{t('taskReview.draftInstructions')}</span>
        <textarea className={css.input} name="instructions" required rows={5} maxLength={24576} />
      </label>
      {revision === undefined && <p className={css.fieldHint} role="status">{t('taskReview.draftUnavailable')}</p>}
      {revision !== undefined && failed && <p className={css.executionError} role="alert">{t('taskReview.draftFailed')}</p>}
      <footer className={css.modalFooter}>
        <button className={css.primaryButton} type="submit" disabled={saving || revision === undefined}>{t('taskReview.exportDraft')}</button>
        <button className={css.ghostButton} type="button" onClick={onClose}>{t('detail.close')}</button>
      </footer>
    </form>
  </section>
}
