import { ledgerDocumentV3Hash, parseLedgerDocumentV3, type TaskLedgerDocumentV3 } from '../core/store-v3.ts'
import type { RunFeedbackChange } from '../core/run-feedback.ts'
import { isGrowthReportWindow } from '../core/growth-report.ts'
import type { TaskReviewModeChange } from '../core/task-review-stats.ts'
import type { SkillCandidateRequest } from '../core/skill-candidates.ts'
import type { SkillAutomationCommand } from '../core/skill-automation.ts'
import type { SkillOptimizationCommand } from '../core/skill-optimization.ts'
import type { SkillEvaluationCommand } from '../core/skill-evaluation.ts'
import type { SkillReleaseCommand } from '../core/skill-releases.ts'
import type { TaskRunModelRequest, TaskRunModelResult } from '../core/task-run-model-meter.ts'
import { openPrivateSqlite, transaction } from './private-sqlite.ts'
import type { RunFeedbackSource } from './run-feedback-source.ts'
import { openRunFeedbackSqlite } from './run-feedback-sqlite.ts'
import { openScheduledGrowthSqlite, type ScheduledGrowthReceipt, type TaskBoardGrowthData } from './scheduled-growth-sqlite.ts'
import type { AcceptedTaskRunModelCostProof, TaskRunModelAnchor } from './task-run-model-cost-source.ts'
import { openTaskRunModelCostSqlite } from './task-run-model-cost-sqlite.ts'
import { openSkillAutomationSqlite } from './skill-automation-sqlite.ts'
import { openSkillOptimizationSqlite, type SkillOptimizationLedger } from './skill-optimization-sqlite.ts'
import { openSkillCandidatesSqlite } from './skill-candidates-sqlite.ts'
import { openSkillEvaluationsSqlite, type RoutineModelBudgetCommand } from './skill-evaluation-sqlite.ts'
import { openSkillOpportunitiesSqlite, type ReadSkillDistillation } from './skill-opportunities-sqlite.ts'
import { openSkillReleasesSqlite } from './skill-releases-sqlite.ts'

export function openSqliteEndpoint({ path }: { path: string }) {
  const db = openPrivateSqlite(path)
  try {
    const features = transaction(db, () => {
      const current = Number(db.prepare('PRAGMA user_version').get()?.user_version)
      if (current !== 0 && current !== 1) throw new Error('Unsupported task ledger database')
      if (current === 0) db.exec(`
        CREATE TABLE ledger (id INTEGER PRIMARY KEY CHECK (id = 1), revision INTEGER NOT NULL, fields TEXT NOT NULL) STRICT;
        CREATE TABLE ledger_rows (
          kind TEXT NOT NULL, row_key TEXT NOT NULL, position INTEGER NOT NULL, payload TEXT NOT NULL,
          PRIMARY KEY (kind, row_key)
        ) WITHOUT ROWID, STRICT;
        CREATE INDEX ledger_order ON ledger_rows(kind, position);
        PRAGMA user_version = 1;
      `)
      const feedback = openRunFeedbackSqlite(db)
      const skillOptimization = openSkillOptimizationSqlite(db)
      const skillCandidates = openSkillCandidatesSqlite(db, feedback.review, skillOptimization)
      const findSkillOpportunity = openSkillOpportunitiesSqlite(db)
      const readDistillation: ReadSkillDistillation = (principal, taskId, revision, now) =>
        feedback.review.distillation(principal, taskId, revision, now, findSkillOpportunity)
      return { feedback, modelCosts: openTaskRunModelCostSqlite(db), scheduledGrowth: openScheduledGrowthSqlite(db), skillCandidates,
        ...openSkillEvaluationsSqlite(db, skillOptimization), skillOptimization,
        skillReleases: openSkillReleasesSqlite(db, skillOptimization), findSkillOpportunity, readDistillation,
        skillAutomation: openSkillAutomationSqlite(db, readDistillation) }
    })
    return makeLedgerEndpoint(db, features)
  } catch (error) { db.close(); throw error }
}

