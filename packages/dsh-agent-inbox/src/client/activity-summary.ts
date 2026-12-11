import type { ActivityRow } from '../workbench/types.ts'

export type Filter = 'all' | 'attention' | 'deliveries'
const needsAttention = new Set(['approval', 'question', 'failed', 'interrupted', 'blocked'])

/** Keep snapshot order and use the same arrays for the counters and the visible rows. */
export function groupActivity(rows: ActivityRow[]) {
  const attention: ActivityRow[] = []
  const deliveries: ActivityRow[] = []
  for (const row of rows) {
    const status = row.status
    if (status === 'completed') deliveries.push(row)
    else if (needsAttention.has(status)) attention.push(row)
  }
  return { all: rows, attention, deliveries }
}

type Source = Record<string, unknown>

export function summarizeSources(pilot?: Source, review?: Source) {
  const pending = pilot?.ok === true && Array.isArray(pilot.pendingApprovals) ? pilot.pendingApprovals : []
  const workflowId = pending.length === 1 ? pending[0]?.workflowId : undefined
  const taskId = typeof workflowId === 'string' ? /^task:(\S+)$/u.exec(workflowId)?.[1] : undefined
  const active = review?.mode === 'active'
  const latest = active && Array.isArray(review.followUpTasks) ? review.followUpTasks[0] : undefined
  return {
    followUp: typeof latest === 'string' && latest.length > 0 && latest.length <= 128 ? latest : undefined,
    approvals: pending.length,
    approvalTarget: { openApprovals: true, ...(taskId ? { taskId } : {}) },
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
  refresh()
  window.addEventListener('blur', cancel)
  window.addEventListener('focus', refresh)
  document.addEventListener('visibilitychange', refresh)
  return () => {
    cancel()
    window.removeEventListener('blur', cancel)
    window.removeEventListener('focus', refresh)
    document.removeEventListener('visibilitychange', refresh)
  }
}
