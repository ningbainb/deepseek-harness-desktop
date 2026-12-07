import { useEffect, useRef, useState } from 'react'
import type { SkillCandidate } from '../../core/skill-candidates.ts'
import {
  TASK_SKILL_RELEASES_PATH, type SkillReleaseAction, type SkillReleaseEvent, type SkillReleaseInput, type SkillReleaseState,
} from '../../core/skill-releases.ts'
import css from '../board.module.css'
import { t, type TaskBoardKey } from '../locales.ts'
import { ConfirmDialog } from './ConfirmDialog.tsx'
import { formatTime } from './TaskCard.tsx'

interface Props {
  candidate: SkillCandidate
  state: SkillReleaseState | undefined
  reload: number
  onState: (state: SkillReleaseState | undefined) => void
  onReload: () => void
}

function automaticEventText(event: SkillReleaseEvent): string | undefined {
  const { automatic, fromVersion, toVersion } = event
  if (automatic === 'trial' && toVersion !== null) return t('skillRelease.automaticActivation', { version: String(toVersion) })
  if (automatic === 'rollback' && fromVersion !== null && toVersion !== null) {
    return t('skillRelease.automaticRollback', { version: String(fromVersion), previous: String(toVersion) })
  }
  if (automatic === 'pause' && fromVersion !== null) return t('skillRelease.automaticPause', { version: String(fromVersion) })
  return undefined
}

