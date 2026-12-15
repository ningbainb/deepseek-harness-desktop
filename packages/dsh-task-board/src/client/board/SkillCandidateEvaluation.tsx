import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import { parseCalendarEvaluationEvents } from '../../core/skill-calendar-evaluation.ts'
import type { SkillCandidate } from '../../core/skill-candidates.ts'
import { parseEpubEvaluationBook } from '../../core/skill-epub-evaluation.ts'
import {
  evaluationCallCount, evaluationText, isSkillEvaluationGrader, SKILL_AUTOMATIC_MIN_CASES, SKILL_AUTOMATIC_MIN_REPETITIONS,
  SKILL_EVALUATION_MAX_CASES, SKILL_EVALUATION_MAX_OUTPUT_TOKENS, SKILL_EVALUATION_MAX_REPETITIONS,
  SKILL_EVALUATION_MAX_TEXT, SKILL_EVALUATION_PAGE_SIZE, TASK_SKILL_EVALUATIONS_PATH,
  type SkillEvaluationAutomaticRelease, type SkillEvaluationBudget, type SkillEvaluationCase, type SkillEvaluationFreezeInput,
  type SkillEvaluationGrader, type SkillEvaluationHoldout, type SkillEvaluationInput,
  type SkillEvaluationPage, type SkillEvaluationReport,
} from '../../core/skill-evaluation.ts'
import type { SkillReflectionSuggestion } from '../../core/skill-reflection.ts'
import type { SkillReleaseState } from '../../core/skill-releases.ts'
import { SKILL_OPTIMIZATION_REPETITIONS } from '../../core/skill-optimization.ts'
import css from '../board.module.css'
import { t, type TaskBoardKey } from '../locales.ts'
import { isPendingOptimization, SkillIdleOptimizationStatus, useSkillIdleOptimization } from './SkillIdleOptimization.tsx'
import { formatTime } from './TaskCard.tsx'

const artifactFormats = {
  'calendar-ics': {
    label: 'skillEvaluation.calendarFormat', explain: 'skillEvaluation.holdoutCalendarExplain',
    expected: 'skillEvaluation.expectedCalendar', help: 'skillEvaluation.calendarHelp', invalid: 'skillEvaluation.calendarInvalid',
    consent: 'skillEvaluation.calendarConsent', parse: parseCalendarEvaluationEvents,
    example: '{"events": [{"summary": "Design review", "start": "2027-01-06T02:00:00Z", "end": "2027-01-06T03:00:00Z"}]}',
  },
  'book-epub': {
    label: 'skillEvaluation.epubFormat', explain: 'skillEvaluation.holdoutEpubExplain',
    expected: 'skillEvaluation.expectedEpub', help: 'skillEvaluation.epubHelp', invalid: 'skillEvaluation.epubInvalid',
    consent: 'skillEvaluation.epubConsent', parse: parseEpubEvaluationBook,
    example: '{"book": {"title": "Field notes", "language": "en", "chapters": [{"title": "Entry", "body": "Record the actual result."}]}}',
  },
} as const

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
      <summary>
        {formatTime(report.createdAt)} · {t(`skillEvaluation.${report.status}`)}
        {plan.grader && ` · ${t(artifactFormats[plan.grader].label)}`}
      </summary>
      <p className={css.detailText}>{plan.provider} / {plan.model} · {t('skillEvaluation.calls', {
        observed: String(observations.length), planned: String(pairs * 2),
      })}</p>
      <p className={css.detailText}>{t('skillEvaluation.matches', {
        baseline: String(baseline), candidate: String(candidate), pairs: String(pairs),
      })}</p>
      <p className={css.fieldHint}>{plan.baselineVersion === 0 ? t('skillEvaluation.noSkill') : t('skillEvaluation.baselineVersion', { version: String(plan.baselineVersion) })}</p>
      {plan.holdout && <p className={css.fieldHint}>{t('skillEvaluation.holdoutReceipt', {
        version: String(plan.holdout.baselineVersion), watermark: String(plan.holdout.frozenAfterVersion),
      })}</p>}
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

