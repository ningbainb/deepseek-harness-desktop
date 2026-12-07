import { useEffect, useRef, useState } from 'react'
import type { LocalGrowthLocaleKey } from './locales.ts'
import {
  GROWTH_REPORT_PATH, isGrowthReportPeriod, isGrowthReportWindow,
  type GrowthReport, type GrowthReportPeriod, type GrowthReportSkillChange,
} from './growth-report.ts'
import css from './dock-settings.module.css'

type GrowthCopy = { t: (key: LocalGrowthLocaleKey) => string }

type ReviewMode = 'off' | 'active' | 'paused'
interface MemoryReview {
  mode: ReviewMode
  confirmed: number
  dismissed: number
}
interface ConversationGrowth {
  mode: ReviewMode
  revision: number
  corrections: number
  memoryRequests: number
  lastObservedAt?: number
}
interface ConversationMemoryReview {
  enabled: boolean
  revision: number
}
interface TaskCounts {
  accepted: number
  needsWork: number
}
interface TaskReview extends TaskCounts {
  mode: ReviewMode
  firstPass?: string
  acceptedMedianMs?: number
  lastRecap?: TaskCounts & { completedAt: number }
}
interface CurrentSkill extends Partial<TaskCounts> {
  name: string
  version: number
  status: 'trial' | 'stable'
}
interface SkillRecovery {
  name: string
  fromVersion: number
  toVersion: number | null
  occurredAt: number
}
interface SkillGrowth {
  current: CurrentSkill[]
  recovery: SkillRecovery[]
}

const modeLabels = {
  off: 'dockGrowthOff',
  active: 'dockGrowthActive',
  paused: 'dockGrowthPaused',
} as const
const conversationGrowthPath = '/api/dsh-memory/growth-observations'
const conversationMemoryReviewPath = '/api/dsh-memory/growth-memory-review'

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}

function isReviewMode(value: unknown): value is ReviewMode {
  return value === 'off' || value === 'active' || value === 'paused'
}

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function isTimestamp(value: unknown): value is number {
  return isCount(value) && Number.isFinite(new Date(value).getTime())
}

function parseMemory(payload: unknown): MemoryReview | null {
  const response = record(payload)
  const review = record(response?.review)
  if (response?.ok !== true || review === undefined) return null
  const { mode, confirmed, dismissed } = review
  return isReviewMode(mode) && isCount(confirmed) && isCount(dismissed) ? { mode, confirmed, dismissed } : null
}

function parseConversationGrowth(value: unknown): ConversationGrowth | null {
  const state = record(value)
  if (state === undefined) return null
  const { mode, revision, corrections, memoryRequests, lastObservedAt } = state
  if (!isReviewMode(mode) || !isCount(revision) || !isCount(corrections) || !isCount(memoryRequests)
    || (lastObservedAt !== undefined && !isTimestamp(lastObservedAt))) return null
  return { mode, revision, corrections, memoryRequests, lastObservedAt }
}

function parseConversationMemoryReview(value: unknown): ConversationMemoryReview | null {
  const state = record(value)
  return typeof state?.enabled === 'boolean' && isCount(state.revision) ? { enabled: state.enabled, revision: state.revision } : null
}

function taskCounts(review: Record<string, unknown> | undefined): TaskCounts | undefined {
  const accepted = review?.accepted
  const needsWork = review?.needsWork
  return isCount(accepted) && isCount(needsWork) ? { accepted, needsWork } : undefined
}

