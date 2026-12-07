import { useEffect, useRef, useState, type FormEvent } from 'react'
import type { SkillCandidate } from '../../core/skill-candidates.ts'
import {
  evaluationCallCount, SKILL_EVALUATION_MAX_CASES, SKILL_EVALUATION_MAX_OUTPUT_TOKENS, SKILL_EVALUATION_MAX_REPETITIONS,
  SKILL_EVALUATION_MAX_TEXT, SKILL_EVALUATION_PAGE_SIZE, TASK_SKILL_EVALUATIONS_PATH,
  type SkillEvaluationBudget, type SkillEvaluationInput, type SkillEvaluationPage, type SkillEvaluationReport,
} from '../../core/skill-evaluation.ts'
import css from '../board.module.css'
import { t, type TaskBoardKey } from '../locales.ts'
import { formatTime } from './TaskCard.tsx'

async function readEvaluation<T>(query: Record<string, string>, signal: AbortSignal): Promise<T> {
  const response = await fetch(`${TASK_SKILL_EVALUATIONS_PATH}?${new URLSearchParams(query)}`, { cache: 'no-store', signal })
  if (!response.ok) throw new Error('skill-evaluation-unavailable')
  return response.json() as Promise<T>
}

function EvaluationReceipt({ report }: { report: SkillEvaluationReport }) {
  const { plan, observations } = report
  const pairs = plan.caseDigests.length * plan.repetitions
  const baseline = observations.filter(sample => sample.variant === 'baseline' && sample.matched).length
  const candidate = observations.filter(sample => sample.variant === 'candidate' && sample.matched).length
  const usage = observations.flatMap(sample => sample.usage ? [sample.usage] : [])
  const input = usage.reduce((total, sample) => total + sample.inputTokens + (sample.cacheReadTokens ?? 0) + (sample.cacheWriteTokens ?? 0), 0)
  const output = usage.reduce((total, sample) => total + sample.outputTokens, 0)
  return <li>
    <details>
      <summary>{formatTime(report.createdAt)} · {t(`skillEvaluation.${report.status}`)}</summary>
      <p className={css.detailText}>{plan.provider} / {plan.model} · {t('skillEvaluation.calls', {
        observed: String(observations.length), planned: String(pairs * 2),
      })}</p>
      <p className={css.detailText}>{t('skillEvaluation.matches', {
        baseline: String(baseline), candidate: String(candidate), pairs: String(pairs),
      })}</p>
      <p className={css.fieldHint}>{plan.baselineVersion === 0 ? t('skillEvaluation.noSkill') : t('skillEvaluation.baselineVersion', { version: String(plan.baselineVersion) })}</p>
      {usage.length > 0 && <p className={css.fieldHint}>{t('skillEvaluation.tokens', { input: String(input), output: String(output) })}</p>}
      {report.unsettled && <p className={css.fieldHint}>{t('skillEvaluation.usageMissing')}</p>}
      <ol>
        {observations.map((sample, index) => <li key={index}>
          {t('skillEvaluation.sample', {
            number: String(sample.caseIndex + 1), repeat: String(sample.repetition + 1),
            variant: t(`skillEvaluation.${sample.variant}`), duration: String(sample.durationMs),
            outcome: t(`skillEvaluation.${sample.outcome === 'stop' ? (sample.matched ? 'matched' : 'unmatched') : sample.outcome}`),
          })}
        </li>)}
      </ol>
    </details>
  </li>
}

