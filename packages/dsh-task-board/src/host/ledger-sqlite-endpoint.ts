import { ledgerDocumentV3Hash, parseLedgerDocumentV3, type TaskLedgerDocumentV3 } from '../core/store-v3.ts'
import { taskForStorage } from '../core/store.ts'
import type { TaskRecord } from '../core/tasks.ts'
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
      // 7.1 rewrites known fields via UPSERT. Deletions must still erase the
      // private extension, including deletions performed by that older writer.
      db.exec(`
        CREATE TABLE IF NOT EXISTS task_work_state_v1 (
          row_key TEXT PRIMARY KEY, created_at REAL NOT NULL, workspace_id TEXT, journal TEXT
        ) WITHOUT ROWID, STRICT;
        CREATE TRIGGER IF NOT EXISTS task_work_delete_v1 AFTER DELETE ON ledger_rows WHEN OLD.kind = 'tasks'
        BEGIN DELETE FROM task_work_state_v1 WHERE row_key = OLD.row_key; END;
        CREATE TRIGGER IF NOT EXISTS task_work_replace_v1 AFTER UPDATE OF payload ON ledger_rows
        WHEN OLD.kind = 'tasks' AND json_extract(OLD.payload, '$.createdAt') IS NOT json_extract(NEW.payload, '$.createdAt')
        BEGIN DELETE FROM task_work_state_v1 WHERE row_key = OLD.row_key; END;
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
  const workRows = db.prepare(`SELECT r.payload, w.workspace_id, w.journal, w.created_at FROM ledger_rows r
    LEFT JOIN task_work_state_v1 w ON w.row_key = r.row_key WHERE r.kind = 'tasks' ORDER BY r.position`)
  const saveWork = db.prepare(`INSERT INTO task_work_state_v1 VALUES (?, ?, ?, ?)
    ON CONFLICT(row_key) DO UPDATE SET workspace_id = excluded.workspace_id, journal = excluded.journal, created_at = excluded.created_at
    WHERE workspace_id IS NOT excluded.workspace_id OR journal IS NOT excluded.journal OR created_at <> excluded.created_at`)
  const clearWork = db.prepare('DELETE FROM task_work_state_v1 WHERE row_key = ?')
  const workKeys = db.prepare('SELECT row_key FROM task_work_state_v1')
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
    const tasks = workRows.all().map(row => {
      const task = JSON.parse(String(row.payload)) as TaskRecord
      if (task.createdAt !== row.created_at) return task
      if (typeof row.journal === 'string') task.journal = JSON.parse(row.journal)
      if (!task.pinnedWorkspace && typeof row.workspace_id === 'string') {
        // A legacy rewrite lost the binding. Never inherit its enabled bit,
        // or replace a later run's different destination with the old one.
        const latest = task.executions.at(-1)?.workspaceId
        if ((!latest || latest === row.workspace_id) && !task.projectId && !task.personalRoutineOwner) {
          task.pinnedWorkspace = row.workspace_id
        }
        if (task.schedule) {
          task.schedule.enabled = false
          Reflect.deleteProperty(task.schedule, 'workspaceActivation')
        }
      }
      return task
    })
    const document = parseLedgerDocumentV3(JSON.stringify({
      ...JSON.parse(String(meta.fields)), revision: Number(meta.revision),
      projects: values('projects'), tasks, evidences: values('evidences'),
    }))
    if (!document) throw new Error('Invalid task ledger database')
    return document
  }

  function syncRows<T>(kind: string, values: T[], keyFor: (value: T) => string, changed?: Set<string>): void {
    const known = new Set(rowKeys.all(kind).map(row => String(row.row_key)))
    const previousWork = kind === 'tasks' ? new Set(workKeys.all().map(row => String(row.row_key))) : undefined
    const occurrences = new Map<string, number>()
    values.forEach((value, position) => {
      const id = keyFor(value)
      const occurrence = occurrences.get(id) ?? 0
      occurrences.set(id, occurrence + 1)
      // Old ledgers can contain duplicate raw IDs. Preserve them as distinct records.
      const key = JSON.stringify([id, occurrence])
      const task = kind === 'tasks' ? value as TaskRecord : undefined
      const stored = task ? taskForStorage(task.journal ? { ...task, journal: undefined } : task) : value
      const { changes } = put.run(kind, key, position, JSON.stringify(stored))
      if (task) {
        if (task.journal || task.pinnedWorkspace) {
          saveWork.run(key, task.createdAt, task.pinnedWorkspace ?? null, task.journal ? JSON.stringify(task.journal) : null)
        } else if (previousWork?.has(key)) clearWork.run(key)
      }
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