function parseTasks(payload: unknown): TaskReview | null {
  const review = record(payload)
  const counts = taskCounts(review)
  const mode = review?.mode
  if (!isReviewMode(mode) || counts === undefined) return null
  const firstReviews = taskCounts(record(review?.firstReviews))
  const firstTotal = firstReviews ? firstReviews.accepted + firstReviews.needsWork : 0
  const firstPass = mode !== 'off' && firstReviews && isCount(firstTotal) && firstTotal > 0
    ? `${firstReviews.accepted}/${firstTotal}`
    : undefined
  const duration = record(review?.acceptedDuration)
  const acceptedMedianMs = mode !== 'off' && isCount(duration?.medianMs) && isCount(duration.samples)
    && duration.samples > 0 && duration.samples <= counts.accepted ? duration.medianMs : undefined
  const recap = record(review?.lastRecap)
  const completedAt = recap?.completedAt
  const recapCounts = taskCounts(recap)
  const lastRecap = isTimestamp(completedAt) && recapCounts
    ? { ...recapCounts, completedAt }
    : undefined
  return { mode, ...counts, firstPass, acceptedMedianMs, lastRecap }
}

function isSkillName(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 64 && /^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(value)
}

function isVersion(value: unknown): value is number {
  return isCount(value) && value > 0
}

function parseCurrentSkill(value: unknown): CurrentSkill | null {
  const skill = record(value)
  if (!skill) return null
  const { name, version, status, accepted, needsWork } = skill
  if (!isSkillName(name) || !isVersion(version) || (status !== 'trial' && status !== 'stable')) return null
  if ((accepted !== undefined && !isCount(accepted)) || (needsWork !== undefined && !isCount(needsWork))) return null
  return { name, version, status, accepted, needsWork }
}

function parseSkillRecovery(value: unknown): SkillRecovery | null {
  const recovery = record(value)
  if (!recovery) return null
  const { name, fromVersion, toVersion, occurredAt } = recovery
  if (!isSkillName(name) || !isVersion(fromVersion) || (toVersion !== null && !isVersion(toVersion))
    || !isTimestamp(occurredAt)) return null
  return { name, fromVersion, toVersion, occurredAt }
}

function parseSkills(payload: unknown): SkillGrowth | null {
  const projection = record(payload)
  if (!Array.isArray(projection?.current) || !Array.isArray(projection.recovery)) return null
  const current = projection.current.slice(0, 4).map(parseCurrentSkill).filter(skill => skill !== null)
  const recovery = projection.recovery.slice(0, 3).map(parseSkillRecovery).filter(event => event !== null)
  return current.length > 0 || recovery.length > 0 ? { current, recovery } : null
}

async function readGrowthSource<T>(
  path: string,
  signal: AbortSignal,
  parse: (payload: unknown) => T | null,
  update: (value: T | null) => void,
): Promise<void> {
  let review: T | null = null
  try {
    const response = await fetch(path, { signal, cache: 'no-store' })
    if (response.ok) review = parse(await response.json())
  } catch {
    // A missing plugin or interrupted carrier is local to this source.
  }
  if (!signal.aborted) update(review)
}