function makeLedgerEndpoint(
  db: ReturnType<typeof openPrivateSqlite>,
  { feedback, modelCosts, scheduledGrowth, skillCandidates, skillEvaluations, routineModelBudget, skillReleases, findSkillOpportunity, readDistillation,
    skillAutomation, skillOptimization, canReserveEvaluation, skillEvaluationGrowthReport }: {
    feedback: ReturnType<typeof openRunFeedbackSqlite>
    modelCosts: ReturnType<typeof openTaskRunModelCostSqlite>
    scheduledGrowth: ReturnType<typeof openScheduledGrowthSqlite>
    skillCandidates: ReturnType<typeof openSkillCandidatesSqlite>
    skillReleases: ReturnType<typeof openSkillReleasesSqlite>
    findSkillOpportunity: ReturnType<typeof openSkillOpportunitiesSqlite>
    readDistillation: ReadSkillDistillation
    skillAutomation: ReturnType<typeof openSkillAutomationSqlite>
    skillOptimization: SkillOptimizationLedger
  } & ReturnType<typeof openSkillEvaluationsSqlite>,
) {
  const readMetadata = db.prepare('SELECT revision, fields FROM ledger WHERE id = 1')
  const ordered = db.prepare('SELECT payload FROM ledger_rows WHERE kind = ? ORDER BY position')
  const rowKeys = db.prepare('SELECT row_key FROM ledger_rows WHERE kind = ?')
  const deleteRow = db.prepare('DELETE FROM ledger_rows WHERE kind = ? AND row_key = ?')
  const put = db.prepare(`
    INSERT INTO ledger_rows (kind, row_key, position, payload) VALUES (?, ?, ?, ?)
    ON CONFLICT(kind, row_key) DO UPDATE SET position = excluded.position, payload = excluded.payload
    WHERE position <> excluded.position OR payload <> excluded.payload
  `)

  function read(): TaskLedgerDocumentV3 | undefined {
    const meta = readMetadata.get()
    if (!meta) return undefined
    const values = (kind: string) => ordered.all(kind).map(row => JSON.parse(String(row.payload)) as unknown)
    const document = parseLedgerDocumentV3(JSON.stringify({
      ...JSON.parse(String(meta.fields)), revision: Number(meta.revision),
      projects: values('projects'), tasks: values('tasks'), evidences: values('evidences'),
    }))
    if (!document) throw new Error('Invalid task ledger database')
    return document
  }

  function syncRows<T>(kind: string, values: T[], keyFor: (value: T) => string, changed?: Set<string>): void {
    const known = new Set(rowKeys.all(kind).map(row => String(row.row_key)))
    const occurrences = new Map<string, number>()
    values.forEach((value, position) => {
      const id = keyFor(value)
      const occurrence = occurrences.get(id) ?? 0
      occurrences.set(id, occurrence + 1)
      // Old ledgers can contain duplicate raw IDs. Preserve them as distinct records.
      const key = JSON.stringify([id, occurrence])
      const { changes } = put.run(kind, key, position, JSON.stringify(value))
      if (changes !== 0) changed?.add(id)
      known.delete(key)
    })
    for (const obsolete of known) {
      deleteRow.run(kind, obsolete)
      changed?.add((JSON.parse(obsolete) as [string, number])[0])
    }
  }

  return {
    dispatch(operation: string, args: readonly unknown[]) {
      if (operation === 'growth-report') {
        const [principal, window, includeScheduledRuns] = args
        if (typeof principal !== 'string' || principal === '' || !isGrowthReportWindow(window)) return undefined
        db.exec('BEGIN')
        try {
          const report: TaskBoardGrowthData = {}
          if (feedback.review.allowsGrowthReport(principal)) {
            const tasks = feedback.review.growthReport(principal, window)
            if (tasks !== undefined) report.tasks = tasks
            const trends = new Map(feedback.review.growthTrends(principal, window).map(point => [point.day, point]))
            const { dailyReuse, ...skills } = skillReleases.growthReport(principal, window)
            for (const { day, count } of dailyReuse) {
              const point = trends.get(day) ?? { day, accepted: 0, needsWork: 0, confirmedMemories: 0, skillReused: 0 }
              trends.set(day, { ...point, skillReused: count })
            }
            if (trends.size > 0) report.trends = [...trends.values()].sort((left, right) => left.day.localeCompare(right.day))
            const { evaluation, failed } = skillEvaluationGrowthReport(principal, window)
            skills.failed += failed + skillOptimization.growthReportFailures(principal, window)
            if (skills.reused + skills.verified + skills.failed + skills.rolledBack > 0) report.skills = skills
            if (evaluation !== undefined) report.evaluation = evaluation
            if (includeScheduledRuns === true) report.scheduledRuns = scheduledGrowth.read(principal, window)
          }
          db.exec('COMMIT')
          return report
        } catch (error) { db.exec('ROLLBACK'); throw error }
      }
      if (operation === 'skill-candidates') {
        const [principal, now, request] = args as [string, number, SkillCandidateRequest]
        return skillCandidates(principal, now, request, readDistillation)
      }
      if (operation === 'skill-automation') {
        const [principal, now, command] = args as [string, number, SkillAutomationCommand]
        return skillAutomation(principal, now, command)
      }
      if (operation === 'skill-distillation-evidence') {
        const [principal, taskId, revision, now] = args as Parameters<ReadSkillDistillation>
        db.exec('BEGIN')
        try {
          const evidence = readDistillation(principal, taskId, revision, now)
          db.exec('COMMIT')
          return evidence
        } catch (error) { db.exec('ROLLBACK'); throw error }
      }
      if (operation === 'skill-optimization') {
        const [principal, now, command] = args as [string, number, SkillOptimizationCommand]
        return skillOptimization.execute(principal, now, command, canReserveEvaluation)
      }
      if (operation === 'skill-evaluations') {
        const [principal, now, command] = args as [string, number, SkillEvaluationCommand]
        return skillEvaluations(principal, now, command)
      }
      if (operation === 'routine-model-budget') {
        const [principal, now, command] = args as [string, number, RoutineModelBudgetCommand]
        return routineModelBudget(principal, now, command)
      }
      if (operation === 'skill-releases') {
        const [principal, now, command] = args as [string, number, SkillReleaseCommand]
        return skillReleases(principal, now, command)
      }
      if (operation === 'task-review-stats') {
        const [principalId, now, change, includeSkillOpportunities] = args as [string, number, TaskReviewModeChange | undefined, boolean?]
        return feedback.review.resolve(principalId, now, change, includeSkillOpportunities ? findSkillOpportunity : undefined)
      }
      if (operation === 'task-review-recap-due') {
        const [principalId, now] = args as [string, number]
        return feedback.review.dueRevision(principalId, now)
      }
      if (operation === 'task-review-recap') {
        const [principalId, now, revision] = args as [string, number, number]
        return feedback.review.recap(principalId, now, revision)
      }
      if (operation === 'delivery-checklist') {
        return feedback.checklist(...args as Parameters<typeof feedback.checklist>)
      }
      if (operation === 'forget-delivery-checks') {
        return feedback.forgetChecklist(...args as Parameters<typeof feedback.forgetChecklist>)
      }
      if (operation === 'run-feedback') {
        const [source, principalId, change, now] = args as [RunFeedbackSource, string, RunFeedbackChange | undefined, number]
        return feedback.resolve(source, principalId, change, now, skillReleases.linkReview)
      }
      if (operation === 'task-run-model-admit') {
        const [anchor, request] = args as [TaskRunModelAnchor, TaskRunModelRequest]
        return modelCosts.admit(anchor, request)
      }
      if (operation === 'task-run-model-settle') {
        const [anchor, result] = args as [TaskRunModelAnchor, TaskRunModelResult]
        return modelCosts.settle(anchor, result)
      }
      if (operation === 'accepted-task-run-model-cost') {
        const [source, owner, proof, now] = args as [RunFeedbackSource, string, AcceptedTaskRunModelCostProof, number]
        db.exec('BEGIN')
        try {
          const review = feedback.resolve(source, owner, undefined, now)
          const receipt = review.status === 'ok' ? review.receipt : undefined
          const cost = receipt?.decision === 'accepted' && receipt.revision === proof.revision &&
            receipt.sourceVersion === proof.sourceVersion ? modelCosts.read(source, owner) : undefined
          db.exec('COMMIT')
          return cost
        } catch (error) { db.exec('ROLLBACK'); throw error }
      }
      if (operation === 'revision') {
        const current = readMetadata.get()
        return current && Number(current.revision)
      }
      if (operation === 'load') {
        db.exec('BEGIN')
        try {
          const document = read()
          db.exec('COMMIT')
          return document
        } catch (error) { db.exec('ROLLBACK'); throw error }
      }
      if (operation !== 'publish') throw new Error('Invalid task ledger operation')
      const [expected, input, growthReceipts] = args as [
        expected: number | undefined, input: TaskLedgerDocumentV3, growthReceipts?: readonly ScheduledGrowthReceipt[],
      ]
      return transaction(db, () => {
        const current = readMetadata.get()
        const actual = current && Number(current.revision)
        if (actual !== expected) throw Object.assign(new Error('Task ledger revision changed'), { code: 'task-ledger-conflict' })
        const { projects, tasks, evidences, revision, ...fields } = input
        syncRows('projects', projects, row => row.id)
        const changedTasks = new Set<string>()
        syncRows('tasks', tasks, row => row.id, changedTasks)
        syncRows('evidences', evidences, row => row.evidenceId)
        db.prepare('INSERT OR REPLACE INTO ledger VALUES (1, ?, ?)').run(revision, JSON.stringify(fields))
        const verified = read()
        if (!verified || ledgerDocumentV3Hash(verified) !== ledgerDocumentV3Hash(input)) {
          throw new Error('Task ledger database verification failed')
        }
        for (const taskId of changedTasks) {
          feedback.prune(taskId)
          modelCosts.prune(taskId)
          scheduledGrowth.prune(taskId)
        }
        if (growthReceipts?.length) scheduledGrowth.record(growthReceipts, verified.updatedAt)
      })
    },
    close() { db.close() },
  }
}
