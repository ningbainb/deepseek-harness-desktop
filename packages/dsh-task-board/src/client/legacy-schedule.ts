import type { BoardController } from '../core/controller.ts'
import type { SchedulerDeps } from '../core/scheduler.ts'
import { normalizeTaskRecord, type TaskStore } from '../core/store.ts'
import { browserClaimForSlot } from '../core/tasks.ts'

/** Only for V2/local ledgers, which replace the document without a revision check. */
export function legacyScheduledRun(
  controller: Pick<BoardController, 'getSnapshot' | 'waitForPersistence' | 'runTask'>,
  store: Pick<TaskStore, 'load' | 'loadChecked' | 'subscribeExternal'>,
): SchedulerDeps['runTask'] {
  return async (id, canStart) => {
    const task = controller.getSnapshot().tasks.find(row => row.id === id)
    const due = task?.schedule?.nextRunAt
    if (!canStart || !task?.schedule?.enabled || due === undefined || task.personalRoutineOwner !== undefined
      || (!task.pinnedWorkspace && !store.subscribeExternal)) return controller.runTask(id, canStart)
    if (!canStart() || !await controller.waitForPersistence()) return false

    const admit = async () => {
      if (!canStart()) return false
      // Read without loading the result into the controller. A local edit may
      // begin during this await, and a competing tab may already own the slot.
      const saved = await (store.loadChecked ? store.loadChecked() : store.load())
      const snapshot = controller.getSnapshot()
      const latest = saved.find(row => row.id === id)
      if (!canStart() || snapshot.persistence !== 'saved' || !latest || latest.status === 'running'
        || latest.personalRoutineOwner !== undefined || latest.pinnedWorkspace !== task.pinnedWorkspace
        || !latest.schedule?.enabled || latest.schedule.nextRunAt !== due
        || browserClaimForSlot(latest, due)) return false

      // These stores write all rows. Do not overwrite unrelated edits while
      // waiting for the existing storage/SSE subscription to catch up.
      if (saved.length !== snapshot.tasks.length || saved.some((row, index) =>
        JSON.stringify(normalizeTaskRecord(row)) !== JSON.stringify(normalizeTaskRecord(snapshot.tasks[index])))) return false
      return controller.runTask(id, canStart)
    }

    try {
      const locks = globalThis.navigator?.locks
      if (!locks) return await admit()
      // One lock for the ledger: simultaneous starts of two different tasks
      // would otherwise overwrite each other's claims in whole-document saves.
      // Do not queue a late launch behind another page.
      return await locks.request('dsh-task-board:legacy-schedule',
        { mode: 'exclusive', ifAvailable: true }, lock => lock ? admit() : false)
    } catch {
      // A failed read or unavailable lock leaves this slot pending.
      return false
    }
  }
}
