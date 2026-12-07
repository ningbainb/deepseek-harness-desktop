import { useEffect, useState } from 'react'
import type { LocalGrowthLocaleKey } from './locales.ts'
import css from './dock-settings.module.css'

type GrowthCopy = { t: (key: LocalGrowthLocaleKey) => string }

type ReviewMode = 'off' | 'active' | 'paused'
interface MemoryReview {
  mode: ReviewMode
  confirmed: number
  dismissed: number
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

const modeLabels = {
  off: 'dockGrowthOff',
  active: 'dockGrowthActive',
  paused: 'dockGrowthPaused',
} as const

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

function parseMemory(payload: unknown): MemoryReview | null {
  const response = record(payload)
  const review = record(response?.review)
  if (response?.ok !== true || review === undefined) return null
  const { mode, confirmed, dismissed } = review
  return isReviewMode(mode) && isCount(confirmed) && isCount(dismissed) ? { mode, confirmed, dismissed } : null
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
  const lastRecap = isCount(completedAt) && Number.isFinite(new Date(completedAt).getTime()) && recapCounts
    ? { ...recapCounts, completedAt }
    : undefined
  return { mode, ...counts, firstPass, acceptedMedianMs, lastRecap }
}

async function readReview<T>(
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
    // A missing plugin or interrupted carrier is local to this review source.
  }
  if (!signal.aborted) update(review)
}

function ReviewCounts({ counts }: { counts: ReadonlyArray<{ label: string; value: number | string }> }) {
  return <dl className={css.growthCounts}>
    {counts.map(({ label, value }) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
  </dl>
}

function LocalGrowthDetails({ t }: GrowthCopy) {
  const [memory, setMemory] = useState<MemoryReview | null>()
  const [tasks, setTasks] = useState<TaskReview | null>()
  const [refresh, setRefresh] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    void readReview('/api/dsh-memory/review-stats', controller.signal, parseMemory, setMemory)
    void readReview('/api/dsh-task-board/v3/review-stats', controller.signal, parseTasks, setTasks)
    return () => controller.abort()
  }, [refresh])

  const status = (review: MemoryReview | TaskReview | null | undefined) => t(
    review === undefined ? 'dockGrowthLoading' : review === null ? 'dockGrowthUnavailable' : modeLabels[review.mode],
  )
  const taskMetrics = (counts: TaskCounts) => [
    { label: t('dockGrowthAccepted'), value: counts.accepted },
    { label: t('dockGrowthNeedsWork'), value: counts.needsWork },
  ]
  const recap = tasks?.mode === 'off' ? undefined : tasks?.lastRecap
  const recapTime = recap && new Date(recap.completedAt)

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
        {recap && recapTime && <section className={css.growthRecap} aria-label={t('dockGrowthLastRecap')}>
          <h3>{t('dockGrowthLastRecap')}</h3>
          <time dateTime={recapTime.toISOString()}>{recapTime.toLocaleString(document.documentElement.lang || undefined)}</time>
          <ReviewCounts counts={taskMetrics(recap)} />
        </section>}
      </section>
    </div>
    <button type="button" className={css.growthRefresh} onClick={() => {
      setMemory(undefined)
      setTasks(undefined)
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
