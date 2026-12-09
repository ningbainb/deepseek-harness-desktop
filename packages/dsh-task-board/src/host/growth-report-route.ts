import {
  GROWTH_REPORT_PATH, growthReportWindow, isGrowthReportPeriod,
  type GrowthReport, type GrowthReportMemorySource, type GrowthReportWindow,
} from '../core/growth-report.ts'
import { writeJson } from './private-json-response.ts'
import { isTrustedReviewRequest } from './run-feedback-route.ts'
import type { TaskBoardGrowthSnapshot } from './v3-file-store.ts'
import type { WebRoute } from './v3-routes.ts'

type DesktopOwner = () => string | undefined

export function makeTaskBoardGrowthReportRoute(
  readTasks: (owner: DesktopOwner, window: GrowthReportWindow) => Promise<TaskBoardGrowthSnapshot | undefined>,
  owner: DesktopOwner,
  readMemory: () => GrowthReportMemorySource | undefined,
): WebRoute {
  return {
    kind: 'exact', path: GROWTH_REPORT_PATH,
    async handler(request, response, peer) {
      if (peer?.principal.kind !== 'owner' || !isTrustedReviewRequest(request)) {
        return writeJson(response, 403, { code: 'forbidden' })
      }
      const principal = owner()
      if (principal === undefined) return writeJson(response, 403, { code: 'forbidden' })
      if (request.method !== 'GET') return writeJson(response, 405, { code: 'method-not-allowed' })
      const query = new URL(request.url ?? '/', 'http://127.0.0.1').searchParams
      const periods = query.getAll('period')
      const [period] = periods
      if (periods.length !== 1 || !isGrowthReportPeriod(period)) {
        return writeJson(response, 400, { code: 'invalid-growth-report-period' })
      }

      const window = growthReportWindow(period, Date.now())
      const sameOwner = () => owner() === principal ? principal : undefined
      const [tasks, memory] = await Promise.allSettled([
        readTasks(sameOwner, window),
        Promise.resolve().then(() => readMemory()?.(principal, window)),
      ])
      if (response.destroyed) return
      if (sameOwner() === undefined) return writeJson(response, 403, { code: 'forbidden' })

      const report: GrowthReport = { window }
      const unavailable: NonNullable<GrowthReport['unavailable']> = []
      if (tasks.status === 'rejected') unavailable.push('taskBoard')
      else if (tasks.value?.isCurrent()) {
        report.tasks = tasks.value.report.tasks
        report.skills = tasks.value.report.skills
        report.evaluation = tasks.value.report.evaluation
        report.automation = tasks.value.readAutomation?.()
        if (tasks.value.report.trends && tasks.value.report.trends.length > 0) {
          report.trends = tasks.value.report.trends
        }
      }
      const trendByDay = new Map((report.trends ?? []).map(point => [point.day, point]))
      if (memory.status === 'rejected') unavailable.push('memory')
      else if (memory.value?.isCurrent()) {
        const { decisions, conversation, dailyConfirmed } = memory.value.report
        report.memory = { decisions, conversation }
        for (const { day, count } of dailyConfirmed ?? []) {
          const point = trendByDay.get(day) ?? { day, accepted: 0, needsWork: 0, confirmedMemories: 0, skillReused: 0 }
          trendByDay.set(day, { ...point, confirmedMemories: count })
        }
      }
      if (trendByDay.size > 0) {
        report.trends = [...trendByDay.values()].sort((a, b) => a.day.localeCompare(b.day)).slice(-31)
      }
      const failures: NonNullable<GrowthReport['failureAttribution']> = []
      if ((report.tasks?.needsWork ?? 0) > 0) failures.push({ category: 'task-needs-work', count: report.tasks!.needsWork })
      if ((report.automation?.failed ?? 0) > 0) failures.push({ category: 'automation-failed', count: report.automation!.failed })
      if ((report.skills?.failed ?? 0) > 0) failures.push({ category: 'skill-eval-failed', count: report.skills!.failed })
      if ((report.skills?.rolledBack ?? 0) > 0) failures.push({ category: 'skill-rollback', count: report.skills!.rolledBack })
      if (failures.length > 0) report.failureAttribution = failures
      if (unavailable.length > 0) report.unavailable = unavailable
      return writeJson(response, 200, report)
    },
  }
}
