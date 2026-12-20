import { useEffect, useRef, useState } from 'react'
import type { LocalGrowthLocaleKey } from './locales.ts'
import {
  GROWTH_REPORT_PATH, isGrowthReportPeriod, isGrowthReportWindow,
  type GrowthReport, type GrowthReportFailureAttribution, type GrowthReportPeriod,
  type GrowthReportSkillChange, type GrowthReportTrendPoint,
} from './growth-report.ts'
import { GrowthEmptyWhaleArt } from './growth-empty-art.tsx'
import css from './dock-settings.module.css'

type GrowthCopy = { t: (key: LocalGrowthLocaleKey) => string }

type ReviewMode = 'off' | 'active' | 'paused'
interface MemoryReview {
  mode: ReviewMode
  revision?: number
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
  revision?: number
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
const memoryReviewPath = '/api/dsh-memory/review-stats'
const taskReviewPath = '/api/dsh-task-board/v3/review-stats'
const conversationGrowthPath = '/api/dsh-memory/growth-observations'
const conversationMemoryReviewPath = '/api/dsh-memory/growth-memory-review'
const skillAutomationPath = '/api/dsh-task-board/v3/skill-automation'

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
  const { mode, confirmed, dismissed, revision } = review
  if (!isReviewMode(mode) || !isCount(confirmed) || !isCount(dismissed)) return null
  return { mode, confirmed, dismissed, ...(isCount(revision) ? { revision } : {}) }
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
  const revision = isCount(review?.revision) ? review.revision : undefined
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
  return { mode, revision, ...counts, firstPass, acceptedMedianMs, lastRecap }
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
  const label = utc
    ? `${iso.slice(0, 10)} ${iso.slice(11, 19)} UTC`
    : time.toLocaleString(document.documentElement.lang || undefined, { dateStyle: 'short', timeStyle: 'short' })
  return <time dateTime={iso} title={iso}>{label}</time>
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
            <span className={css.growthSkillBadge} data-status={status}>{label.replace('{version}', String(version))}</span>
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
            <span className={css.growthSkillBadge} data-status="recovery">{label.replace('{fromVersion}', String(fromVersion))}</span>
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
  if (Array.isArray(payload?.failureAttribution)) {
    const items: GrowthReportFailureAttribution[] = []
    for (const item of payload.failureAttribution.slice(0, 10)) {
      const entry = record(item)
      if (typeof entry?.category === 'string' && entry.category.length > 0 && isCount(entry.count) && entry.count > 0) {
        items.push({ category: entry.category, count: entry.count })
      }
    }
    if (items.length > 0) report.failureAttribution = items
  }
  if (Array.isArray(payload?.trends)) {
    const points: GrowthReportTrendPoint[] = []
    for (const point of payload.trends.slice(0, 31)) {
      const entry = record(point)
      if (typeof entry?.day === 'string' && isCount(entry.accepted) && isCount(entry.needsWork)
        && isCount(entry.confirmedMemories) && isCount(entry.skillReused)) {
        points.push({
          day: entry.day,
          accepted: entry.accepted,
          needsWork: entry.needsWork,
          confirmedMemories: entry.confirmedMemories,
          skillReused: entry.skillReused,
        })
      }
    }
    if (points.length > 0) report.trends = points
  }
  const unavailable = payload?.unavailable
  if (Array.isArray(unavailable)) {
    report.unavailable = (['memory', 'taskBoard'] as const).filter(source => unavailable.includes(source))
  }
  return report
}

const FAILURE_CATEGORY_KEYS: Record<string, LocalGrowthLocaleKey> = {
  'task-needs-work': 'dockGrowthFailureTaskNeedsWork',
  'automation-failed': 'dockGrowthFailureAutomation',
  'skill-eval-failed': 'dockGrowthFailureSkillEval',
  'skill-rollback': 'dockGrowthFailureSkillRollback',
  'wrong-scope': 'dockGrowthFailureScope',
  'tool-error': 'dockGrowthFailureTool',
  incomplete: 'dockGrowthFailureIncomplete',
  quality: 'dockGrowthFailureQuality',
}

