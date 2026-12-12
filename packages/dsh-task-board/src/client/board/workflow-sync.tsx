import { useRef, useState } from 'react'
import type { BoardController } from '../../core/controller.ts'
import type { TaskRecord, WorkflowDefinition } from '../../core/tasks.ts'
import { t } from '../locales.ts'
import css from '../board.module.css'

type Target = Pick<TaskRecord, 'id' | 'title' | 'prompt' | 'workflow'>
type Change = { task: Target; enabled?: boolean }
type Phase = 'pending' | 'unsaved' | 'changed' | 'unconfirmed' | 'limit' | 'storage'
type Job = Change & { phase: Phase }

// Cron runs belong to the board's scheduler. Its switch and expression can be
// edited independently of the rule editor, including from other windows.
export function effectiveWorkflow(task: TaskRecord): WorkflowDefinition | undefined {
  const rule = task.workflow
  if (rule?.trigger.kind !== 'cron' || !task.schedule?.cron || rule.trigger.cron === task.schedule.cron) return rule
  return { ...rule, trigger: { ...rule.trigger, cron: task.schedule.cron } }
}

function stillCurrent(controller: BoardController, { task, enabled }: Change) {
  const live = controller.getSnapshot().tasks.find(item => item.id === task.id)
  if (enabled === undefined) return !live
  if (!live || live.title !== task.title || live.prompt !== task.prompt || !task.workflow) return false
  if (task.workflow.trigger.kind === 'cron' && !!live.schedule?.enabled !== enabled) return false
  const current = effectiveWorkflow(live)
  return current === task.workflow || JSON.stringify(current) === JSON.stringify(task.workflow)
}

async function sendChange({ task, enabled }: Change): Promise<Phase | undefined> {
  const id = 'task:' + task.id
  const remove = enabled === undefined
  if (id.length > 80) return 'unconfirmed'
  const response = await fetch('/api/dsh-desktop-compat/workflows/sync', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    signal: AbortSignal.timeout(12_000),
    body: JSON.stringify(remove ? { id, remove: true } : {
      id, title: task.title, prompt: task.prompt || task.title, workflow: task.workflow, enabled,
    }),
  })
  const result = await response.json()
  if (!response.ok || result?.ok !== true) {
    if (result?.error === 'workflow-limit') return 'limit'
    if (result?.error === 'workflow-save-failed') return 'storage'
    return 'unconfirmed'
  }
  const confirmed = remove ? typeof result.removed === 'boolean'
    : task.workflow?.trigger.kind === 'manual' ? result.synced === false
    : result.synced === true && result.id === id
  return confirmed ? undefined : 'unconfirmed'
}

// Outlive dialogs. Serialize only changes to the same rule, and never replay
// a failed activation in the background. Retrying does not create another task.
export function useWorkflowSync(controller: BoardController, refresh: () => void) {
  const [jobs, setJobs] = useState(() => new Map<string, Job>())
  const tails = useRef(new Map<string, Promise<void>>())
  function update(id: string, job?: Job) {
    setJobs(previous => {
      const next = new Map(previous)
      if (job) next.set(id, job)
      else next.delete(id)
      return next
    })
  }
  function submit(change: Change) {
    const id = change.task.id
    const previous = tails.current.get(id)
    update(id, { ...change, phase: 'pending' })
    const run = async (): Promise<Phase | undefined> => {
      if (previous) await previous
      if (!await controller.waitForPersistence()) return 'unsaved'
      if (!stillCurrent(controller, change)) return 'changed'
      return sendChange(change)
    }
    const job = run().catch(() => 'unconfirmed' as const).then(phase => {
      if (tails.current.get(id) !== job) return
      tails.current.delete(id)
      update(id, phase ? { ...change, phase } : undefined)
      refresh()
    })
    tails.current.set(id, job)
  }
  const sync = (task: TaskRecord, enabled?: boolean) => {
    const { id, title, prompt } = task
    submit({ task: { id, title, prompt, workflow: effectiveWorkflow(task) }, enabled })
  }
  const notice = ({ task, enabled, phase }: Job) => {
    const mayRetry = phase !== 'pending' && phase !== 'changed' && stillCurrent(controller, { task, enabled })
    const text = phase === 'pending' ? t('workflow.syncing')
      : phase === 'changed' || !mayRetry ? t('workflow.changed')
      : phase === 'unsaved' ? t('workflow.unsaved')
      : phase === 'limit' ? t('workflow.limit')
      : phase === 'storage' ? t('workflow.storage')
      : enabled === undefined ? t('workflow.removeFailed')
      : task.workflow?.trigger.kind === 'cron' ? t('workflow.scheduleSyncFailed') : t('workflow.syncFailed')
    return <div key={task.id} className={css.syncNotice} role={phase === 'pending' ? 'status' : 'alert'}>
      <span><strong dir="auto">{task.title}</strong> · {text}</span>
      {mayRetry && <button type="button" className={css.ghostButton}
        disabled={controller.getSnapshot().persistence !== 'saved'}
        onClick={() => submit({ task, enabled })}>{t('workflow.retrySync')}</button>}
      {phase !== 'pending' && <button type="button" className={css.ghostButton}
        onClick={() => update(task.id)}>{t('work.dismiss')}</button>}
    </div>
  }
  return { jobs, sync, notice, refresh }
}
