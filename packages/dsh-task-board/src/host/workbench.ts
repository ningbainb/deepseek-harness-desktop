import type { BoardActivitySource } from '../workbench/types.ts'
import type { HostTaskStoreV3 } from './v3-file-store.ts'
import type { TaskRecord } from '../core/tasks.ts'

function project(tasks: readonly TaskRecord[]) {
  return tasks.flatMap(task => task.executions.flatMap(run => run.sessionId ? [{
    sessionId: run.sessionId, taskId: task.id, title: task.title,
    eventId: run.runId ?? run.id, timestamp: run.finishedAt ?? run.endedAt ?? run.startedAt,
    status: run.result === 'succeeded' ? 'completed' as const : run.result === 'cancelled' ? 'interrupted' as const
      : run.result === 'failed' ? 'failed' as const : 'running' as const,
  }] : []))
}

export function boardActivity(store: HostTaskStoreV3, changed: (sessionId: string) => void) {
  let rows: Awaited<ReturnType<BoardActivitySource['read']>> | undefined
  let loading: Promise<Awaited<ReturnType<BoardActivitySource['read']>>> | undefined
  const dispose = store.subscribe(document => {
    const next = project(document.tasks)
    const previous = new Map(rows?.map(row => [row.eventId, row]))
    rows = next
    for (const row of next) {
      const before = previous.get(row.eventId)
      if (!before || before.status !== row.status || before.title !== row.title || before.timestamp !== row.timestamp) changed(row.sessionId)
      previous.delete(row.eventId)
    }
    for (const row of previous.values()) changed(row.sessionId)
  })
  const source: BoardActivitySource = { async read() {
    if (rows) return rows
    loading ??= store.snapshot().then(doc => rows ??= project(doc.tasks)).finally(() => { loading = undefined })
    return loading
  } }
  return { source, dispose }
}
