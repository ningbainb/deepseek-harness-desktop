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

export interface TaskExecutionFinishedEvent {
  taskId: string
  status: 'done' | 'failed'
  title: string
  sessionId: string
}

export function boardActivity(
  store: HostTaskStoreV3,
  changed: (sessionId: string) => void,
  hooks?: {
    onExecutionFinished?: (event: TaskExecutionFinishedEvent) => void
    onTaskDeleted?: (taskId: string) => void
  },
) {
  let rows: Awaited<ReturnType<BoardActivitySource['read']>> | undefined
  let taskIds: Set<string> | undefined
  let loading: Promise<Awaited<ReturnType<BoardActivitySource['read']>>> | undefined
  const dispose = store.subscribe(document => {
    const hadSnapshot = rows !== undefined
    const next = project(document.tasks)
    const previous = new Map(rows?.map(row => [row.eventId, row]))
    const nextTaskIds = new Set(document.tasks.map(task => task.id))
    const prevTaskIds = taskIds
    rows = next
    taskIds = nextTaskIds
    for (const row of next) {
      const before = previous.get(row.eventId)
      if (!before || before.status !== row.status || before.title !== row.title || before.timestamp !== row.timestamp) {
        changed(row.sessionId)
      }
      if (
        hadSnapshot
        && (row.status === 'completed' || row.status === 'failed')
        && (!before || before.status !== row.status)
      ) {
        hooks?.onExecutionFinished?.({
          taskId: row.taskId,
          status: row.status === 'completed' ? 'done' : 'failed',
          title: row.title,
          sessionId: row.sessionId,
        })
      }
      previous.delete(row.eventId)
    }
    for (const row of previous.values()) changed(row.sessionId)
    if (prevTaskIds) {
      for (const oldId of prevTaskIds) {
        if (!nextTaskIds.has(oldId)) hooks?.onTaskDeleted?.(oldId)
      }
    }
  })
  const source: BoardActivitySource = { async read() {
    if (rows) return rows
    loading ??= store.snapshot().then(doc => {
      taskIds ??= new Set(doc.tasks.map(task => task.id))
      return rows ??= project(doc.tasks)
    }).finally(() => { loading = undefined })
    return loading
  } }
  return { source, dispose }
}
