import { createContext, useContext, useEffect, useState, type Dispatch, type SetStateAction } from 'react'
import type { BoardController } from '../../core/controller.ts'
import type { TaskRecord } from '../../core/tasks.ts'
import { latestNext, type workspaceTaskNotes } from '../workspace-task-notes.ts'
import { t } from '../locales.ts'
import css from '../board.module.css'

export type TaskScopeValue = Pick<ReturnType<typeof workspaceTaskNotes>, 'canTake' | 'canRead' | 'subscribe'> & {
  connect?: () => { workspaceId: string } | undefined
}
export const TaskScope = createContext<TaskScopeValue | undefined>(undefined)

// Editors signal only whether they own work the user has not saved.
export const TaskEdits = createContext<Dispatch<SetStateAction<number>> | undefined>(undefined)
export function useTaskEdit(dirty: boolean) {
  const track = useContext(TaskEdits)
  useEffect(() => {
    if (!track || !dirty) return
    track(n => n + 1)
    return () => track(n => n - 1)
  }, [dirty, track])
}

const installed = () => document.documentElement.dataset.dshWhaleIslandReady === 'true'

export function useWhaleTask(controller: BoardController, task: TaskRecord, active: boolean, disabled: boolean) {
  const scope = useContext(TaskScope)
  const [visible, setVisible] = useState<TaskRecord>()
  useEffect(() => {
    if (!scope || !active) return
    const sync = () => setVisible(installed() && scope.canRead(task) ? task : undefined)
    const unsubscribe = scope.subscribe(sync)
    const observer = new MutationObserver(sync)
    observer.observe(document.documentElement, { attributeFilter: ['data-dsh-whale-island-ready'] })
    sync()
    return () => { unsubscribe(); observer.disconnect() }
  }, [scope, task, active])
  if (!scope || !active || visible !== task || !scope.canRead(task)) return
  function take() {
    if (disabled || !installed() || !scope?.canTake(task) || !controller.getSnapshot().boardOpen) return
    const event = new CustomEvent('dsh-whale-companion-task', { detail: { taskId: task.id }, cancelable: true })
    if (!window.dispatchEvent(event)) controller.closeBoard()
  }
  return {
    next: latestNext(task),
    action: scope.canTake(task) && <button type="button" data-dsh-whale-companion-task="" className={css.ghostButton}
      disabled={disabled} title={t('detail.whaleHint')} onClick={take}>{t('detail.whale')}</button>,
  }
}