function deriveFailureAttribution(report: GrowthReport): GrowthReportFailureAttribution[] {
  if (report.failureAttribution && report.failureAttribution.length > 0) return report.failureAttribution
  const derived: GrowthReportFailureAttribution[] = []
  if ((report.tasks?.needsWork ?? 0) > 0) derived.push({ category: 'task-needs-work', count: report.tasks!.needsWork })
  if ((report.automation?.failed ?? 0) > 0) derived.push({ category: 'automation-failed', count: report.automation!.failed })
  if ((report.skills?.failed ?? 0) > 0) derived.push({ category: 'skill-eval-failed', count: report.skills!.failed })
  if ((report.skills?.rolledBack ?? 0) > 0) derived.push({ category: 'skill-rollback', count: report.skills!.rolledBack })
  return derived
}

function GrowthTrendChart({ points, t }: GrowthCopy & { points: readonly GrowthReportTrendPoint[] }) {
  const maxVal = Math.max(1, ...points.map(p => p.accepted + p.needsWork + p.confirmedMemories + p.skillReused))
  const barWidth = Math.max(4, Math.min(18, Math.floor(260 / Math.max(points.length, 1)) - 2))
  const gap = 3
  const width = Math.max(220, points.length * (barWidth + gap))
  const height = 64
  return <section className={css.growthRecap} aria-label={t('dockGrowthTrendTitle')} data-dsh-growth-trends>
    <h3>{t('dockGrowthTrendTitle')}</h3>
    <svg className={css.growthTrendSvg} viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" role="img" aria-label={t('dockGrowthTrendTitle')}>
      {points.map((point, index) => {
        const x = index * (barWidth + gap)
        const positive = point.accepted + point.confirmedMemories + point.skillReused
        const total = positive + point.needsWork
        const totalH = Math.max(total > 0 ? 4 : 1, Math.round((total / maxVal) * (height - 8)))
        const failH = point.needsWork > 0 ? Math.max(3, Math.round((point.needsWork / maxVal) * (height - 8))) : 0
        const okH = Math.max(0, totalH - failH)
        return <g key={point.day}>
          <title>{`${point.day}: ${point.accepted} / ${point.needsWork} / ${point.confirmedMemories}`}</title>
          {okH > 0 && <rect x={x} y={height - okH} width={barWidth} height={okH} rx={2}
            fill="var(--dsw-alias-state-success-primary, #10a37f)" opacity={0.82} />}
          {failH > 0 && <rect x={x} y={height - okH - failH} width={barWidth} height={failH} rx={2}
            fill="var(--dsw-alias-state-warning-primary, #d97706)" opacity={0.85} />}
          {total === 0 && <rect x={x} y={height - 2} width={barWidth} height={2} rx={1}
            fill="var(--dsw-alias-border-l2)" />}
        </g>
      })}
    </svg>
    <div className={css.growthTrendLegend}>
      <span><i className={css.growthTrendDot} style={{ background: 'var(--dsw-alias-state-success-primary, #10a37f)' }} />{t('dockGrowthTrendAccepted')} · {t('dockGrowthTrendMemory')}</span>
      <span><i className={css.growthTrendDot} style={{ background: 'var(--dsw-alias-state-warning-primary, #d97706)' }} />{t('dockGrowthTrendNeedsWork')}</span>
    </div>
  </section>
}