export function SkillCandidateEvaluation({ candidate, release, onEvaluated, onReflect, onOptimized }: {
  candidate: SkillCandidate; release?: SkillReleaseState; onEvaluated: () => void
  onReflect?: (reflection: SkillReflectionSuggestion) => void
  onOptimized?: () => void
}) {
  const automaticHelpId = useId()
  const artifactHelpId = useId()
  const reflectionHelpId = useId()
  const [providers, setProviders] = useState<string[] | null>()
  const [models, setModels] = useState<string[] | null>()
  const [provider, setProvider] = useState('')
  const [model, setModel] = useState('')
  const activeVersion = release?.current?.version
  const comparableActive = activeVersion !== undefined && activeVersion < candidate.version ? activeVersion : 0
  const [baselineVersion, setBaselineVersion] = useState(comparableActive)
  const [repetitions, setRepetitions] = useState(1)
  const [evaluationCases, setEvaluationCases] = useState<SkillEvaluationCase[]>([{ input: '', expected: '' }])
  const [optimizationCases, setOptimizationCases] = useState<SkillEvaluationCase[]>([])
  const [chosenGrader, setChosenGrader] = useState<SkillEvaluationGrader>()
  const [formMode, setFormMode] = useState<'evaluation' | 'freeze' | 'optimization'>('evaluation')
  const [useHoldout, setUseHoldout] = useState(false)
  const [approval, setApproval] = useState<string>()
  const [automaticConsent, setAutomaticConsent] = useState<string>()
  const [active, setActive] = useState(false)
  const [error, setError] = useState<{ key: TaskBoardKey; params?: Record<string, string> }>()
  const [result, setResult] = useState<{ status: SkillEvaluationReport['status']; automaticRelease?: SkillEvaluationAutomaticRelease['kind'] }>()
  const [offset, setOffset] = useState(0)
  const [reload, setReload] = useState(0)
  const [receipts, setReceipts] = useState<SkillEvaluationPage | null>()
  const pending = useRef<AbortController | undefined>(undefined)
  const retryRequest = useRef<{ id: string; approvalScope: string; automaticRevision?: number } | undefined>(undefined)
  const optimizationRequest = useRef<string>(undefined)
  const seenOptimization = useRef<string>(undefined)
  const frozen = receipts?.holdout
  const reflection = receipts?.reflection
  const optimization = useSkillIdleOptimization(candidate.name, candidate.version, frozen?.grader === 'calendar-ics', reload)
  const optimizationStatus = optimization.status
  const busy = active || optimization.submitting
  const freezeMode = formMode === 'freeze'
  const idleMode = formMode === 'optimization'
  const cases = idleMode ? optimizationCases : evaluationCases
  const setCases = idleMode ? setOptimizationCases : setEvaluationCases
  const canOptimize = optimization.available && !isPendingOptimization(optimizationStatus) && reflection !== undefined
    && frozen?.grader === 'calendar-ics' && frozen.caseCount >= SKILL_AUTOMATIC_MIN_CASES
    && frozen.baselineVersion === candidate.version && frozen.baselineDigest === candidate.digest
    && frozen.frozenAfterVersion === candidate.version && candidate.latestVersion === candidate.version
    && release?.automaticTrialSupported === true && release.current?.name === candidate.name
    && release.current.version === candidate.version && release.current.digest === candidate.digest
    && release.current.revision === release.revision
  const eligibleHoldouts = receipts?.eligibleHoldouts ?? []
  const selectedHoldout = eligibleHoldouts.find(suite => suite.baselineVersion === baselineVersion)
  const lockedToHoldout = formMode === 'evaluation' && useHoldout
  const grader = idleMode ? 'calendar-ics' : lockedToHoldout ? selectedHoldout?.grader : chosenGrader
  const artifact = grader ? artifactFormats[grader] : undefined
  const approvalScope = JSON.stringify([candidate.name, candidate.version, candidate.digest, formMode, grader, lockedToHoldout && selectedHoldout,
    idleMode && [provider, model, release?.revision, frozen, reflection?.evaluationId]])
  const approved = approval === approvalScope && (!idleMode || canOptimize)
  const expectedReady = cases.map(fixture => artifact ? Boolean(artifact.parse(fixture.expected)) : Boolean(fixture.expected.trim()))
  const distinctCases = new Set(cases.map(fixture => evaluationText(fixture.input))).size === cases.length
  const caseReady = cases.every((fixture, index) => fixture.input.trim() && expectedReady[index])
    && (!lockedToHoldout || selectedHoldout?.caseCount === cases.length)
    && (!idleMode || (canOptimize && cases.length === frozen?.caseCount && distinctCases))
  const trialRelease = lockedToHoldout && selectedHoldout && release?.automaticTrialSupported === true
    && candidate.version === candidate.latestVersion && candidate.version > selectedHoldout.frozenAfterVersion
    && release.current?.name === candidate.name && release.current.version === baselineVersion
    && release.current.revision === release.revision && release.current.digest === selectedHoldout.baselineDigest
    && release.current.digest !== candidate.digest ? release : undefined
  const automaticMinimumMet = selectedHoldout !== undefined && selectedHoldout.caseCount >= SKILL_AUTOMATIC_MIN_CASES
    && repetitions >= SKILL_AUTOMATIC_MIN_REPETITIONS
    && distinctCases
  const automaticScope = trialRelease && provider && model && caseReady && automaticMinimumMet
    ? JSON.stringify([candidate.name, candidate.version, candidate.digest, trialRelease.revision, selectedHoldout]) : undefined
  const automaticChecked = automaticScope !== undefined && automaticConsent === automaticScope

  useEffect(() => { setAutomaticConsent(undefined) }, [automaticScope])

  useEffect(() => {
    if (!optimizationStatus?.candidateVersion || isPendingOptimization(optimizationStatus)
      || seenOptimization.current === optimizationStatus.id) return
    seenOptimization.current = optimizationStatus.id
    onOptimized?.()
  }, [optimizationStatus, onOptimized])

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
    setApproval(undefined)
    setAutomaticConsent(undefined)
    setError(undefined)
    setResult(undefined)
    retryRequest.current = undefined
    optimizationRequest.current = undefined
  }

  function updateCase(index: number, field: 'input' | 'expected', value: string): void {
    setCases(current => current.map((fixture, item) => index === item ? { ...fixture, [field]: value } : fixture))
    reviseForm()
  }

  function movePage(next: number): void {
    setReceipts(undefined)
    setOffset(next)
  }

  async function submit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault()
    if (busy || !approved || pending.current || !caseReady || (freezeMode ? !receipts || frozen : !provider || !model)) return
    if (idleMode) {
      optimizationRequest.current ??= crypto.randomUUID()
      setApproval(undefined)
      const saved = await optimization.submit({ kind: 'arm', id: optimizationRequest.current, name: candidate.name,
        version: candidate.version, digest: candidate.digest, provider, model, cases, approved: true })
      if (saved) {
        reviseForm()
        setFormMode('evaluation')
      }
      return
    }
    const automaticTrial = automaticChecked && trialRelease ? { expectedRevision: trialRelease.revision } : undefined
    let input: SkillEvaluationFreezeInput | SkillEvaluationInput
    if (freezeMode) {
      input = { kind: 'freeze-holdout', name: candidate.name, baselineVersion: candidate.version, baselineDigest: candidate.digest,
        cases, approved: true, ...(grader ? { grader } : {}) }
    } else {
      const automaticRevision = automaticTrial?.expectedRevision
      let request = retryRequest.current
      if (!request || request.approvalScope !== approvalScope || request.automaticRevision !== automaticRevision) {
        request = { id: crypto.randomUUID(), approvalScope, automaticRevision }
        retryRequest.current = request
      }
      input = { id: request.id, provider, model, name: candidate.name, version: candidate.version, digest: candidate.digest,
        baselineVersion, repetitions, cases, approved: true, ...(grader ? { grader } : {}),
        ...(useHoldout ? { holdout: true } : {}), ...(automaticTrial ? { automaticTrial } : {}) }
    }
    const controller = new AbortController()
    pending.current = controller
    setError(undefined)
    setResult(undefined)
    setApproval(undefined)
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
        if (freezeMode) {
          setError({ key: 'skillEvaluation.holdoutFreezeFailed' })
        } else if (failure?.code === 'skill-evaluation-holdout-conflict') {
          setError({ key: 'skillEvaluation.holdoutMismatch' })
        } else if (failure?.code === 'skill-reflection-holdout-unverified') {
          setError({ key: 'skillEvaluation.reflectionHoldoutUnverified' })
        } else if (failure?.code === 'skill-evaluation-budget-exhausted' && failure.budget) {
          const { remaining, requested } = failure.budget
          setError({ key: 'skillEvaluation.budgetExhausted', params: { remaining: String(remaining), requested: String(requested) } })
        } else {
          setError({ key: failure?.code === 'skill-evaluation-busy' ? 'skillEvaluation.busy' : 'skillEvaluation.failedToStart' })
        }
      } else {
        const data = await response.json() as {
          holdout?: SkillEvaluationHoldout; report?: SkillEvaluationReport; automaticRelease?: SkillEvaluationAutomaticRelease
        }
        if (controller.signal.aborted) return
        if (freezeMode) {
          if (!data.holdout) throw new Error('Missing frozen skill evaluation suite')
          setReceipts(current => current && { ...current, holdout: data.holdout })
          setCases([{ input: '', expected: '' }])
        } else {
          retryRequest.current = undefined
          setAutomaticConsent(undefined)
          if (data.report) setResult({ status: data.report.status, automaticRelease: data.automaticRelease?.kind
            ?? (automaticTrial && data.report.status === 'completed' ? 'unavailable' : undefined) })
          onEvaluated()
        }
      }
    } catch {
      if (!controller.signal.aborted) setError({ key: freezeMode ? 'skillEvaluation.holdoutFreezeFailed' : 'skillEvaluation.disconnected' })
    } finally {
      if (pending.current === controller) {
        pending.current = undefined
        setActive(false)
        setOffset(0)
        setReload(value => value + 1)
      }
    }
  }

  const budget = receipts?.budget
  const caseLimit = lockedToHoldout && selectedHoldout ? selectedHoldout.caseCount : SKILL_EVALUATION_MAX_CASES
  const earlierVersions = new Set([comparableActive, candidate.version - 1, baselineVersion, ...eligibleHoldouts.map(suite => suite.baselineVersion)])
  earlierVersions.delete(0)
  return <section className={css.skillDraftForm} aria-label={t('skillEvaluation.title')}>
    <button type="button" className={css.ghostButton} disabled={busy} onClick={() => {
      setFormMode(freezeMode ? 'evaluation' : 'freeze')
      reviseForm()
    }}>{t(freezeMode ? 'skillEvaluation.holdoutBack' : 'skillEvaluation.holdoutOpen')}</button>
    {!freezeMode && (canOptimize || idleMode) && <button type="button" className={css.ghostButton} disabled={busy}
      data-testid="skill-idle-optimization" onClick={() => {
        if (!idleMode && frozen && optimizationCases.length !== frozen.caseCount) {
          setOptimizationCases(Array.from({ length: frozen.caseCount }, () => ({ input: '', expected: '' })))
        }
        setFormMode(idleMode ? 'evaluation' : 'optimization')
        reviseForm()
      }}>{t(idleMode ? 'skillEvaluation.holdoutBack' : 'skillOptimization.open')}</button>}
    <form onSubmit={event => { void submit(event) }}>
      {freezeMode ? frozen
        ? <p role="status" className={css.detailText}>
          {t('skillEvaluation.holdoutSaved', {
            version: String(frozen.baselineVersion), watermark: String(frozen.frozenAfterVersion), cases: String(frozen.caseCount),
          })}
          {frozen.grader && ` · ${t(artifactFormats[frozen.grader].label)}`}
        </p>
        : <p className={css.fieldHint}>{t(artifact?.explain ?? 'skillEvaluation.holdoutExplain', {
          version: String(candidate.version),
        })}</p>
      : providers?.length ? <>
        <label className={css.field}>
          <span className={css.fieldLabel}>{t('skillEvaluation.provider')}</span>
          <select className={css.input} value={provider} required disabled={busy} onChange={event => {
            const selectedProvider = event.target.value
            if (selectedProvider === provider) return
            setProvider(selectedProvider)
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
          <select className={css.input} value={model} required disabled={busy || !models?.length} onChange={event => {
            setModel(event.target.value)
            reviseForm()
          }}>
            <option value="">{t(models === undefined ? 'taskReview.loading' : models?.length ? 'skillEvaluation.choose' : 'skillEvaluation.noModels')}</option>
            {models?.map(id => <option value={id} key={id}>{id}</option>)}
          </select>
        </label>}
        {idleMode ? <p className={css.fieldHint}>{t('skillEvaluation.holdoutReenter', {
          cases: String(frozen?.caseCount ?? optimizationCases.length),
        })}</p> : <>
          <label className={css.field}>
            <span className={css.fieldLabel}>{t('skillEvaluation.baseline')}</span>
            <select className={css.input} value={baselineVersion} disabled={busy} onChange={event => {
              setBaselineVersion(Number(event.target.value))
              setUseHoldout(false)
              reviseForm()
            }}>
              <option value={0}>{t('skillEvaluation.noSkill')}</option>
              {[...earlierVersions].map(version => <option key={version} value={version}>
                {t(version === comparableActive ? 'skillEvaluation.activeBaseline' : 'skillEvaluation.baselineVersion', { version: String(version) })}
              </option>)}
            </select>
          </label>
          {(selectedHoldout || useHoldout) && <label className={css.fieldHint}>
            <input type="checkbox" checked={useHoldout} disabled={busy} onChange={event => {
              setUseHoldout(event.target.checked)
              reviseForm()
            }} />{' '}{t('skillEvaluation.holdoutUse')}
          </label>}
          {useHoldout && selectedHoldout && <p className={css.fieldHint}>{t('skillEvaluation.holdoutReenter', {
            cases: String(selectedHoldout.caseCount),
          })}</p>}
          <label className={css.field}>
            <span className={css.fieldLabel}>{t('skillEvaluation.repetitions')}</span>
            <select className={css.input} value={repetitions} disabled={busy} onChange={event => {
              setRepetitions(Number(event.target.value))
              reviseForm()
            }}>
              {Array.from({ length: SKILL_EVALUATION_MAX_REPETITIONS }, (_, index) => index + 1).map(count => <option key={count}>{count}</option>)}
            </select>
          </label>
        </>}
      </> : <p role="status" className={css.fieldHint}>{t(providers === undefined ? 'taskReview.loading' : 'skillEvaluation.noProviders')}</p>}
      {(freezeMode ? receipts && !frozen : Boolean(providers?.length)) && <>
        <label className={css.field}>
          <span className={css.fieldLabel}>{t('skillEvaluation.format')}</span>
          <select className={css.input} value={grader ?? ''} disabled={busy || lockedToHoldout || idleMode} onChange={event => {
            setChosenGrader(isSkillEvaluationGrader(event.target.value) ? event.target.value : undefined)
            reviseForm()
          }}>
            <option value="">{t('skillEvaluation.exactFormat')}</option>
            {Object.entries(artifactFormats).map(([value, format]) => <option key={value} value={value}>{t(format.label)}</option>)}
          </select>
        </label>
        {artifact && <div id={artifactHelpId}>
          <p className={css.fieldHint}>{t(artifact.help)}</p>
          <p className={css.fieldHint}><code>{artifact.example}</code></p>
        </div>}
        {cases.map((fixture, index) => {
          const invalidArtifact = artifact !== undefined && Boolean(fixture.expected.trim()) && !expectedReady[index]
          const errorId = `${artifactHelpId}-${index}`
          const expectedHelp = invalidArtifact ? `${artifactHelpId} ${errorId}` : artifact ? artifactHelpId : undefined
          return <fieldset key={index} className={css.skillEvaluationCase} disabled={busy}>
            <legend>{t('skillEvaluation.case', { number: String(index + 1) })}</legend>
            <label className={css.field}>
              <span className={css.fieldLabel}>{t('skillEvaluation.input')}</span>
              <textarea className={css.input} value={fixture.input} required rows={2} maxLength={SKILL_EVALUATION_MAX_TEXT}
                onChange={event => updateCase(index, 'input', event.target.value)} />
            </label>
            <label className={css.field}>
              <span className={css.fieldLabel}>{t(artifact?.expected ?? 'skillEvaluation.expected')}</span>
              <textarea className={css.input} value={fixture.expected} required rows={2} maxLength={SKILL_EVALUATION_MAX_TEXT}
                aria-describedby={expectedHelp} aria-invalid={invalidArtifact || undefined}
                onChange={event => updateCase(index, 'expected', event.target.value)} />
            </label>
            {artifact && invalidArtifact && <p id={errorId} className={css.formError}>{t(artifact.invalid)}</p>}
            {!idleMode && cases.length > 1 && <button type="button" className={css.ghostButton} onClick={() => {
              setCases(current => current.filter((_, item) => item !== index))
              reviseForm()
            }}>{t('skillEvaluation.removeCase')}</button>}
          </fieldset>
        })}
        {!idleMode && cases.length < caseLimit && <button type="button" className={css.ghostButton} disabled={busy} onClick={() => {
          setCases(current => [...current, { input: '', expected: '' }])
          reviseForm()
        }}>{t('skillEvaluation.addCase')}</button>}
        {idleMode && provider && model && <>
          <p className={css.fieldHint}>{t('skillOptimization.consent', {
            version: String(candidate.version), provider, model, repeats: String(SKILL_OPTIMIZATION_REPETITIONS),
            calls: String(evaluationCallCount(cases.length, SKILL_OPTIMIZATION_REPETITIONS)),
            tokens: String(SKILL_EVALUATION_MAX_OUTPUT_TOKENS),
          })}</p>
          <p className={css.fieldHint}>{t('skillOptimization.scope')}</p>
          <p className={css.fieldHint}>{t('skillEvaluation.automaticPolicy')}</p>
        </>}
        {!idleMode && !freezeMode && <p className={css.fieldHint}>{t(artifact?.consent ?? 'skillEvaluation.consent', {
          calls: String(evaluationCallCount(cases.length, repetitions)), tokens: String(SKILL_EVALUATION_MAX_OUTPUT_TOKENS),
        })}</p>}
        {!freezeMode && budget && <>
          <p className={css.fieldHint}>{t('skillEvaluation.budget', {
            limit: String(budget.limit), remaining: String(budget.remaining), hours: String(budget.windowMs / 3_600_000),
          })}</p>
          <p className={css.fieldHint}>{t('skillEvaluation.budgetScope')}</p>
        </>}
        <label className={css.fieldHint}>
          <input type="checkbox" checked={approved} disabled={busy || (!freezeMode && !model) || !caseReady}
            onChange={event => setApproval(event.target.checked ? approvalScope : undefined)} />{' '}
          {t(idleMode ? 'skillOptimization.approve' : freezeMode ? 'skillEvaluation.holdoutApprove' : 'skillEvaluation.approve')}
        </label>
        {trialRelease && <div>
          <label className={css.fieldHint}>
            <input type="checkbox" aria-describedby={automaticHelpId} checked={automaticChecked} disabled={busy || !automaticScope}
              onChange={event => setAutomaticConsent(event.target.checked ? automaticScope : undefined)} />{' '}
            {t('skillEvaluation.automaticApprove', { version: String(candidate.version) })}
          </label>
          <p id={automaticHelpId} className={css.fieldHint}>
            {t('skillEvaluation.automaticExplain', { version: String(candidate.version) })}{' '}{t('skillEvaluation.automaticPolicy')}
          </p>
          {!automaticMinimumMet && <p className={css.fieldHint}>{t('skillEvaluation.automaticMinimum', {
            cases: String(SKILL_AUTOMATIC_MIN_CASES), repetitions: String(SKILL_AUTOMATIC_MIN_REPETITIONS),
          })}</p>}
        </div>}
        <div className={css.modalFooter}>
          <button type="submit" className={css.primaryButton} disabled={busy || !approved || !caseReady}>
            {t(idleMode ? 'skillOptimization.authorize' : freezeMode ? 'skillEvaluation.holdoutSave' : 'skillEvaluation.start')}
          </button>
          {!freezeMode && active && <button type="button" className={css.ghostButton} onClick={() => pending.current?.abort()}>{t('skillEvaluation.stop')}</button>}
        </div>
      </>}
    </form>
    {active && <p role="status">{t(freezeMode ? 'skillEvaluation.holdoutFreezing' : 'skillEvaluation.running')}</p>}
    {optimizationStatus && <SkillIdleOptimizationStatus status={optimizationStatus} busy={busy} onCancel={() => {
      if (!busy) void optimization.submit({ kind: 'cancel', id: optimizationStatus.id })
    }} />}
    {optimization.error && <p className={css.executionError} role="alert">{t(optimization.error)}</p>}
    {error && <p className={css.executionError} role="alert">{t(error.key, error.params)}</p>}
    {result && <div role="status">
      <p className={css.detailText}>{t(`skillEvaluation.${result.status}`)}</p>
      {result.automaticRelease && <p className={css.detailText}>{t(`skillEvaluation.automatic.${result.automaticRelease}`, {
        version: String(candidate.version),
      })}</p>}
    </div>}
    {reflection && onReflect && <div className={css.reviewOpportunity}>
      <p id={reflectionHelpId} className={css.fieldHint}>{t(`skillEvaluation.reflection.${reflection.kind}`, {
        count: String(reflection.supportingCases),
      })}</p>
      <button type="button" className={css.ghostButton} aria-describedby={reflectionHelpId} disabled={busy}
        onClick={() => onReflect(reflection)}>{t('skillEvaluation.reviseWithReflection')}</button>
    </div>}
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