export function SkillCandidateEvaluation({ candidate, activeVersion, onEvaluated }: {
  candidate: SkillCandidate; activeVersion?: number; onEvaluated: () => void
}) {
  const [providers, setProviders] = useState<string[] | null>()
  const [models, setModels] = useState<string[] | null>()
  const [provider, setProvider] = useState('')
  const [model, setModel] = useState('')
  const comparableActive = activeVersion !== undefined && activeVersion < candidate.version ? activeVersion : 0
  const [baselineVersion, setBaselineVersion] = useState(comparableActive)
  const [repetitions, setRepetitions] = useState(1)
  const [cases, setCases] = useState([{ input: '', expected: '' }])
  const [approved, setApproved] = useState(false)
  const [active, setActive] = useState(false)
  const [error, setError] = useState<{ key: TaskBoardKey; params?: Record<string, string> }>()
  const [offset, setOffset] = useState(0)
  const [reload, setReload] = useState(0)
  const [receipts, setReceipts] = useState<SkillEvaluationPage | null>()
  const pending = useRef<AbortController | undefined>(undefined)
  const retryId = useRef<string | undefined>(undefined)

  useEffect(() => {
    const controller = new AbortController()
    void readEvaluation<{ providers: string[] }>({ catalog: 'providers' }, controller.signal)
      .then(data => { if (!controller.signal.aborted) setProviders(data.providers) })
      .catch(() => { if (!controller.signal.aborted) setProviders(null) })
    return () => {
      controller.abort()
      pending.current?.abort()
      pending.current = undefined
    }
  }, [])

  useEffect(() => {
    if (!provider) return
    const controller = new AbortController()
    void readEvaluation<{ models: string[] }>({ provider }, controller.signal)
      .then(data => { if (!controller.signal.aborted) setModels(data.models) })
      .catch(() => { if (!controller.signal.aborted) setModels(null) })
    return () => { controller.abort() }
  }, [provider])

  useEffect(() => {
    const controller = new AbortController()
    void readEvaluation<SkillEvaluationPage>({ name: candidate.name, version: String(candidate.version), offset: String(offset) }, controller.signal)
      .then(data => { if (!controller.signal.aborted) setReceipts(data) })
      .catch(() => { if (!controller.signal.aborted) setReceipts(null) })
    return () => { controller.abort() }
  }, [candidate.name, candidate.version, offset, reload])

  function reviseForm(): void {
    setApproved(false)
    setError(undefined)
    retryId.current = undefined
  }

  function updateCase(index: number, field: 'input' | 'expected', value: string): void {
    setCases(current => current.map((fixture, item) => index === item ? { ...fixture, [field]: value } : fixture))
    reviseForm()
  }

  function movePage(next: number): void {
    setReceipts(undefined)
    setOffset(next)
  }

  async function evaluate(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault()
    if (!approved || pending.current || !provider || !model || cases.some(fixture => !fixture.input.trim() || !fixture.expected.trim())) return
    const controller = new AbortController()
    pending.current = controller
    retryId.current ??= crypto.randomUUID()
    const input: SkillEvaluationInput = {
      id: retryId.current, provider, model, name: candidate.name, version: candidate.version, digest: candidate.digest,
      baselineVersion, repetitions, cases, approved: true,
    }
    setError(undefined)
    setApproved(false)
    setActive(true)
    try {
      const response = await fetch(TASK_SKILL_EVALUATIONS_PATH, {
        method: 'POST', signal: controller.signal, headers: { 'content-type': 'application/json' }, body: JSON.stringify(input),
      })
      if (!response.ok) {
        const failure = await response.json().catch(() => undefined) as {
          code?: string; budget?: SkillEvaluationBudget & { requested: number }
        } | undefined
        if (controller.signal.aborted) return
        if (failure?.code === 'skill-evaluation-budget-exhausted' && failure.budget) {
          const { remaining, requested } = failure.budget
          setError({ key: 'skillEvaluation.budgetExhausted', params: { remaining: String(remaining), requested: String(requested) } })
        } else {
          setError({ key: failure?.code === 'skill-evaluation-busy' ? 'skillEvaluation.busy' : 'skillEvaluation.failedToStart' })
        }
      } else {
        await response.json()
        retryId.current = undefined
        if (!controller.signal.aborted) onEvaluated()
      }
    } catch {
      if (!controller.signal.aborted) setError({ key: 'skillEvaluation.disconnected' })
    } finally {
      if (pending.current === controller) {
        pending.current = undefined
        setActive(false)
        setOffset(0)
        setReload(value => value + 1)
      }
    }
  }

  const caseReady = cases.every(fixture => fixture.input.trim() && fixture.expected.trim())
  const budget = receipts?.budget
  const earlierVersions = new Set([comparableActive, candidate.version - 1, baselineVersion])
  earlierVersions.delete(0)
  return <section className={css.skillDraftForm} aria-label={t('skillEvaluation.title')}>
    <form onSubmit={event => { void evaluate(event) }}>
      {providers?.length ? <>
        <label className={css.field}>
          <span className={css.fieldLabel}>{t('skillEvaluation.provider')}</span>
          <select className={css.input} value={provider} required disabled={active} onChange={event => {
            setProvider(event.target.value)
            setModels(undefined)
            setModel('')
            reviseForm()
          }}>
            <option value="">{t('skillEvaluation.choose')}</option>
            {providers.map(id => <option value={id} key={id}>{id}</option>)}
          </select>
        </label>
        {provider && <label className={css.field}>
          <span className={css.fieldLabel}>{t('skillEvaluation.model')}</span>
          <select className={css.input} value={model} required disabled={active || !models?.length} onChange={event => {
            setModel(event.target.value)
            reviseForm()
          }}>
            <option value="">{t(models === undefined ? 'taskReview.loading' : models?.length ? 'skillEvaluation.choose' : 'skillEvaluation.noModels')}</option>
            {models?.map(id => <option value={id} key={id}>{id}</option>)}
          </select>
        </label>}
        <label className={css.field}>
          <span className={css.fieldLabel}>{t('skillEvaluation.baseline')}</span>
          <select className={css.input} value={baselineVersion} disabled={active} onChange={event => {
            setBaselineVersion(Number(event.target.value))
            reviseForm()
          }}>
            <option value={0}>{t('skillEvaluation.noSkill')}</option>
            {[...earlierVersions].map(version => <option key={version} value={version}>
              {t(version === comparableActive ? 'skillEvaluation.activeBaseline' : 'skillEvaluation.baselineVersion', { version: String(version) })}
            </option>)}
          </select>
        </label>
        <label className={css.field}>
          <span className={css.fieldLabel}>{t('skillEvaluation.repetitions')}</span>
          <select className={css.input} value={repetitions} disabled={active} onChange={event => {
            setRepetitions(Number(event.target.value))
            reviseForm()
          }}>
            {Array.from({ length: SKILL_EVALUATION_MAX_REPETITIONS }, (_, index) => index + 1).map(count => <option key={count}>{count}</option>)}
          </select>
        </label>
        {cases.map((fixture, index) => <fieldset key={index} className={css.skillEvaluationCase} disabled={active}>
          <legend>{t('skillEvaluation.case', { number: String(index + 1) })}</legend>
          <label className={css.field}>
            <span className={css.fieldLabel}>{t('skillEvaluation.input')}</span>
            <textarea className={css.input} value={fixture.input} required rows={2} maxLength={SKILL_EVALUATION_MAX_TEXT}
              onChange={event => updateCase(index, 'input', event.target.value)} />
          </label>
          <label className={css.field}>
            <span className={css.fieldLabel}>{t('skillEvaluation.expected')}</span>
            <textarea className={css.input} value={fixture.expected} required rows={2} maxLength={SKILL_EVALUATION_MAX_TEXT}
              onChange={event => updateCase(index, 'expected', event.target.value)} />
          </label>
          {cases.length > 1 && <button type="button" className={css.ghostButton} onClick={() => {
            setCases(current => current.filter((_, item) => item !== index))
            reviseForm()
          }}>{t('skillEvaluation.removeCase')}</button>}
        </fieldset>)}
        {cases.length < SKILL_EVALUATION_MAX_CASES && <button type="button" className={css.ghostButton} disabled={active} onClick={() => {
          setCases(current => [...current, { input: '', expected: '' }])
          reviseForm()
        }}>{t('skillEvaluation.addCase')}</button>}
        <p className={css.fieldHint}>{t('skillEvaluation.consent', {
          calls: String(evaluationCallCount(cases.length, repetitions)), tokens: String(SKILL_EVALUATION_MAX_OUTPUT_TOKENS),
        })}</p>
        {budget && <p className={css.fieldHint}>{t('skillEvaluation.budget', {
          limit: String(budget.limit), remaining: String(budget.remaining), hours: String(budget.windowMs / 3_600_000),
        })}</p>}
        <label className={css.fieldHint}>
          <input type="checkbox" checked={approved} disabled={active || !model || !caseReady} onChange={event => setApproved(event.target.checked)} />{' '}
          {t('skillEvaluation.approve')}
        </label>
        <div className={css.modalFooter}>
          <button type="submit" className={css.primaryButton} disabled={active || !approved || !caseReady}>{t('skillEvaluation.start')}</button>
          {active && <button type="button" className={css.ghostButton} onClick={() => pending.current?.abort()}>{t('skillEvaluation.stop')}</button>}
        </div>
      </> : <p role="status" className={css.fieldHint}>{t(providers === undefined ? 'taskReview.loading' : 'skillEvaluation.noProviders')}</p>}
    </form>
    {active && <p role="status">{t('skillEvaluation.running')}</p>}
    {error && <p className={css.executionError} role="alert">{t(error.key, error.params)}</p>}
    <h4 className={css.fieldLabel}>{t('skillEvaluation.history')}</h4>
    {receipts?.reports.length ? <ul className={css.reviewTasks}>{receipts.reports.map(report => <EvaluationReceipt key={report.id} report={report} />)}</ul>
      : <p className={css.fieldHint}>{t(receipts === undefined ? 'taskReview.loading' : receipts === null ? 'skillEvaluation.historyFailed' : 'taskReview.candidatePending')}</p>}
    <div className={css.modalFooter}>
      {offset > 0 && <button type="button" className={css.ghostButton} disabled={active}
        onClick={() => movePage(offset - SKILL_EVALUATION_PAGE_SIZE)}>{t('taskReview.candidatePreviousPage')}</button>}
      {receipts?.hasMore && <button type="button" className={css.ghostButton} disabled={active}
        onClick={() => movePage(offset + SKILL_EVALUATION_PAGE_SIZE)}>{t('taskReview.candidateNextPage')}</button>}
      <button type="button" className={css.ghostButton} onClick={() => setReload(current => current + 1)}>{t('skillEvaluation.refresh')}</button>
    </div>
  </section>
}
