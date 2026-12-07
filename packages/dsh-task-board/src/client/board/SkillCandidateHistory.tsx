import { useEffect, useState } from 'react'
import {
  SKILL_CANDIDATE_PAGE_SIZE, TASK_SKILL_CANDIDATES_PATH,
  type SkillCandidate, type SkillCandidatePage, type SkillCandidateSummary,
} from '../../core/skill-candidates.ts'
import type { SkillReleaseState } from '../../core/skill-releases.ts'
import type { SkillReflectionSuggestion } from '../../core/skill-reflection.ts'
import { t } from '../locales.ts'
import css from '../board.module.css'
import { formatTime } from './TaskCard.tsx'
import { SkillCandidateEvaluation } from './SkillCandidateEvaluation.tsx'
import { SkillCandidateRelease } from './SkillCandidateRelease.tsx'

export function skillCandidateVersionUrl(name: string, version: number): string {
  return `${TASK_SKILL_CANDIDATES_PATH}?${new URLSearchParams({ name, version: String(version) })}`
}

export async function getCandidateData<T>(url: string, signal: AbortSignal): Promise<T> {
  const response = await fetch(url, { signal, cache: 'no-store' })
  if (!response.ok) throw new Error('Skill candidate unavailable')
  return response.json() as Promise<T>
}

function Manifest({ candidate }: { candidate: SkillCandidate }) {
  return <figure className={css.skillCandidatePreview}>
    <figcaption>SKILL.md v{candidate.version}</figcaption>
    <pre className={css.skillCandidateManifest} aria-label={`SKILL.md v${candidate.version}`}>{candidate.manifest}</pre>
  </figure>
}