function ReviewCounts({ counts }: { counts: ReadonlyArray<{ label: string; value: number | string }> }) {
  return <dl className={css.growthCounts}>
    {counts.map(({ label, value }) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
  </dl>
}

function GrowthTime({ timestamp, utc = false }: { timestamp: number; utc?: boolean }) {
  const time = new Date(timestamp)
  const iso = time.toISOString()
  return <time dateTime={iso}>{utc ? `${iso.slice(0, 10)} ${iso.slice(11, 19)} UTC` : time.toLocaleString(document.documentElement.lang || undefined)}</time>
}

function SkillActivity({ skills, t }: GrowthCopy & { skills: SkillGrowth }) {
  return <section className={css.growthSkills} aria-label={t('dockGrowthSkills')} data-local-growth-source="skills">
    <h2>{t('dockGrowthSkills')}</h2>
    {skills.current.length > 0 && <ul className={css.growthSkillList} role="list">
      {skills.current.map(({ name, version, status, accepted, needsWork }) => {
        const label = t(status === 'stable' ? 'dockGrowthSkillStable' : 'dockGrowthSkillTrial')
        const counts = [
          ...(accepted === undefined ? [] : [{ label: t('dockGrowthSkillAccepted'), value: accepted }]),
          ...(needsWork === undefined ? [] : [{ label: t('dockGrowthSkillNeedsWork'), value: needsWork }]),
        ]
        return <li key={name}>
          <div className={css.growthSkillMeta}>
            <strong>{name}</strong>
            <span>{label.replace('{version}', String(version))}</span>
          </div>
          {counts.length > 0 && <ReviewCounts counts={counts} />}
        </li>
      })}
    </ul>}
    {skills.recovery.length > 0 && <section className={css.growthRecap} aria-label={t('dockGrowthSkillRecovery')}>
      <h3>{t('dockGrowthSkillRecovery')}</h3>
      <ul className={css.growthSkillList} role="list">
        {skills.recovery.map(({ name, fromVersion, toVersion, occurredAt }, index) => {
          const label = toVersion === null ? t('dockGrowthSkillPaused')
            : t('dockGrowthSkillRestored').replace('{toVersion}', String(toVersion))
          return <li className={css.growthSkillMeta} key={`${name}:${occurredAt}:${index}`}>
            <strong>{name}</strong>
            <span>{label.replace('{fromVersion}', String(fromVersion))}</span>
            <GrowthTime timestamp={occurredAt} />
          </li>
        })}
      </ul>
    </section>}
  </section>
}

function parseReport(value: unknown, period: GrowthReportPeriod): GrowthReport | null {
  const payload = record(value)
  const window = payload?.window
  if (!isGrowthReportWindow(window) || window.period !== period) return null
  const report: GrowthReport = { window }
  const decisions = record(record(payload?.memory)?.decisions)
  const confirmed = decisions?.confirmed
  const dismissed = decisions?.dismissed
  const conversation = record(record(payload?.memory)?.conversation)
  const corrections = conversation?.corrections
  const memoryRequests = conversation?.memoryRequests
  if (isCount(confirmed) && isCount(dismissed)) report.memory = { decisions: { confirmed, dismissed } }
  if (isCount(corrections) && isCount(memoryRequests)) report.memory = { ...report.memory, conversation: { corrections, memoryRequests } }

  const task = record(payload?.tasks)
  const counts = taskCounts(task)
  const firstAccepted = task?.firstAccepted
  const firstReviewed = task?.firstReviewed
  if (counts && isCount(firstAccepted) && isCount(firstReviewed) && firstAccepted <= firstReviewed) {
    report.tasks = { ...counts, firstAccepted, firstReviewed }
    const duration = record(task?.acceptedDuration)
    const medianMs = duration?.medianMs
    const samples = duration?.samples
    if (typeof medianMs === 'number' && Number.isFinite(medianMs) && medianMs >= 0
      && isCount(samples) && samples > 0 && samples <= counts.accepted) report.tasks.acceptedDuration = { medianMs, samples }
  }

  const skills = record(payload?.skills)
  if (skills && isCount(skills.reused) && isCount(skills.verified) && isCount(skills.failed) && isCount(skills.rolledBack)) {
    const changes: GrowthReportSkillChange[] = []
    if (Array.isArray(skills.changes)) for (const change of skills.changes.slice(0, 6)) {
      const event = record(change)
      if (!event) continue
      const { name, kind, version, restoredVersion, occurredAt } = event
      if (!isSkillName(name) || !isVersion(version) || !isTimestamp(occurredAt)
        || occurredAt < window.startAt || occurredAt > window.asOf) continue
      if (kind === 'stable' || kind === 'paused') changes.push({ name, kind, version, occurredAt })
      else if (kind === 'rollback' && isVersion(restoredVersion)) changes.push({ name, kind, version, restoredVersion, occurredAt })
    }
    report.skills = { reused: skills.reused, verified: skills.verified, failed: skills.failed, rolledBack: skills.rolledBack, changes }
  }

  const evaluation = record(payload?.evaluation)
  if (evaluation && isCount(evaluation.requests) && isCount(evaluation.meteredRequests) && evaluation.meteredRequests <= evaluation.requests) {
    const { requests, meteredRequests, inputTokens, outputTokens, totalTokens } = evaluation
    report.evaluation = { requests, meteredRequests,
      inputTokens: meteredRequests > 0 && isCount(inputTokens) ? inputTokens : undefined,
      outputTokens: meteredRequests > 0 && isCount(outputTokens) ? outputTokens : undefined,
      totalTokens: meteredRequests > 0 && isCount(totalTokens) ? totalTokens : undefined,
    }
  }
  const automation = record(payload?.automation)
  const succeeded = automation?.succeeded
  const failed = automation?.failed
  if (isCount(succeeded) && isCount(failed) && isCount(succeeded + failed) && succeeded + failed > 0) {
    report.automation = { succeeded, failed }
  }
  const unavailable = payload?.unavailable
  if (Array.isArray(unavailable)) {
    report.unavailable = (['memory', 'taskBoard'] as const).filter(source => unavailable.includes(source))
  }
  return report
}

function GrowthPeriodReport({ period, t }: GrowthCopy & { period: GrowthReportPeriod }) {
  const [report, setReport] = useState<GrowthReport | null>()
  useEffect(() => {
    const controller = new AbortController()
    void readGrowthSource(`${GROWTH_REPORT_PATH}?period=${period}`, controller.signal, value => parseReport(value, period), setReport)
    return () => controller.abort()
  }, [period])
  if (report === undefined) return <p role="status">{t('dockGrowthLoading')}</p>
  if (report === null) return <p role="status">{t('dockGrowthUnavailable')}</p>
  const { window, memory, tasks, skills, evaluation, automation } = report
  const partial = (report.unavailable?.length ?? 0) > 0
  const hasProgress = (memory?.decisions?.confirmed ?? 0) > 0 || (tasks?.accepted ?? 0) > 0
    || (skills?.reused ?? 0) > 0 || (skills?.verified ?? 0) > 0 || (skills?.rolledBack ?? 0) > 0 || automation !== undefined
  if (!hasProgress) return <p role="status">{t(partial ? 'dockGrowthReportPartial' : 'dockGrowthReportEmpty')}</p>

  return <div data-dsh-growth-report-content>
    <p><GrowthTime timestamp={window.startAt} utc /> – <GrowthTime timestamp={window.asOf} utc /></p>
    {partial && <p role="status">{t('dockGrowthReportPartial')}</p>}
    <div className={css.growthSources}>
      {memory?.decisions && <section aria-label={t('dockGrowthMemory')}>
        <h3>{t('dockGrowthMemory')}</h3>
        <ReviewCounts counts={[
          { label: t('dockGrowthConfirmed'), value: memory.decisions.confirmed },
          { label: t('dockGrowthDismissed'), value: memory.decisions.dismissed },
        ]} />
        <p>{t('dockGrowthReportMemoryDays')}</p>
      </section>}
      {memory?.conversation && <section aria-label={t('dockGrowthConversation')}>
        <h3>{t('dockGrowthConversation')}</h3>
        <ReviewCounts counts={[
          { label: t('dockGrowthConversationCorrection'), value: memory.conversation.corrections },
          { label: t('dockGrowthConversationMemoryRequest'), value: memory.conversation.memoryRequests },
        ]} />
      </section>}
      {tasks && <section aria-label={t('dockGrowthTasks')}>
        <h3>{t('dockGrowthTasks')}</h3>
        <ReviewCounts counts={[
          { label: t('dockGrowthAccepted'), value: tasks.accepted },
          { label: t('dockGrowthNeedsWork'), value: tasks.needsWork },
          ...(tasks.firstReviewed > 0 ? [{ label: t('dockGrowthFirstPass'), value: `${tasks.firstAccepted} / ${tasks.firstReviewed}` }] : []),
          ...(tasks.acceptedDuration ? [{ label: t('dockGrowthAcceptedDuration'),
            value: `${(tasks.acceptedDuration.medianMs / 1_000).toLocaleString(undefined, { maximumFractionDigits: 3 })} s (n=${tasks.acceptedDuration.samples})` }] : []),
        ]} />
      </section>}
      {automation && <section aria-label={t('dockGrowthReportAutomation')}>
        <h3>{t('dockGrowthReportAutomation')}</h3>
        <ReviewCounts counts={[
          { label: t('dockGrowthReportAutomationSucceeded'), value: automation.succeeded },
          { label: t('dockGrowthReportAutomationFailed'), value: automation.failed },
        ]} />
      </section>}
      {skills && <section aria-label={t('dockGrowthSkills')}>
        <h3>{t('dockGrowthSkills')}</h3>
        <ReviewCounts counts={[
          { label: t('dockGrowthReportReused'), value: skills.reused },
          { label: t('dockGrowthReportVerified'), value: skills.verified },
          { label: t('dockGrowthReportFailed'), value: skills.failed },
          { label: t('dockGrowthReportRolledBack'), value: skills.rolledBack },
        ]} />
        {skills.changes && skills.changes.length > 0 && <ul className={css.growthSkillList} role="list">
          {skills.changes.map(({ name, kind, version, restoredVersion, occurredAt }) => <li key={`${name}:${kind}:${version}:${occurredAt}`} className={css.growthSkillMeta}>
            <strong>{name}</strong>
            <span>{kind === 'stable' ? t('dockGrowthSkillStable').replace('{version}', String(version))
              : kind === 'paused' ? t('dockGrowthSkillPaused').replace('{fromVersion}', String(version))
                : t('dockGrowthSkillRestored').replace('{fromVersion}', String(version)).replace('{toVersion}', String(restoredVersion))}</span>
            <GrowthTime timestamp={occurredAt} utc />
          </li>)}
        </ul>}
      </section>}
      {evaluation && evaluation.requests > 0 && <section aria-label={t('dockGrowthReportEvaluation')}>
        <h3>{t('dockGrowthReportEvaluation')}</h3>
        <ReviewCounts counts={[
          { label: t('dockGrowthReportRequests'), value: evaluation.requests },
          { label: t('dockGrowthReportMetered'), value: `${evaluation.meteredRequests} / ${evaluation.requests}` },
          ...(evaluation.inputTokens === undefined ? [] : [{ label: t('dockGrowthReportInput'), value: evaluation.inputTokens }]),
          ...(evaluation.outputTokens === undefined ? [] : [{ label: t('dockGrowthReportOutput'), value: evaluation.outputTokens }]),
          ...(evaluation.totalTokens === undefined ? [] : [{ label: t('dockGrowthReportTotal'), value: evaluation.totalTokens }]),
        ]} />
        <p>{t('dockGrowthReportBillUnavailable')}</p>
      </section>}
    </div>
  </div>
}

function GrowthReportDisclosure({ t, snapshot }: GrowthCopy & { snapshot: string }) {
  const [open, setOpen] = useState(false)
  const [period, setPeriod] = useState<GrowthReportPeriod>('day')
  return <details data-dsh-growth-report className={css.disclosure} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>{t('dockGrowthReport')}</summary>
    {open && <>
      <select className={css.growthMode} aria-label={t('dockGrowthReportPeriod')} value={period} onChange={event => {
        const value = event.currentTarget.value
        if (isGrowthReportPeriod(value)) setPeriod(value)
      }}>
        <option value="day">{t('dockGrowthReportDay')}</option>
        <option value="week">{t('dockGrowthReportWeek')}</option>
      </select>
      <p>{t('dockGrowthReportCalendar')}</p>
      <GrowthPeriodReport key={`${period}:${snapshot}`} period={period} t={t} />
    </>}
  </details>
}

function LocalGrowthDetails({ t }: GrowthCopy) {
  const [memory, setMemory] = useState<MemoryReview | null>()
  const [tasks, setTasks] = useState<TaskReview | null>()
  const [skills, setSkills] = useState<SkillGrowth | null>(null)
  const [conversation, setConversation] = useState<ConversationGrowth | null>()
  const [conversationReview, setConversationReview] = useState<ConversationMemoryReview | null>()
  const [savingGrowth, setSavingGrowth] = useState(false)
  const [growthError, setGrowthError] = useState<'dockGrowthConversationConflict' | 'dockGrowthConversationSaveFailed'>()
  const growthMutation = useRef<AbortController | undefined>(undefined)
  const [refresh, setRefresh] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    void readGrowthSource('/api/dsh-memory/review-stats', controller.signal, parseMemory, setMemory)
    void readGrowthSource('/api/dsh-task-board/v3/review-stats', controller.signal, parseTasks, setTasks)
    void readGrowthSource('/api/dsh-task-board/v3/skill-releases?growth=1', controller.signal, parseSkills, setSkills)
    void readGrowthSource(conversationGrowthPath, controller.signal, payload => {
      const response = record(payload)
      return response?.ok === true ? parseConversationGrowth(response.growth) : null
    }, setConversation)
    return () => controller.abort()
  }, [refresh])
  const conversationMode = conversation?.mode
  useEffect(() => {
    if (conversationMode === undefined || conversationMode === 'off') return
    const controller = new AbortController()
    void readGrowthSource(conversationMemoryReviewPath, controller.signal, payload => {
      const response = record(payload)
      return response?.ok === true ? parseConversationMemoryReview(response.review) : null
    }, setConversationReview)
    return () => controller.abort()
  }, [conversationMode, refresh])
  useEffect(() => () => growthMutation.current?.abort(), [])

  const status = (review: { mode: ReviewMode } | null | undefined) => t(
    review === undefined ? 'dockGrowthLoading' : review === null ? 'dockGrowthUnavailable' : modeLabels[review.mode],
  )
  const taskMetrics = (counts: TaskCounts) => [
    { label: t('dockGrowthAccepted'), value: counts.accepted },
    { label: t('dockGrowthNeedsWork'), value: counts.needsWork },
  ]
  const recap = tasks?.mode === 'off' ? undefined : tasks?.lastRecap

  async function changeGrowthSettings<T>(
    path: string, change: object, parse: (payload: Record<string, unknown> | undefined) => T | null, update: (state: T) => void,
  ): Promise<void> {
    if (growthMutation.current) return
    const controller = new AbortController()
    growthMutation.current = controller
    setSavingGrowth(true)
    setGrowthError(undefined)
    try {
      const response = await fetch(path, {
        method: 'POST', signal: controller.signal, cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(change),
      })
      const payload = record(await response.json())
      const current = parse(payload)
      if (controller.signal.aborted) return
      if (response.status === 409 && current) {
        update(current)
        setGrowthError('dockGrowthConversationConflict')
      } else if (response.ok && payload?.ok === true && current) {
        update(current)
      } else {
        setGrowthError('dockGrowthConversationSaveFailed')
      }
    } catch {
      if (!controller.signal.aborted) setGrowthError('dockGrowthConversationSaveFailed')
    } finally {
      if (!controller.signal.aborted) {
        growthMutation.current = undefined
        setSavingGrowth(false)
      }
    }
  }

  function changeConversationMode(mode: string): void {
    if (!isReviewMode(mode) || !conversation || conversation.mode === mode) return
    void changeGrowthSettings(conversationGrowthPath, { mode, revision: conversation.revision },
      payload => parseConversationGrowth(payload?.growth), current => {
        if (current.mode === 'off') setConversationReview(undefined)
        setConversation(current)
      })
  }

  function changeConversationReview(enabled: boolean): void {
    if (!conversationReview || conversationReview.enabled === enabled) return
    void changeGrowthSettings(conversationMemoryReviewPath, { enabled, revision: conversationReview.revision },
      payload => parseConversationMemoryReview(payload?.review), setConversationReview)
  }

  return <>
    <p>{t('dockGrowthWindow')}</p>
    <div className={css.growthSources}>
      <section aria-label={t('dockGrowthMemory')} data-local-growth-source="memory">
        <h2>{t('dockGrowthMemory')}</h2>
        <p role="status">{status(memory)}</p>
        {memory && memory.mode !== 'off' && <ReviewCounts counts={[
          { label: t('dockGrowthConfirmed'), value: memory.confirmed },
          { label: t('dockGrowthDismissed'), value: memory.dismissed },
        ]} />}
      </section>
      <section aria-label={t('dockGrowthTasks')} data-local-growth-source="tasks">
        <h2>{t('dockGrowthTasks')}</h2>
        <p role="status">{status(tasks)}</p>
        {tasks && tasks.mode !== 'off' && <ReviewCounts counts={[
          ...taskMetrics(tasks),
          ...(tasks.firstPass === undefined ? [] : [{ label: t('dockGrowthFirstPass'), value: tasks.firstPass }]),
          ...(tasks.acceptedMedianMs === undefined ? [] : [{ label: t('dockGrowthAcceptedDuration'),
            value: `${(tasks.acceptedMedianMs / 1_000).toLocaleString(undefined, { maximumFractionDigits: 3 })} s` }]),
        ]} />}
        {recap && <section className={css.growthRecap} aria-label={t('dockGrowthLastRecap')}>
          <h3>{t('dockGrowthLastRecap')}</h3>
          <GrowthTime timestamp={recap.completedAt} />
          <ReviewCounts counts={taskMetrics(recap)} />
        </section>}
      </section>
      <section aria-label={t('dockGrowthConversation')} data-local-growth-source="conversation">
        <h2>{t('dockGrowthConversation')}</h2>
        {conversation ? <>
          <select className={css.growthMode} aria-label={t('dockGrowthConversationMode')}
            value={conversation.mode} disabled={savingGrowth} onChange={event => changeConversationMode(event.currentTarget.value)}>
            <option value="off">{t('dockGrowthOff')}</option>
            <option value="active">{t('dockGrowthActive')}</option>
            <option value="paused">{t('dockGrowthPaused')}</option>
          </select>
          <p>{t('dockGrowthConversationNotice')}</p>
          {conversation.mode !== 'off' && <ReviewCounts counts={[
            { label: t('dockGrowthConversationCorrection'), value: conversation.corrections },
            { label: t('dockGrowthConversationMemoryRequest'), value: conversation.memoryRequests },
          ]} />}
          {conversation.mode !== 'off' && conversation.lastObservedAt !== undefined && <p>
            {t('dockGrowthConversationLatest')} <GrowthTime timestamp={conversation.lastObservedAt} />
          </p>}
          {conversation.mode !== 'off' && conversationReview && <>
            <label className={css.growthReviewToggle}>
              <input type="checkbox" checked={conversationReview.enabled} disabled={savingGrowth}
                onChange={event => changeConversationReview(event.currentTarget.checked)} />
              {t('dockGrowthConversationReview')}
            </label>
            <p>{t('dockGrowthConversationReviewNotice')}</p>
          </>}
          {growthError && <p role="alert">{t(growthError)}</p>}
        </> : <p role="status">{status(conversation)}</p>}
      </section>
    </div>
    {skills && <SkillActivity skills={skills} t={t} />}
    <GrowthReportDisclosure t={t} snapshot={`${refresh}:${conversation?.revision ?? ''}`} />
    <button type="button" className={css.growthRefresh} disabled={savingGrowth} onClick={() => {
      setMemory(undefined)
      setTasks(undefined)
      setSkills(null)
      setConversation(undefined)
      setConversationReview(undefined)
      setGrowthError(undefined)
      setRefresh(current => current + 1)
    }}>{t('dockGrowthRefresh')}</button>
  </>
}

export function LocalGrowthSummary({ t }: GrowthCopy) {
  const [open, setOpen] = useState(false)
  return <details data-dsh-local-growth className={css.disclosure + ' ' + css.growthSummary} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>{t('dockGrowthTitle')}</summary>
    {open && <LocalGrowthDetails t={t} />}
  </details>
}
