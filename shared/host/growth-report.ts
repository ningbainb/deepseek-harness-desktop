export const GROWTH_REPORT_PATH = '/api/dsh-task-board/v3/growth-report'
export const GROWTH_REPORT_MEMORY_SERVICE = 'dshMemoryGrowthReport'

export type GrowthReportPeriod = 'day' | 'week'

export interface GrowthReportWindow {
  period: GrowthReportPeriod
  startAt: number
  asOf: number
}

export function isGrowthReportPeriod(value: unknown): value is GrowthReportPeriod {
  return value === 'day' || value === 'week'
}

export function growthReportWindow(period: GrowthReportPeriod, asOf: number): GrowthReportWindow {
  const start = new Date(asOf)
  start.setUTCHours(0, 0, 0, 0)
  if (period === 'week') start.setUTCDate(start.getUTCDate() - ((start.getUTCDay() + 6) % 7))
  return { period, startAt: start.getTime(), asOf }
}

export function isGrowthReportWindow(value: unknown): value is GrowthReportWindow {
  if (typeof value !== 'object' || value === null) return false
  const { period, startAt, asOf } = value as Partial<GrowthReportWindow>
  return isGrowthReportPeriod(period) && typeof asOf === 'number' && Number.isSafeInteger(asOf) && asOf >= 0
    && Number.isFinite(new Date(asOf).getTime()) && startAt === growthReportWindow(period, asOf).startAt
}

export interface MemoryGrowthReport {
  decisions?: { confirmed: number; dismissed: number }
  conversation?: { corrections: number; memoryRequests: number }
}

export interface GrowthReportSnapshot<T> {
  report: T
  isCurrent: () => boolean
}

export type GrowthReportMemorySource = (
  principalId: string,
  window: GrowthReportWindow,
) => Promise<GrowthReportSnapshot<MemoryGrowthReport> | undefined>

export interface GrowthReportSkillChange {
  name: string
  kind: 'stable' | 'rollback' | 'paused'
  version: number
  restoredVersion?: number
  occurredAt: number
}

export interface TaskBoardGrowthReport {
  tasks?: {
    accepted: number
    needsWork: number
    firstAccepted: number
    firstReviewed: number
    acceptedDuration?: { medianMs: number; samples: number }
  }
  skills?: {
    reused: number
    verified: number
    failed: number
    rolledBack: number
    changes?: GrowthReportSkillChange[]
  }
  evaluation?: {
    requests: number
    meteredRequests: number
    inputTokens?: number
    outputTokens?: number
    totalTokens?: number
  }
}

export interface GrowthReport extends TaskBoardGrowthReport {
  window: GrowthReportWindow
  memory?: MemoryGrowthReport
  automation?: { succeeded: number; failed: number }
  unavailable?: ('memory' | 'taskBoard')[]
}