function GrowthPeriodReport({ period, t }: GrowthCopy & { period: GrowthReportPeriod }) {
  const [report, setReport] = useState<GrowthReport | null>()
  useEffect(() => {
    const controller = new AbortController()
    void readGrowthSource(`${GROWTH_REPORT_PATH}?period=${period}`, controller.signal, value => parseReport(value, period), setReport)
    return () => controller.abort()
  }, [period])
  if (report === undefined) return <p className={css.growthHint} role="status">{t('dockGrowthLoading')}</p>
  if (report === null) return <p className={css.growthHint} role="status">{t('dockGrowthUnavailable')}</p>
  const { window, memory, tasks, skills, evaluation, automation } = report
  const partial = (report.unavailable?.length ?? 0) > 0
  const hasProgress = (memory?.decisions?.confirmed ?? 0) > 0 || (tasks?.accepted ?? 0) > 0
    || (skills?.reused ?? 0) > 0 || (skills?.verified ?? 0) > 0 || (skills?.rolledBack ?? 0) > 0 || automation !== undefined
  if (!hasProgress) return <p className={css.growthHint} role="status">{t(partial ? 'dockGrowthReportPartial' : 'dockGrowthReportEmpty')}</p>
  const failures = deriveFailureAttribution(report)

  return <div data-dsh-growth-report-content>
    <p className={css.growthHint}><GrowthTime timestamp={window.startAt} utc /> – <GrowthTime timestamp={window.asOf} utc /></p>
    {partial && <p className={css.growthHint} role="status">{t('dockGrowthReportPartial')}</p>}
    <div className={css.growthSources}>
      {memory?.decisions && <section aria-label={t('dockGrowthMemory')}>
        <h3>{t('dockGrowthMemory')}</h3>
        <ReviewCounts counts={[
          { label: t('dockGrowthConfirmed'), value: memory.decisions.confirmed },
          { label: t('dockGrowthDismissed'), value: memory.decisions.dismissed },
        ]} />
        <p className={css.growthHint}>{t('dockGrowthReportMemoryDays')}</p>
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
            <span className={css.growthSkillBadge} data-status={kind === 'stable' ? 'stable' : 'recovery'}>
              {kind === 'stable' ? t('dockGrowthSkillStable').replace('{version}', String(version))
                : kind === 'paused' ? t('dockGrowthSkillPaused').replace('{fromVersion}', String(version))
                  : t('dockGrowthSkillRestored').replace('{fromVersion}', String(version)).replace('{toVersion}', String(restoredVersion))}
            </span>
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
        <p className={css.growthHint}>{t('dockGrowthReportBillUnavailable')}</p>
      </section>}
    </div>
    {failures.length > 0 && <section className={css.growthRecap} aria-label={t('dockGrowthFailureTitle')} data-dsh-growth-failure-attribution>
      <h3>{t('dockGrowthFailureTitle')}</h3>
      <ul className={css.growthFailureList} role="list">
        {failures.map(({ category, count }) => {
          const labelKey = FAILURE_CATEGORY_KEYS[category]
          return <li key={category} className={css.growthFailureChip}>
            <span>{labelKey ? t(labelKey) : category}</span>
            <strong>{count}</strong>
          </li>
        })}
      </ul>
    </section>}
    {report.trends && report.trends.length > 1 && <GrowthTrendChart points={report.trends} t={t} />}
  </div>
}

