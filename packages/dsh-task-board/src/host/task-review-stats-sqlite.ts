import type { DatabaseSync, SQLOutputValue } from 'node:sqlite'
import type { GrowthReportTrendPoint, GrowthReportWindow, TaskBoardGrowthReport } from '../core/growth-report.ts'
import type { RunFeedbackDecision, RunFeedbackReceipt } from '../core/run-feedback.ts'
import type { TaskRecord } from '../core/tasks.ts'
import { createHash } from 'node:crypto'
import { taskExecutionPrompt } from '../core/tasks.ts'
import { inferRhythm, matchesDay, promptDay, type WorkRhythm } from '../core/work-rhythm.ts'
import {
  EMPTY_TASK_REVIEW_STATS, MAX_REPEATED_TASK_REVIEWS, isTaskReviewMode, type RepeatedTaskReview,
  type TaskReviewModeChange, type TaskReviewStats, type TaskReviewStatsResult,
} from '../core/task-review-stats.ts'
import { transaction } from './private-sqlite.ts'
import { resolveRunFeedbackSource, type RunFeedbackSource } from './run-feedback-source.ts'
import { selectDistillationEvidence, type openSkillOpportunitiesSqlite, type SkillDistillationEvidence,
  type VerifiedTaskReview } from './skill-opportunities-sqlite.ts'

const MAX_RETAINED_REVIEWS = 128
const DAY_MS = 86_400_000

/** Group equivalent work across separate task cards without persisting prompts or a new index. */
export function discoverWorkRhythms(
  entries: Iterable<{ tasks: readonly TaskRecord[]; reviews: VerifiedTaskReview[] }>, now: number,
): WorkRhythm[] {
  const groups = new Map<string, { task: TaskRecord; starts: number[]; blocked: boolean; dated: boolean }>()
  for (const { tasks, reviews } of entries) {
    const task = tasks[0]
    if (tasks.length !== 1 || !task || task.personalRoutineOwner !== undefined || task.projectId !== undefined
      || task.isolationMode === 'git-worktree') continue
    const last = task.executions.at(-1)
    if (!last?.workspaceId || last.workspaceId === 'legacy' || last.workspaceId === 'shared' || !last.promptDigest) continue
    const text = taskExecutionPrompt(task)
    const digest = createHash('sha256').update(text).digest('hex')
    if (digest !== last.promptDigest && !task.scheduleUsesRunDate) continue
    const slot = promptDay(text)
    const dated = !!(slot && (task.scheduleUsesRunDate || matchesDay(slot, last.startedAt)))
    const key = slot && dated ? JSON.stringify([last.workspaceId, slot.iso, slot.before, slot.after]) : JSON.stringify([last.workspaceId, digest])
    const group = groups.get(key) ?? { task, starts: [], blocked: false, dated }
    groups.set(key, group)
    if (task.schedule || task.workflow || task.status !== 'done' || last.result !== 'succeeded'
      || !reviews.some(r => r.source.executionId === last.id && r.decision === 'accepted')) group.blocked = true
    if (last.startedAt > group.task.executions.at(-1)!.startedAt) group.task = task
    for (const { source, decision } of reviews) {
      if (source.workspaceId !== last.workspaceId || source.promptDigest !== digest) continue
      if (decision !== 'accepted') group.blocked = true
      else if (!dated || (slot && matchesDay(slot, source.startedAt))) group.starts.push(source.startedAt)
    }
  }
  return [...groups.values()].flatMap(({ task, blocked, starts, dated }) => {
    const rhythm = !blocked && inferRhythm(task.id, starts, now)
    if (!rhythm) return []
    if (dated) rhythm.useRunDate = true
    return rhythm
  })
    .sort((a, b) => b.days - a.days || a.taskId.localeCompare(b.taskId)).slice(0, 3)
}
export const TASK_REVIEW_RETENTION_MS = 30 * DAY_MS

const RECEIPT_JOIN = `
  f.task_id = s.task_id AND f.execution_id = s.execution_id AND f.principal_id = s.principal_id
    AND f.source_version = s.source_version AND f.revision = s.feedback_revision
`
// A retained legacy reference at revision 1 also proves the initial review.
const FIRST_DECISION = "coalesce(s.first_decision, CASE WHEN f.revision = 1 THEN f.decision END)"
const FIRST_REVIEWED_AT = 'coalesce(s.first_reviewed_at, s.reviewed_at)'

