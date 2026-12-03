/**
 * Cross-half ownership contract for scheduled Task Board runs. This module is
 * deliberately browser-safe: the Host publishes it through a fixed loopback
 * status route and both halves apply the same task classifier. A Host can own
 * only the subset its runner explicitly declares executable; the browser owns
 * every other scheduled task.
 */

import type { Project } from './runs.ts'
import { isHostSchedulerIsolationMode, type HostSchedulerTaskOwnership } from './task-scheduler-contract.ts'
import type { TaskRecord } from './tasks.ts'

export {
  canHostSchedulerOwnTask,
  effectiveScheduledTaskIsolation,
  type HostSchedulerIsolationMode,
  type HostSchedulerTaskOwnership,
} from './task-scheduler-contract.ts'

export type HostSchedulerMode = 'host' | 'client-fallback'
export const MAX_HOST_SCHEDULER_OWNED_TASK_IDS = 1024

/** Public, non-sensitive coordination status. */
export interface HostSchedulerStatus {
  available: boolean
  mode: HostSchedulerMode
  provider: 'runtime-provider-host-job' | 'task-board-host' | 'unavailable'
  /** Present only for an active Host runner with task-scoped ownership. */
  taskOwnership?: HostSchedulerTaskOwnership
  /** Bounded, non-sensitive ids currently admitted to the Host half. */
  ownedTaskIds?: readonly string[]
  reason?: string
}

/** Whether a browser page can defer individual task admission to the Host. */
export function isHostSchedulerActive(status: HostSchedulerStatus | undefined): boolean {
  return status?.available === true
    && status.mode === 'host'
    && status.provider !== 'unavailable'
    && isHostSchedulerTaskOwnership(status.taskOwnership)
    && isHostSchedulerOwnedTaskIds(status.ownedTaskIds)
}

/** Runtime validator shared by the Host status route parser and browser. */
export function isHostSchedulerTaskOwnership(value: unknown): value is HostSchedulerTaskOwnership {
  if (typeof value !== 'object' || value === null) return false
  const row = value as Record<string, unknown>
  if (typeof row.requiresProject !== 'boolean' || typeof row.requiresPrompt !== 'boolean') return false
  if (row.supportsPersonalRoutines !== undefined && typeof row.supportsPersonalRoutines !== 'boolean') return false
  if (!Array.isArray(row.supportedIsolationModes) || row.supportedIsolationModes.length === 0) return false
  return row.supportedIsolationModes.every(isHostSchedulerIsolationMode)
}

/** Runtime validator for the bounded per-task ownership snapshot. */
export function isHostSchedulerOwnedTaskIds(value: unknown): value is readonly string[] {
  return Array.isArray(value)
    && value.length <= MAX_HOST_SCHEDULER_OWNED_TASK_IDS
    && value.every(id => typeof id === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u.test(id))
}

/** Resolve a task's Project from the same ledger snapshot used for admission. */
export function scheduledTaskProject(
  task: Pick<TaskRecord, 'projectId'>,
  projects: readonly Project[],
): Project | undefined {
  return task.projectId === undefined ? undefined : projects.find(project => project.id === task.projectId)
}

/** Whether this exact task belongs to a currently active Host scheduler. */
export function isTaskOwnedByHostScheduler(
  status: HostSchedulerStatus | undefined,
  task: Pick<TaskRecord, 'id'>,
): boolean {
  if (!isHostSchedulerActive(status)) return false
  // The Host produces this exact id set from `canHostSchedulerOwnTask` plus
  // its live runner preflight. Browser state may lag an SSE frame, so the
  // published admission set (rather than a local Project lookup) is the safe
  // tie-breaker that keeps both halves from dispatching one task.
  return status?.ownedTaskIds?.includes(task.id) === true
}