function GrowthReportDisclosure({ t, snapshot }: GrowthCopy & { snapshot: string }) {
  const [open, setOpen] = useState(false)
  const [period, setPeriod] = useState<GrowthReportPeriod>('day')
  return <details data-dsh-growth-report className={`${css.disclosure} ${css.growthReportCard}`} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>{t('dockGrowthReport')}</summary>
    {open && <>
      <div className={css.growthReportControls}>
        <p className={css.growthHint}>{t('dockGrowthReportCalendar')}</p>
        <select className={css.growthMode} aria-label={t('dockGrowthReportPeriod')} value={period} onChange={event => {
          const value = event.currentTarget.value
          if (isGrowthReportPeriod(value)) setPeriod(value)
        }}>
          <option value="day">{t('dockGrowthReportDay')}</option>
          <option value="week">{t('dockGrowthReportWeek')}</option>
          <option value="month">{t('dockGrowthReportMonth')}</option>
        </select>
      </div>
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
  // The report reads all sources itself. Late summary GETs must not discard
  // its timestamp or cancel a period the user just selected.
  const [reportRevision, setReportRevision] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    void readGrowthSource(memoryReviewPath, controller.signal, parseMemory, setMemory)
    void readGrowthSource(taskReviewPath, controller.signal, parseTasks, setTasks)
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
      if ((response.status === 409 || response.ok) && current) {
        update(current)
        setReportRevision(value => value + 1)
        if (response.status === 409) setGrowthError('dockGrowthConversationConflict')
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
      payload => payload?.ok === true ? parseConversationGrowth(payload.growth) : parseConversationGrowth(payload?.growth),
      current => {
        if (current.mode === 'off') setConversationReview(undefined)
        setConversation(current)
      })
  }

  function changeConversationReview(enabled: boolean): void {
    if (!conversationReview || conversationReview.enabled === enabled) return
    void changeGrowthSettings(conversationMemoryReviewPath, { enabled, revision: conversationReview.revision },
      payload => parseConversationMemoryReview(payload?.review), setConversationReview)
  }

  function changeMemoryMode(mode: string): void {
    if (!isReviewMode(mode) || !memory || memory.revision === undefined || memory.mode === mode) return
    void changeGrowthSettings(memoryReviewPath, { mode, revision: memory.revision },
      payload => parseMemory(payload), setMemory)
  }

  function changeTaskMode(mode: string): void {
    if (!isReviewMode(mode) || !tasks || tasks.revision === undefined || tasks.mode === mode) return
    void changeGrowthSettings(taskReviewPath, { mode, revision: tasks.revision },
      payload => parseTasks(payload?.current ?? payload), setTasks)
  }

  async function applyGrowthTier(tier: 'off' | 'local' | 'auto'): Promise<void> {
    if (growthMutation.current) return
    const controller = new AbortController()
    growthMutation.current = controller
    setSavingGrowth(true)
    setGrowthError(undefined)
    const targetMode: ReviewMode = tier === 'off' ? 'off' : 'active'
    try {
      const ops: Promise<void>[] = []
      const markFailure = () => {
        if (!controller.signal.aborted) {
          setGrowthError('dockGrowthConversationSaveFailed')
        }
      }
      if (memory && memory.revision !== undefined && memory.mode !== targetMode) {
        ops.push(fetch(memoryReviewPath, {
          method: 'POST', signal: controller.signal, cache: 'no-store',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ mode: targetMode, revision: memory.revision }),
        }).then(async r => {
          const body = await r.json().catch(() => undefined)
          if (!r.ok || record(body)?.ok === false) {
            markFailure()
            return
          }
          const next = parseMemory(body)
          if (next && !controller.signal.aborted) setMemory(next)
        }).catch(() => { markFailure() }))
      }
      if (tasks && tasks.revision !== undefined && tasks.mode !== targetMode) {
        ops.push(fetch(taskReviewPath, {
          method: 'POST', signal: controller.signal, cache: 'no-store',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ mode: targetMode, revision: tasks.revision }),
        }).then(async r => {
          const body = record(await r.json().catch(() => undefined))
          if (!r.ok || body?.ok === false) {
            markFailure()
            return
          }
          const next = parseTasks(body?.current ?? body)
          if (next && !controller.signal.aborted) setTasks(next)
        }).catch(() => { markFailure() }))
      }
      if (conversation && conversation.mode !== targetMode) {
        ops.push(fetch(conversationGrowthPath, {
          method: 'POST', signal: controller.signal, cache: 'no-store',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ mode: targetMode, revision: conversation.revision }),
        }).then(async r => {
          const body = record(await r.json().catch(() => undefined))
          if (!r.ok || body?.ok === false) {
            markFailure()
            return
          }
          const next = parseConversationGrowth(body?.growth)
          if (next && !controller.signal.aborted) setConversation(next)
        }).catch(() => { markFailure() }))
      }
      await Promise.all(ops)
      if (tier === 'auto' && !controller.signal.aborted) {
        // Enable idle memory review and idle skill drafts where supported.
        const reviewRes = await fetch(conversationMemoryReviewPath, { signal: controller.signal, cache: 'no-store' }).catch(() => null)
        if (reviewRes?.ok) {
          const rev = parseConversationMemoryReview(record(await reviewRes.json().catch(() => undefined))?.review)
          if (rev && !rev.enabled) {
            const updated = await fetch(conversationMemoryReviewPath, {
              method: 'POST', signal: controller.signal, cache: 'no-store',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ enabled: true, revision: rev.revision }),
            }).catch(() => null)
            const updatedBody = updated ? record(await updated.json().catch(() => undefined)) : undefined
            if (!updated?.ok || updatedBody?.ok === false) {
              markFailure()
            } else {
              const parsed = parseConversationMemoryReview(updatedBody?.review)
              if (parsed && !controller.signal.aborted) setConversationReview(parsed)
            }
          }
        }
        const autoRes = await fetch(skillAutomationPath, { signal: controller.signal, cache: 'no-store' }).catch(() => null)
        if (autoRes?.ok) {
          const autoData = record(await autoRes.json().catch(() => undefined))
          if (autoData?.available === true && autoData.enabled === false && isCount(autoData.revision)) {
            const autoSaved = await fetch(skillAutomationPath, {
              method: 'POST', signal: controller.signal, cache: 'no-store',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ kind: 'settings', enabled: true, revision: autoData.revision, locale: document.documentElement.lang?.toLowerCase().startsWith('en') ? 'en' : 'zh' }),
            }).catch(() => null)
            const autoSavedBody = autoSaved ? record(await autoSaved.json().catch(() => undefined)) : undefined
            if (!autoSaved?.ok || autoSavedBody?.ok === false) {
              markFailure()
            }
          }
        }
      }
      if (!controller.signal.aborted) setRefresh(current => current + 1)
    } finally {
      if (!controller.signal.aborted) {
        growthMutation.current = undefined
        setSavingGrowth(false)
      }
    }
  }

  const allLoaded = memory !== undefined && tasks !== undefined && conversation !== undefined
  const allOff = allLoaded
    && (memory === null || memory.mode === 'off')
    && (tasks === null || tasks.mode === 'off')
    && (conversation === null || conversation.mode === 'off')
  const canApplyTier = (memory?.revision !== undefined) || (tasks?.revision !== undefined) || Boolean(conversation)
  const isEmptyGrowth = allLoaded
    && !(allOff && canApplyTier)
    && !skills
    && ((memory?.confirmed ?? 0) + (memory?.dismissed ?? 0) === 0)
    && ((tasks?.accepted ?? 0) + (tasks?.needsWork ?? 0) === 0)
    && ((conversation?.corrections ?? 0) + (conversation?.memoryRequests ?? 0) === 0)

  return <>
    <div className={css.growthHeaderBar}>
      <p className={css.growthWindowLabel}>{t('dockGrowthWindow')}</p>
      <button type="button" className={css.growthRefresh} disabled={savingGrowth} onClick={() => {
        setMemory(undefined)
        setTasks(undefined)
        setSkills(null)
        setConversation(undefined)
        setConversationReview(undefined)
        setGrowthError(undefined)
        setRefresh(current => current + 1)
      }}>{t('dockGrowthRefresh')}</button>
    </div>
    {allOff && canApplyTier && <div className={css.growthOnboardCard} data-dsh-growth-onboarding>
      <div className={css.growthOnboardCopy}>
        <strong>{t('dockGrowthOnboardTitle')}</strong>
        <p>{t('dockGrowthOnboardDesc')}</p>
      </div>
      <div className={css.growthTierBar}>
        <button type="button" className={css.growthTierPrimary} disabled={savingGrowth}
          onClick={() => { void applyGrowthTier('auto') }}>
          {savingGrowth ? t('dockGrowthTierApplying') : t('dockGrowthTierAuto')}
        </button>
        <button type="button" className={css.growthTierButton} disabled={savingGrowth}
          onClick={() => { void applyGrowthTier('local') }}>
          {t('dockGrowthTierLocal')}
        </button>
      </div>
    </div>}
    {isEmptyGrowth && <div className={css.growthEmptyBanner} data-dsh-growth-empty-art="">
      <GrowthEmptyWhaleArt className={css.growthEmptyArt} />
      <div className={css.growthEmptyCopy}>
        <strong>{t('dockGrowthEmptyTitle')}</strong>
        <p>{t('dockGrowthEmptyDesc')}</p>
      </div>
    </div>}
    <div className={css.growthSources}>
      <section aria-label={t('dockGrowthMemory')} data-local-growth-source="memory">
        <div className={css.growthCardTop}>
          <h2>{t('dockGrowthMemory')}</h2>
          <div className={css.growthCardTopRight}>
            {memory && memory.revision !== undefined ? (
              <>
                <span className={css.growthStatusDot} data-mode={memory.mode} aria-hidden="true" />
                <select className={css.growthMode} aria-label={t('dockGrowthMemoryMode')}
                  value={memory.mode} disabled={savingGrowth} onChange={event => changeMemoryMode(event.currentTarget.value)}>
                  <option value="off">{t('dockGrowthOff')}</option>
                  <option value="active">{t('dockGrowthActive')}</option>
                  <option value="paused">{t('dockGrowthPaused')}</option>
                </select>
              </>
            ) : (
              <p className={css.growthStatusPill} data-mode={memory?.mode ?? 'off'} role="status">{status(memory)}</p>
            )}
          </div>
        </div>
        {memory && memory.mode !== 'off' && <ReviewCounts counts={[
          { label: t('dockGrowthConfirmed'), value: memory.confirmed },
          { label: t('dockGrowthDismissed'), value: memory.dismissed },
        ]} />}
      </section>
      <section aria-label={t('dockGrowthTasks')} data-local-growth-source="tasks">
        <div className={css.growthCardTop}>
          <h2>{t('dockGrowthTasks')}</h2>
          <div className={css.growthCardTopRight}>
            {tasks && tasks.revision !== undefined ? (
              <>
                <span className={css.growthStatusDot} data-mode={tasks.mode} aria-hidden="true" />
                <select className={css.growthMode} aria-label={t('dockGrowthTaskMode')}
                  value={tasks.mode} disabled={savingGrowth} onChange={event => changeTaskMode(event.currentTarget.value)}>
                  <option value="off">{t('dockGrowthOff')}</option>
                  <option value="active">{t('dockGrowthActive')}</option>
                  <option value="paused">{t('dockGrowthPaused')}</option>
                </select>
              </>
            ) : (
              <p className={css.growthStatusPill} data-mode={tasks?.mode ?? 'off'} role="status">{status(tasks)}</p>
            )}
          </div>
        </div>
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
      <section className={css.growthSpanFull} aria-label={t('dockGrowthConversation')} data-local-growth-source="conversation">
        <div className={css.growthCardTop}>
          <h2>{t('dockGrowthConversation')}</h2>
          <div className={css.growthCardTopRight}>
            {conversation && <span className={css.growthStatusDot} data-mode={conversation.mode} aria-hidden="true" />}
            {conversation && (
              <select className={css.growthMode} aria-label={t('dockGrowthConversationMode')}
                value={conversation.mode} disabled={savingGrowth} onChange={event => changeConversationMode(event.currentTarget.value)}>
                <option value="off">{t('dockGrowthOff')}</option>
                <option value="active">{t('dockGrowthActive')}</option>
                <option value="paused">{t('dockGrowthPaused')}</option>
              </select>
            )}
          </div>
        </div>
        {conversation ? <>
          <p className={css.growthHint}>{t('dockGrowthConversationNotice')}</p>
          {conversation.mode !== 'off' && <ReviewCounts counts={[
            { label: t('dockGrowthConversationCorrection'), value: conversation.corrections },
            { label: t('dockGrowthConversationMemoryRequest'), value: conversation.memoryRequests },
          ]} />}
          {conversation.mode !== 'off' && conversation.lastObservedAt !== undefined && <p className={css.growthHint}>
            {t('dockGrowthConversationLatest')} <GrowthTime timestamp={conversation.lastObservedAt} />
          </p>}
          {conversation.mode !== 'off' && conversationReview && (
            <label className={css.growthReviewRow}>
              <span className={css.growthReviewCopy}>
                <span className={css.growthControlLabel}>{t('dockGrowthConversationReview')}</span>
                <span className={css.growthHint}>{t('dockGrowthConversationReviewNotice')}</span>
              </span>
              <input className={css.growthSwitch} type="checkbox" aria-label={t('dockGrowthConversationReview')} checked={conversationReview.enabled} disabled={savingGrowth}
                onChange={event => changeConversationReview(event.currentTarget.checked)} />
            </label>
          )}
          {growthError && <p role="alert">{t(growthError)}</p>}
        </> : <p className={css.growthStatusPill} role="status">{status(conversation)}</p>}
      </section>
    </div>
    {skills && <SkillActivity skills={skills} t={t} />}
    <GrowthReportDisclosure t={t} snapshot={`${refresh}:${reportRevision}`} />
  </>
}

export function LocalGrowthSummary({ t }: GrowthCopy) {
  const [open, setOpen] = useState(false)
  return <details data-dsh-local-growth className={`${css.disclosure} ${css.growthSummary}`} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>{t('dockGrowthTitle')}</summary>
    {open && <LocalGrowthDetails t={t} />}
  </details>
}