export interface FirstReview {
  decision: Exclude<RunFeedbackDecision, null>
  reviewedAt: number
}

function summarizeDuration(durations: number[]): TaskReviewStats['acceptedDuration'] {
  durations.sort((left, right) => left - right)
  const lower = durations[Math.floor((durations.length - 1) / 2)]
  const upper = durations[Math.floor(durations.length / 2)]
  return lower === undefined || upper === undefined ? undefined
    : { medianMs: lower + Math.round((upper - lower) / 2), samples: durations.length }
}

export function openTaskReviewStats(db: DatabaseSync, readTasks: (taskId: string) => readonly TaskRecord[]) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS task_review_mode_v1 (
      principal_id TEXT PRIMARY KEY, mode TEXT NOT NULL CHECK (mode IN ('off', 'active', 'paused')),
      revision INTEGER NOT NULL CHECK (revision > 0)
    ) WITHOUT ROWID, STRICT;
    CREATE TABLE IF NOT EXISTS task_review_sources_v1 (
      sequence INTEGER PRIMARY KEY AUTOINCREMENT, principal_id TEXT NOT NULL, task_id TEXT NOT NULL,
      execution_id TEXT NOT NULL, source_version TEXT NOT NULL,
      feedback_revision INTEGER NOT NULL, reviewed_at INTEGER NOT NULL,
      first_decision TEXT CHECK (first_decision IN ('accepted', 'needs-work')), first_reviewed_at INTEGER,
      UNIQUE (principal_id, task_id, execution_id),
      FOREIGN KEY (task_id, execution_id, principal_id)
        REFERENCES task_run_feedback(task_id, execution_id, principal_id) ON DELETE CASCADE
    ) STRICT;
    CREATE INDEX IF NOT EXISTS task_review_sources_order ON task_review_sources_v1(principal_id, sequence);
    CREATE TABLE IF NOT EXISTS task_review_recap_v1 (
      principal_id TEXT PRIMARY KEY, after_sequence INTEGER NOT NULL, through_sequence INTEGER NOT NULL,
      completed_at INTEGER NOT NULL, CHECK (through_sequence > after_sequence)
    ) WITHOUT ROWID, STRICT;
    CREATE TRIGGER IF NOT EXISTS task_review_recap_revoked
    AFTER INSERT ON task_review_mode_v1 WHEN NEW.mode = 'off'
    BEGIN
      DELETE FROM task_review_recap_v1 WHERE principal_id = NEW.principal_id;
    END;
  `)
  const columns = new Set(db.prepare('PRAGMA table_info(task_review_sources_v1)').all().map(row => row.name))
  if (!columns.has('first_decision')) {
    db.exec("ALTER TABLE task_review_sources_v1 ADD COLUMN first_decision TEXT CHECK (first_decision IN ('accepted', 'needs-work'))")
  }
  if (!columns.has('first_reviewed_at')) db.exec('ALTER TABLE task_review_sources_v1 ADD COLUMN first_reviewed_at INTEGER')

  const readStats = db.prepare(`
    SELECT m.mode, m.revision, count(*) FILTER (WHERE f.decision = 'accepted') AS accepted,
      count(*) FILTER (WHERE f.decision = 'needs-work') AS needs_work,
      count(*) FILTER (WHERE f.decision = 'accepted' AND ${FIRST_DECISION} = 'needs-work'
        AND ${FIRST_REVIEWED_AT} BETWEEN $since AND $now) AS reassessed,
      count(*) FILTER (WHERE f.decision IS NOT NULL AND ${FIRST_DECISION} = 'accepted'
        AND ${FIRST_REVIEWED_AT} BETWEEN $since AND $now) AS first_accepted,
      count(*) FILTER (WHERE f.decision IS NOT NULL AND ${FIRST_DECISION} = 'needs-work'
        AND ${FIRST_REVIEWED_AT} BETWEEN $since AND $now) AS first_needs_work
    FROM task_review_mode_v1 m LEFT JOIN task_review_sources_v1 s
      ON s.principal_id = m.principal_id AND m.mode <> 'off' AND s.reviewed_at BETWEEN $since AND $now
    LEFT JOIN task_run_feedback f ON ${RECEIPT_JOIN}
    WHERE m.principal_id = $owner
    GROUP BY m.principal_id
  `)
  const previousFirstReview = db.prepare(`
    SELECT ${FIRST_DECISION} AS decision, ${FIRST_REVIEWED_AT} AS reviewed_at
    FROM task_review_sources_v1 s JOIN task_run_feedback f ON ${RECEIPT_JOIN}
    JOIN task_review_mode_v1 m ON m.principal_id = s.principal_id AND m.mode = 'active'
    WHERE s.principal_id = ? AND s.task_id = ? AND s.execution_id = ? AND s.source_version = ? AND s.feedback_revision = ?
  `)
  const listRepeatedTasks = db.prepare(`
    SELECT s.task_id, count(*) AS accepted
    FROM task_review_sources_v1 s JOIN task_run_feedback f ON ${RECEIPT_JOIN}
    WHERE s.principal_id = ? AND s.reviewed_at BETWEEN ? AND ? AND f.decision = 'accepted'
    GROUP BY s.task_id HAVING count(*) >= 2
    ORDER BY accepted DESC, max(s.reviewed_at) DESC, s.task_id LIMIT ?
  `)
  const listReviewSources = db.prepare(`
    SELECT s.sequence, s.task_id, s.execution_id, s.source_version, f.decision
    FROM task_review_sources_v1 s JOIN task_run_feedback f ON ${RECEIPT_JOIN}
    WHERE s.principal_id = ? AND s.reviewed_at BETWEEN ? AND ? AND f.decision IS NOT NULL
    ORDER BY s.sequence DESC LIMIT ?
  `)
  const listDailyTrend = db.prepare(`
    SELECT (s.reviewed_at / ${DAY_MS}) AS utc_day,
      count(*) FILTER (WHERE f.decision = 'accepted') AS accepted,
      count(*) FILTER (WHERE f.decision = 'needs-work') AS needs_work
    FROM task_review_sources_v1 s JOIN task_run_feedback f ON ${RECEIPT_JOIN}
    WHERE s.principal_id = ? AND s.reviewed_at BETWEEN ? AND ? AND f.decision IS NOT NULL
    GROUP BY utc_day ORDER BY utc_day ASC LIMIT 31
  `)
  const listAcceptedTaskSources = db.prepare(`
    SELECT s.sequence, s.execution_id, s.source_version
    FROM task_review_sources_v1 s JOIN task_run_feedback f ON ${RECEIPT_JOIN}
    WHERE s.principal_id = ? AND s.task_id = ? AND s.reviewed_at BETWEEN ? AND ? AND f.decision = 'accepted'
    ORDER BY s.sequence
  `)
  const listTaskReviewSources = db.prepare(`
    SELECT s.sequence, s.task_id, s.execution_id, s.source_version, f.decision
    FROM task_review_sources_v1 s JOIN task_run_feedback f ON ${RECEIPT_JOIN}
    WHERE s.principal_id = ? AND s.task_id = ? AND s.reviewed_at BETWEEN ? AND ? AND f.decision IS NOT NULL
    ORDER BY s.sequence DESC LIMIT ?
  `)
  const saveMode = db.prepare('INSERT OR REPLACE INTO task_review_mode_v1 VALUES (?, ?, ?)')
  const clear = db.prepare('DELETE FROM task_review_sources_v1 WHERE principal_id = ?')
  const getMode = db.prepare('SELECT mode, revision FROM task_review_mode_v1 WHERE principal_id = ?')
  const getRecap = db.prepare('SELECT after_sequence, through_sequence, completed_at FROM task_review_recap_v1 WHERE principal_id = ?')
  const saveRecap = db.prepare('INSERT OR REPLACE INTO task_review_recap_v1 VALUES (?, ?, ?, ?)')
  const summarizeRange = db.prepare(`
    SELECT max(s.sequence) AS through_sequence, count(*) FILTER (WHERE f.decision = 'accepted') AS accepted,
      count(*) FILTER (WHERE f.decision = 'needs-work') AS needs_work
    FROM task_review_sources_v1 s JOIN task_run_feedback f ON ${RECEIPT_JOIN}
    WHERE s.principal_id = ? AND s.sequence > ? AND s.sequence <= ? AND s.reviewed_at BETWEEN ? AND ?
  `)
  const firstFutureSource = db.prepare(`
    SELECT s.sequence FROM task_review_sources_v1 s JOIN task_run_feedback f ON ${RECEIPT_JOIN}
    WHERE s.principal_id = ? AND s.sequence > ? AND s.reviewed_at > ?
    ORDER BY s.sequence LIMIT 1
  `)
  const add = db.prepare(`
    INSERT OR REPLACE INTO task_review_sources_v1 (
      principal_id, task_id, execution_id, source_version, feedback_revision, reviewed_at, first_decision, first_reviewed_at
    )
    SELECT principal_id, ?, ?, ?, ?, ?, ?, ? FROM task_review_mode_v1 WHERE principal_id = ? AND mode = 'active'
  `)
  const trim = db.prepare(`
    DELETE FROM task_review_sources_v1 WHERE principal_id = ? AND (
      reviewed_at < ? OR sequence NOT IN (
        SELECT sequence FROM task_review_sources_v1 WHERE principal_id = ? ORDER BY sequence DESC LIMIT ?
      )
    )
  `)

  function read(principalId: string, now: number, findOpportunity?: ReturnType<typeof openSkillOpportunitiesSqlite>): TaskReviewStats {
    const row = readStats.get({ $since: now - TASK_REVIEW_RETENTION_MS, $now: now, $owner: principalId })
    if (!isTaskReviewMode(row?.mode)) return { ...EMPTY_TASK_REVIEW_STATS }
    const stats: TaskReviewStats = { mode: row.mode, revision: Number(row.revision), accepted: Number(row.accepted), needsWork: Number(row.needs_work) }
    if (stats.mode === 'off') return stats
    const firstReviews = { accepted: Number(row.first_accepted), needsWork: Number(row.first_needs_work) }
    if (firstReviews.accepted + firstReviews.needsWork > 0) stats.firstReviews = firstReviews
    if (Number(row.reassessed) > 0) stats.reassessed = Number(row.reassessed)
    const verifiedByTask = new Map<string, { tasks: readonly TaskRecord[]; reviews: VerifiedTaskReview[] }>()
    if (stats.accepted > 0 || (stats.mode === 'active' && findOpportunity && stats.needsWork)) {
      const followUps: NonNullable<TaskReviewStats['followUpRuns']> = []
      const durations = listReviewSources.all(principalId, now - TASK_REVIEW_RETENTION_MS, now, MAX_RETAINED_REVIEWS).flatMap(row => {
        const { decision } = row
        if (decision !== 'accepted' && (decision !== 'needs-work' || stats.mode !== 'active' || findOpportunity === undefined)) return []
        const taskId = String(row.task_id)
        let entry = verifiedByTask.get(taskId)
        if (entry === undefined) {
          entry = { tasks: readTasks(taskId), reviews: [] }
          verifiedByTask.set(taskId, entry)
        }
        const verified = verifiedReview(entry.tasks, row)
        if (verified === undefined) return []
        if (findOpportunity !== undefined) entry.reviews.push(verified)
        // A negative verdict belongs to its exact answer. Never flag a newer run of the same task.
        const current = entry.tasks[0]
        const latest = current?.executions.at(-1)
        if (decision === 'needs-work' && current?.status === 'done' && current.personalRoutineOwner === undefined
          && latest?.id === verified.source.executionId && followUps.length < 10) {
          followUps.push({ taskId, eventId: latest.runId ?? latest.id })
        }
        if (decision !== 'accepted') return []
        const { source } = verified
        const elapsed = source.finishedAt - source.startedAt
        return Number.isSafeInteger(elapsed) ? [elapsed] : []
      })
      const acceptedDuration = summarizeDuration(durations)
      if (acceptedDuration !== undefined) stats.acceptedDuration = acceptedDuration
      if (followUps.length) {
        stats.followUpTasks = followUps.map(row => row.taskId)
        stats.followUpRuns = followUps
      }
    }
    if (stats.mode === 'active' && findOpportunity && stats.accepted >= 3) {
      const rhythms = discoverWorkRhythms(verifiedByTask.values(), now)
      if (rhythms.length) stats.rhythms = rhythms
    }
    if (stats.accepted >= 2) {
      const repeatedTasks = listRepeatedTasks.all(principalId, now - TASK_REVIEW_RETENTION_MS, now, MAX_REPEATED_TASK_REVIEWS)
        .map((item): RepeatedTaskReview => {
          const taskId = String(item.task_id)
          const result: RepeatedTaskReview = { taskId, accepted: Number(item.accepted) }
          const entry = verifiedByTask.get(taskId)
          if (stats.mode === 'active' && findOpportunity !== undefined && entry?.tasks.length === 1) {
            const skillOpportunity = findOpportunity(principalId, entry.tasks[0]!, entry.reviews)?.opportunity
            if (skillOpportunity !== undefined) result.skillOpportunity = skillOpportunity
          }
          return result
        })
      if (repeatedTasks.length > 0) stats.repeatedTasks = repeatedTasks
    }
    const recap = getRecap.get(principalId)
    if (recap === undefined) return stats
    const completedAt = Number(recap.completed_at)
    if (completedAt < now - TASK_REVIEW_RETENTION_MS || completedAt > now) return stats
    const range = summarizeRange.get(principalId, Number(recap.after_sequence), Number(recap.through_sequence), now - TASK_REVIEW_RETENTION_MS, now)
    return { ...stats, lastRecap: { completedAt, accepted: Number(range?.accepted ?? 0), needsWork: Number(range?.needs_work ?? 0) } }
  }

  function verifiedReview(tasks: readonly TaskRecord[], row: Record<string, SQLOutputValue>): VerifiedTaskReview | undefined {
    const { decision } = row
    if (decision !== 'accepted' && decision !== 'needs-work') return undefined
    const source = resolveRunFeedbackSource(tasks, { taskId: String(row.task_id), executionId: String(row.execution_id) })
    if (source === undefined || source.sourceVersion !== row.source_version) return undefined
    return { source, sequence: Number(row.sequence), decision }
  }

  function due(principalId: string, now: number) {
    const mode = getMode.get(principalId)
    if (mode?.mode !== 'active') return undefined
    const recap = getRecap.get(principalId)
    if (recap !== undefined && Math.floor(Number(recap.completed_at) / DAY_MS) >= Math.floor(now / DAY_MS)) return undefined
    const after = Number(recap?.through_sequence ?? 0)
    // A wall clock adjustment can put an earlier sequence in the future.
    // Keep that source beyond the cursor until its timestamp is eligible.
    const future = firstFutureSource.get(principalId, after, now)
    const through = future === undefined ? Number.MAX_SAFE_INTEGER : Number(future.sequence) - 1
    const range = summarizeRange.get(principalId, after, through, now - TASK_REVIEW_RETENTION_MS, now)
    if (range?.through_sequence == null) return undefined
    return { revision: Number(mode.revision), after, through: Number(range.through_sequence) }
  }

  return {
    allowsGrowthReport(principalId: string): boolean {
      const mode = getMode.get(principalId)?.mode
      return mode === 'active' || mode === 'paused'
    },
    growthReport(principalId: string, { startAt, asOf }: GrowthReportWindow): TaskBoardGrowthReport['tasks'] {
      const row = readStats.get({ $since: startAt, $now: asOf, $owner: principalId })
      const accepted = Number(row?.accepted ?? 0)
      const needsWork = Number(row?.needs_work ?? 0)
      if (accepted + needsWork === 0) return undefined
      const tasks = new Map<string, readonly TaskRecord[]>()
      const durations = accepted === 0 ? [] : listReviewSources.all(principalId, startAt, asOf, MAX_RETAINED_REVIEWS).flatMap(sourceRow => {
        if (sourceRow.decision !== 'accepted') return []
        const taskId = String(sourceRow.task_id)
        let records = tasks.get(taskId)
        if (records === undefined) {
          records = readTasks(taskId)
          tasks.set(taskId, records)
        }
        const review = verifiedReview(records, sourceRow)
        if (!review) return []
        const duration = review.source.finishedAt - review.source.startedAt
        return Number.isSafeInteger(duration) ? [duration] : []
      })
      const acceptedDuration = summarizeDuration(durations)
      const firstAccepted = Number(row?.first_accepted ?? 0)
      return { accepted, needsWork, firstAccepted, firstReviewed: firstAccepted + Number(row?.first_needs_work ?? 0),
        ...(acceptedDuration === undefined ? {} : { acceptedDuration }) }
    },
    growthTrends(principalId: string, { startAt, asOf }: GrowthReportWindow): GrowthReportTrendPoint[] {
      const rows = listDailyTrend.all(principalId, startAt, asOf)
      return rows.map(row => ({
        day: new Date(Number(row.utc_day) * DAY_MS).toISOString().slice(0, 10),
        accepted: Number(row.accepted ?? 0),
        needsWork: Number(row.needs_work ?? 0),
        confirmedMemories: 0,
        skillReused: 0,
      }))
    },
    distillation(principalId: string, taskId: string, revision: number, now: number,
      findOpportunity: ReturnType<typeof openSkillOpportunitiesSqlite>): SkillDistillationEvidence | undefined {
      const gate = getMode.get(principalId)
      if (gate?.mode !== 'active' || gate.revision !== revision) return undefined
      const tasks = readTasks(taskId)
      if (tasks.length !== 1) return undefined
      const reviews = listTaskReviewSources.all(principalId, taskId, now - TASK_REVIEW_RETENTION_MS, now, MAX_RETAINED_REVIEWS).flatMap(row => {
        const review = verifiedReview(tasks, row)
        return review === undefined ? [] : [review]
      })
      const selection = findOpportunity(principalId, tasks[0]!, reviews)
      return selection === undefined ? undefined : selectDistillationEvidence(principalId, taskId, revision, selection)
    },
    acceptedSourceSequences(principalId: string, taskId: string, revision: number, now: number): number[] {
      const gate = getMode.get(principalId)
      if (gate === undefined || gate.mode === 'off' || gate.revision !== revision) return []
      const tasks = readTasks(taskId)
      return listAcceptedTaskSources.all(principalId, taskId, now - TASK_REVIEW_RETENTION_MS, now).flatMap(row => {
        const source = resolveRunFeedbackSource(tasks, { taskId, executionId: String(row.execution_id) })
        return source?.sourceVersion === row.source_version ? [Number(row.sequence)] : []
      })
    },
    resolve(principalId: string, now: number, change?: TaskReviewModeChange,
      findOpportunity?: ReturnType<typeof openSkillOpportunitiesSqlite>): TaskReviewStatsResult {
      if (change === undefined) {
        db.exec('BEGIN')
        try {
          const stats = read(principalId, now, findOpportunity)
          db.exec('COMMIT')
          return { status: 'ok', stats }
        } catch (error) { db.exec('ROLLBACK'); throw error }
      }
      return transaction(db, () => {
        const current = read(principalId, now, findOpportunity)
        if (current.revision !== change.revision) return { status: 'conflict', stats: current }
        if (current.mode === change.mode) return { status: 'ok', stats: current }
        saveMode.run(principalId, change.mode, current.revision + 1)
        // Local review versions that predate recaps also replace this mode
        // row. The trigger reclaims the new cursor even during a downgrade.
        if (change.mode === 'off') clear.run(principalId)
        return { status: 'ok', stats: read(principalId, now, findOpportunity) }
      })
    },
    readFirstReview(source: RunFeedbackSource, principalId: string, currentRevision: number): FirstReview | undefined {
      const row = previousFirstReview.get(principalId, source.taskId, source.executionId, source.sourceVersion, currentRevision)
      if ((row?.decision === 'accepted' || row?.decision === 'needs-work') && typeof row.reviewed_at === 'number') {
        return { decision: row.decision, reviewedAt: row.reviewed_at }
      }
      return undefined
    },
    capture(source: RunFeedbackSource, principalId: string, receipt: RunFeedbackReceipt, previousFirst?: FirstReview): void {
      if (receipt.reviewedAt === null || receipt.decision === null) return
      const since = receipt.reviewedAt - TASK_REVIEW_RETENTION_MS
      const first = receipt.revision === 1 ? { decision: receipt.decision, reviewedAt: receipt.reviewedAt } : previousFirst
      const retainedFirst = first !== undefined && first.reviewedAt >= since ? first : undefined
      const added = add.run(source.taskId, source.executionId, source.sourceVersion,
        receipt.revision, receipt.reviewedAt, retainedFirst?.decision ?? null, retainedFirst?.reviewedAt ?? null, principalId)
      if (added.changes !== 0) trim.run(principalId, since, principalId, MAX_RETAINED_REVIEWS)
    },
    dueRevision(principalId: string, now: number): number | undefined {
      return due(principalId, now)?.revision
    },
    recap(principalId: string, now: number, expectedRevision: number): boolean {
      return transaction(db, () => {
        const pending = due(principalId, now)
        if (pending === undefined || pending.revision !== expectedRevision) return false
        saveRecap.run(principalId, pending.after, pending.through, now)
        return true
      })
    },
  }
}
