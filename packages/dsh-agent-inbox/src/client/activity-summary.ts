import type { ActivityRow } from '../workbench/types.ts'

export type Filter = 'all' | 'attention' | 'deliveries'
const needsAttention = new Set(['approval', 'question', 'failed', 'interrupted', 'blocked'])
type FollowUpRun = { taskId: string; eventId: string }

// The session catalog falls back to the internal ID when a title is missing.
// Neither the shortcuts nor local search should surface that fallback.
function label(row: ActivityRow, value?: string) {
  const text = value?.trim()
  return text && text !== row.taskId && text !== row.sessionId && text !== row.eventId && text !== row.requestId ? text : ''
}

export function findActivity(rows: ActivityRow[], query: string, sessionTitle: (id: string) => string) {
  const term = query.trim().toLowerCase()
  return rows.flatMap(row => {
    const session = label(row, sessionTitle(row.sessionId))
    const title = label(row, row.title) || session
    if (term && ![title, session, row.model].some(text => text?.toLowerCase().includes(term))) return []
    return [{ row, title, session }]
  })
}

/** The host orders executions newest first. Older attempts remain in history. */
export function groupActivity(rows: ActivityRow[], sources = summarizeSources()) {
  const attention: ActivityRow[] = []
  const deliveries: ActivityRow[] = []
  const latest = new Set<string>()
  const reviewed = new Map(sources.followUpRuns.map(run => [run.taskId, run.eventId]))
  const stale = new Set<string>()
  const needsWork = new Set<ActivityRow>()
  const followUpTitles = new Map<string, string>()
  for (const row of rows) {
    const status = row.status
    const task = row.eventType === 'task/run' ? row.taskId : undefined
    const historical = task !== undefined && latest.has(task)
    if (task !== undefined) latest.add(task)
    if (task && !historical && sources.followUps.includes(task)) followUpTitles.set(task, label(row, row.title))
    // A board update can arrive before review hints are refreshed. Drop the old
    // shortcut as soon as the same task has a different, newer execution.
    if (task && !historical && reviewed.has(task) && (status !== 'completed' || reviewed.get(task) !== row.eventId)) stale.add(task)
    if (status === 'completed') {
      if (task && !historical && reviewed.get(task) === row.eventId) {
        needsWork.add(row)
        attention.push(row)
      } else deliveries.push(row)
    } else if (!historical && needsAttention.has(status)) attention.push(row)
  }
  const followUps = sources.followUps.filter(id => !stale.has(id))
  const extraPending = sources.approvals + followUps.length - needsWork.size
  return { all: rows, attention, deliveries, needsWork, followUps, followUpTitles, extraPending }
}

type Source = Record<string, unknown>
const validId = (id: unknown): id is string => typeof id === 'string' && /^\S{1,128}$/u.test(id)

export function summarizeSources(pilot?: Source, review?: Source) {
  const pending = pilot?.ok === true && Array.isArray(pilot.pendingApprovals) ? pilot.pendingApprovals : []
  const workflowId = pending.length === 1 ? pending[0]?.workflowId : undefined
  const taskId = typeof workflowId === 'string' && workflowId.startsWith('task:') ? workflowId.slice(5) : undefined
  const active = review?.mode === 'active'
  const taskIds = active && Array.isArray(review.followUpTasks)
    ? [...new Set(review.followUpTasks.slice(0, 10).filter(validId))] : []
  // Old hosts only supply task IDs. They support navigation, never reclassifying an execution.
  const followUpRuns: FollowUpRun[] = []
  if (active && Array.isArray(review.followUpRuns)) {
    for (const row of review.followUpRuns.slice(0, 10)) {
      if (taskIds.includes(row?.taskId) && validId(row.eventId)) followUpRuns.push({ taskId: row.taskId, eventId: row.eventId })
    }
  }
  const followUps = review?.followUpRuns === undefined ? taskIds : taskIds.filter(id => followUpRuns.some(row => row.taskId === id))
  return {
    followUp: followUps[0], followUps, followUpRuns,
    approvals: pending.length,
    approvalTarget: { openApprovals: true, ...(validId(taskId) ? { taskId } : {}) },
    schedules: active && Array.isArray(review.rhythms) ? review.rhythms.length : 0,
    skills: active && Array.isArray(review.repeatedTasks)
      ? review.repeatedTasks.filter(row => row?.skillOpportunity).length : 0,
  }
}

async function optionalSource(path: string, signal: AbortSignal): Promise<Source | undefined> {
  try {
    const response = await fetch(path, { signal, cache: 'no-store' })
    if (response.ok) return await response.json()
  } catch { /* Both companion plugins are optional. */ }
}

/** Refresh companion data independently of activity cursor updates. */
export function observeActivityHints(onChange: (counts: ReturnType<typeof summarizeSources>) => void) {
  let active: AbortController | undefined
  function cancel() {
    active?.abort()
    active = undefined
  }
  function refresh() {
    if (document.hidden) { cancel(); return }
    if (active) return
    const request = new AbortController()
    active = request
    void Promise.all([
      optionalSource('/api/dsh-desktop-compat/workflows', request.signal),
      optionalSource('/api/dsh-task-board/v3/review-stats?opportunities=1', request.signal),
    ]).then(([pilot, review]) => {
      if (request.signal.aborted) return
      active = undefined
      onChange(summarizeSources(pilot, review))
    })
  }
  function reviewChanged() {
    cancel()
    refresh()
  }
  refresh()
  window.addEventListener('blur', cancel)
  window.addEventListener('focus', refresh)
  window.addEventListener('dsh:task-board:review-changed', reviewChanged)
  document.addEventListener('visibilitychange', refresh)
  return () => {
    cancel()
    window.removeEventListener('blur', cancel)
    window.removeEventListener('focus', refresh)
    window.removeEventListener('dsh:task-board:review-changed', reviewChanged)
    document.removeEventListener('visibilitychange', refresh)
  }
}