export function SkillCandidateRelease({ candidate, state, reload, onState, onReload }: Props) {
  const [available, setAvailable] = useState<boolean>()
  const [error, setError] = useState<TaskBoardKey>()
  const [intent, setIntent] = useState<SkillReleaseInput>()
  const [saving, setSaving] = useState(false)
  const [trackUsage, setTrackUsage] = useState(false)
  const active = useRef<AbortController | undefined>(undefined)

  useEffect(() => {
    const controller = new AbortController()
    const query = new URLSearchParams({ name: candidate.name, version: String(candidate.version) })
    void fetch(`${TASK_SKILL_RELEASES_PATH}?${query}`, { cache: 'no-store', signal: controller.signal })
      .then(async response => {
        if (response.status === 503 || response.status === 404) {
          if (!controller.signal.aborted) { setAvailable(false); onState(undefined) }
          return
        }
        if (!response.ok) throw new Error('skill-release-read-failed')
        const data = await response.json() as { state: SkillReleaseState }
        if (!controller.signal.aborted) { setAvailable(true); onState(data.state) }
      }).catch(() => { if (!controller.signal.aborted) setError('skillRelease.readFailed') })
    return () => { controller.abort() }
  }, [candidate.name, candidate.version, reload, onState])

  useEffect(() => () => {
    active.current?.abort()
    active.current = undefined
  }, [])

  function confirm(action: SkillReleaseAction): void {
    if (state === undefined || active.current) return
    setError(undefined)
    setTrackUsage(false)
    setIntent({ id: crypto.randomUUID(), action, name: candidate.name, version: candidate.version, digest: candidate.digest,
      expectedRevision: state.revision, approved: true })
  }

  async function apply(): Promise<void> {
    if (!intent || active.current) return
    const controller = new AbortController()
    active.current = controller
    setSaving(true)
    setError(undefined)
    try {
      const reply = await fetch(TASK_SKILL_RELEASES_PATH, {
        method: 'POST', signal: controller.signal, headers: { 'content-type': 'application/json' },
        body: JSON.stringify(trackUsage && intent.action !== 'disable' ? { ...intent, trackUsage: true } : intent),
      })
      await reply.json()
      if (!reply.ok && reply.status !== 409 && reply.status !== 422) throw new Error('skill-release-write-failed')
      if (controller.signal.aborted) return
      setIntent(undefined)
      if (!reply.ok) setError(reply.status === 409 ? 'skillRelease.conflict' : 'skillRelease.evidenceRequired')
      onReload()
    } catch {
      if (!controller.signal.aborted) setError('skillRelease.writeFailed')
    } finally {
      if (active.current === controller) { active.current = undefined; setSaving(false) }
    }
  }

  if (available === false) return null
  const isCurrent = state?.current?.version === candidate.version
  const activeVersion = state?.current?.version
  const automatic = state?.automatic
  const activeLabel = automatic?.status === 'stable' ? 'skillRelease.automaticStable'
    : automatic ? 'skillRelease.automaticTrial' : 'skillRelease.active'
  const latest = state?.history[0]
  const reversal = latest && latest.revision === state?.revision && (latest.automatic === 'rollback' || latest.automatic === 'pause')
    ? automaticEventText(latest) : undefined
  return <section className={css.skillDraftForm} aria-label={t('skillRelease.title')}>
    {state && <>
      <p className={css.detailText} role="status">{activeVersion === undefined ? t('skillRelease.inactive') : t(activeLabel, { version: String(activeVersion) })}</p>
      {automatic && activeVersion !== undefined && <p className={css.fieldHint}>
        {t('skillRelease.automaticReviews', { version: String(activeVersion), accepted: String(automatic.accepted), needsWork: String(automatic.needsWork) })}
      </p>}
      {automatic?.status === 'stable' && <p className={css.fieldHint}>{t('skillRelease.automaticStableReason')}</p>}
      {reversal && <p className={css.detailText}>{reversal}</p>}
      {isCurrent && <p className={css.fieldHint}>{t('skillRelease.invoke', { name: candidate.name })}</p>}
      {!isCurrent && !state.eligibleEvaluationId && !state.activatedBefore && <p className={css.fieldHint}>{t('skillRelease.evidenceRequired')}</p>}
      {state.usage && (state.usage.recording || state.usage.calls > 0) && <p className={css.fieldHint}>
        {t('skillRelease.usage', { calls: String(state.usage.calls), completed: String(state.usage.completed),
          failed: String(state.usage.failed), cancelled: String(state.usage.cancelled) })}{' '}
        {t('skillRelease.reviewedUsage', { accepted: String(state.usage.accepted), needsWork: String(state.usage.needsWork) })}
      </p>}
      <div className={css.modalFooter}>
        {!isCurrent && state.eligibleEvaluationId && <button className={css.ghostButton} type="button"
          onClick={() => confirm('enable')}>{t('skillRelease.enable')}</button>}
        {!isCurrent && state.activatedBefore && <button className={css.ghostButton} type="button"
          onClick={() => confirm('restore')}>{t('skillRelease.restore')}</button>}
        {isCurrent && <button className={css.ghostButton} type="button" onClick={() => confirm('disable')}>{t('skillRelease.disable')}</button>}
        <button className={css.ghostButton} type="button" onClick={onReload}>{t('skillRelease.refresh')}</button>
      </div>
      {state.history.length > 0 && <details>
        <summary>{t('skillRelease.history')}</summary>
        <ul className={css.reviewTasks}>{state.history.map(event => <li key={event.revision}>
          {formatTime(event.createdAt)} · {automaticEventText(event) ?? <>
            {t(`skillRelease.${event.action}`)} v{event.version}
            {event.fromVersion !== null && event.toVersion !== null && ` · v${event.fromVersion} → v${event.toVersion}`}
          </>}
        </li>)}</ul>
      </details>}
    </>}
    {error && !intent && <p className={css.executionError} role="alert">{t(error)}</p>}
    {intent && <ConfirmDialog title={t('skillRelease.confirm', { action: t(`skillRelease.${intent.action}`), version: String(intent.version) })}
      message={t(error ?? (intent.action === 'disable' ? 'skillRelease.confirmDisable' : 'skillRelease.confirmUse'), { name: candidate.name })}
      busy={saving} confirmLabel={t(saving ? 'settings.saving' : `skillRelease.${intent.action}`)}
      onCancel={() => setIntent(undefined)} onConfirm={() => { void apply() }}>
      {state?.usage !== undefined && intent.action !== 'disable' && <label className={css.fieldHint}>
        <input type="checkbox" checked={trackUsage} disabled={saving} onChange={event => setTrackUsage(event.target.checked)} />{' '}
        {t('skillRelease.trackUsage')}
      </label>}
    </ConfirmDialog>}
  </section>
}