export function SkillCandidateHistory({ canArchive, canRevise, onRevise }: {
  canArchive: boolean
  canRevise: (taskId: string) => boolean
  onRevise: (candidate: SkillCandidate, reflection?: SkillReflectionSuggestion) => void
}) {
  const [offset, setOffset] = useState(0)
  const [page, setPage] = useState<SkillCandidatePage | null>()
  const [selected, setSelected] = useState<SkillCandidateSummary>()
  const [candidate, setCandidate] = useState<SkillCandidate | null>()
  const [compare, setCompare] = useState(false)
  const [evaluate, setEvaluate] = useState(false)
  const [release, setRelease] = useState<SkillReleaseState>()
  const [releaseReload, setReleaseReload] = useState(0)
  const [candidateReload, setCandidateReload] = useState(0)
  const [previous, setPrevious] = useState<SkillCandidate | null>()
  const canReviseCandidate = candidate && candidate.latestVersion === candidate.version && canRevise(candidate.taskId)

  useEffect(() => {
    const controller = new AbortController()
    void getCandidateData<SkillCandidatePage>(`${TASK_SKILL_CANDIDATES_PATH}?offset=${offset}`, controller.signal)
      .then(value => { if (!controller.signal.aborted) setPage(value) })
      .catch(() => { if (!controller.signal.aborted) setPage(null) })
    return () => { controller.abort() }
  }, [offset, candidateReload])

  useEffect(() => {
    if (selected === undefined) return
    const controller = new AbortController()
    void getCandidateData<SkillCandidate>(skillCandidateVersionUrl(selected.name, selected.version), controller.signal)
      .then(value => { if (!controller.signal.aborted) setCandidate(value) })
      .catch(() => { if (!controller.signal.aborted) setCandidate(null) })
    return () => { controller.abort() }
  }, [selected, candidateReload])

  useEffect(() => {
    if (!compare || !candidate || candidate.version < 2) return
    const controller = new AbortController()
    void getCandidateData<SkillCandidate>(skillCandidateVersionUrl(candidate.name, candidate.version - 1), controller.signal)
      .then(value => { if (!controller.signal.aborted) setPrevious(value) })
      .catch(() => { if (!controller.signal.aborted) setPrevious(null) })
    return () => { controller.abort() }
  }, [candidate, compare])

  function select(version?: SkillCandidateSummary): void {
    setSelected(version)
    setCandidate(undefined)
    setCompare(false)
    setEvaluate(false)
    setRelease(undefined)
    setPrevious(undefined)
  }

  function movePage(next: number): void {
    setPage(undefined)
    select()
    setOffset(next)
  }

  return <section className={css.skillDraftForm} aria-label={t('taskReview.candidates')}>
    {page == null ? <p role="status">{t(page === null ? 'taskReview.candidateReadFailed' : 'taskReview.loading')}</p>
      : page.versions.length === 0 ? <p className={css.fieldHint}>{t('taskReview.noCandidates')}</p>
      : <ul className={css.reviewTasks}>
        {page.versions.map(version => {
          const current = selected?.name === version.name && selected.version === version.version
          return <li key={`${version.name}:${version.version}`}>
            <button className={css.ghostButton} type="button" aria-pressed={current}
              onClick={() => select(current ? undefined : version)}>{version.name} v{version.version}</button>
            <span className={css.fieldHint}>{formatTime(version.createdAt)}</span>
          </li>
        })}
      </ul>}
    {page && (offset > 0 || page.hasMore) && <div className={css.modalFooter}>
      <button className={css.ghostButton} type="button" disabled={offset === 0} onClick={() => movePage(offset - SKILL_CANDIDATE_PAGE_SIZE)}>{t('taskReview.candidatePreviousPage')}</button>
      <button className={css.ghostButton} type="button" disabled={!page.hasMore} onClick={() => movePage(offset + SKILL_CANDIDATE_PAGE_SIZE)}>{t('taskReview.candidateNextPage')}</button>
    </div>}
    {selected && (candidate == null
      ? <p role="status">{t(candidate === null ? 'taskReview.candidateReadFailed' : 'taskReview.loading')}</p>
      : <article key={`${candidate.name}:${candidate.version}:${candidate.digest}`} aria-label={`${candidate.name} v${candidate.version}`} className={css.skillDraftForm}>
        <p className={css.detailText}>{candidate.reason}</p>
        <details>
          <summary>{t('taskReview.candidateSources')} {candidate.sourceCount}</summary>
          <ul className={css.reviewTasks}>
            {candidate.sources.map(source => <li key={source.executionId}><code>{source.executionId}</code> v{source.reviewRevision}</li>)}
          </ul>
        </details>
        {compare && previous == null && <p role="status">{t(previous === null ? 'taskReview.candidateReadFailed' : 'taskReview.loading')}</p>}
        <div className={css.skillCandidateComparison}>
          {compare && previous && <Manifest candidate={previous} />}
          <Manifest candidate={candidate} />
        </div>
        <div className={css.modalFooter}>
          {canArchive && <a className={css.ghostButton} href={`${skillCandidateVersionUrl(candidate.name, candidate.version)}&download=zip`} download>{t('taskReview.exportDraft')}</a>}
          {candidate.version > 1 && <button className={css.ghostButton} type="button" aria-pressed={compare} onClick={() => setCompare(!compare)}>{t('taskReview.compareCandidate')}</button>}
          <button className={css.ghostButton} type="button" aria-expanded={evaluate} onClick={() => setEvaluate(!evaluate)}>{t('skillEvaluation.title')}</button>
          {canReviseCandidate
            && <button className={css.ghostButton} type="button" onClick={() => onRevise(candidate)}>{t('taskReview.reviseCandidate')}</button>}
        </div>
        <SkillCandidateRelease candidate={candidate} state={release} onState={setRelease}
          reload={releaseReload} onReload={() => setReleaseReload(value => value + 1)} />
        {evaluate && <SkillCandidateEvaluation candidate={candidate} release={release}
          onEvaluated={() => setReleaseReload(value => value + 1)}
          onOptimized={() => {
            setCandidateReload(value => value + 1)
            setReleaseReload(value => value + 1)
          }}
          onReflect={canReviseCandidate ? reflection => onRevise(candidate, reflection) : undefined} />}
      </article>)}
  </section>
}
