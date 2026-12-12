import type { DatabaseSync, SQLOutputValue } from 'node:sqlite'
import type { GrowthReportWindow, TaskBoardGrowthReport } from '../core/growth-report.ts'
import {
  evaluationCallCount, evaluationTrial, isSkillEvaluationGrader, SKILL_EVALUATION_LEASE_MS, SKILL_EVALUATION_MAX_CASES, SKILL_EVALUATION_PAGE_SIZE,
  type SkillEvaluationBudget, type SkillEvaluationCaseDigest, type SkillEvaluationCommand,
  type SkillEvaluationHoldout, type SkillEvaluationObservation, type SkillEvaluationPlan, type SkillEvaluationReport, type SkillEvaluationResult,
} from '../core/skill-evaluation.ts'
import {
  BACKGROUND_MODEL_BUDGET_WINDOW_MS, BACKGROUND_MODEL_REQUEST_LIMIT,
  type RoutineModelBudget, type RoutineModelRequest, type RoutineModelRequestSettlement, type RoutineModelUsage,
} from '../core/task-scheduler-contract.ts'
import { transaction } from './private-sqlite.ts'
import { hasReflectionHoldoutEvidence, readSkillReflection } from './skill-reflection-sqlite.ts'
import type { SkillOptimizationLedger } from './skill-optimization-sqlite.ts'

export type RoutineModelUnsettledRow = { id: string; sessionId: string; startedAt: number }

export type RoutineModelBudgetCommand =
  | { kind: 'admit'; request: RoutineModelRequest }
  | { kind: 'settle'; result: RoutineModelRequestSettlement }
  | { kind: 'list-unsettled' }

export type RoutineModelAdmission = Awaited<ReturnType<RoutineModelBudget['admit']>>

type EvaluationRow = Record<string, SQLOutputValue>

function validCounter(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function serializeRoutineUsage(usage: RoutineModelUsage | undefined): string | null {
  if (!usage || !validCounter(usage.inputTokens) || !validCounter(usage.outputTokens)) return null
  const counters: RoutineModelUsage = { inputTokens: usage.inputTokens, outputTokens: usage.outputTokens }
  for (const key of ['totalTokens', 'cacheReadTokens', 'cacheWriteTokens', 'reasoningTokens'] as const) {
    const value = usage[key]
    if (validCounter(value)) counters[key] = value
  }
  return JSON.stringify(counters)
}

function report(row: EvaluationRow, now: number): SkillEvaluationReport {
  const observations = JSON.parse(String(row.observations)) as SkillEvaluationObservation[]
  const status = row.status === 'running' && Number(row.expires_at) <= now ? 'interrupted' : row.status as SkillEvaluationReport['status']
  return { id: String(row.id), plan: JSON.parse(String(row.plan)) as SkillEvaluationPlan, createdAt: Number(row.created_at), status,
    observations, unsettled: (status === 'interrupted' && row.in_flight !== null) || observations.some(sample => !sample.usage) }
}

function plannedCalls(plan: SkillEvaluationPlan): number {
  return evaluationCallCount(plan.caseDigests.length, plan.repetitions)
}

function frozenHoldout(row: EvaluationRow): SkillEvaluationHoldout {
  const [first] = JSON.parse(String(row.case_digests)) as SkillEvaluationCaseDigest[]
  return { baselineVersion: Number(row.baseline_version), baselineDigest: String(row.baseline_digest),
    frozenAfterVersion: Number(row.frozen_after_version), frozenAt: Number(row.frozen_at), caseCount: Number(row.case_count),
    ...(isSkillEvaluationGrader(first?.grader) ? { grader: first.grader } : {}) }
}

function sameFrozenCases(row: EvaluationRow, proposed: readonly SkillEvaluationCaseDigest[]): boolean {
  const saved = JSON.parse(String(row.case_digests)) as SkillEvaluationCaseDigest[]
  // Normalized input fingerprints govern reflection, while older comparisons
  // are still bound to the exact input, grade and expected output digests.
  return saved.length === proposed.length && saved.every((fixture, index) => {
    const next = proposed[index]
    return fixture?.input === next?.input && fixture?.expected === next?.expected && fixture?.grader === next?.grader
  })
}

export function openSkillEvaluationsSqlite(db: DatabaseSync, optimization?: SkillOptimizationLedger) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS task_skill_evaluations_v1 (
      principal_id TEXT NOT NULL, id TEXT NOT NULL, name TEXT NOT NULL, version INTEGER NOT NULL,
      created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('running', 'completed', 'interrupted')),
      plan TEXT NOT NULL, observations TEXT NOT NULL, in_flight INTEGER,
      PRIMARY KEY (principal_id, id),
      FOREIGN KEY (principal_id, name, version) REFERENCES task_skill_candidates_v1 ON DELETE CASCADE
    ) WITHOUT ROWID, STRICT;
    CREATE UNIQUE INDEX IF NOT EXISTS task_skill_evaluations_running ON task_skill_evaluations_v1(principal_id) WHERE status = 'running';
    CREATE INDEX IF NOT EXISTS task_skill_evaluations_recent
      ON task_skill_evaluations_v1(principal_id, name, version, created_at DESC, id DESC);
    CREATE INDEX IF NOT EXISTS task_skill_evaluations_lease_end ON task_skill_evaluations_v1(principal_id, expires_at);
    CREATE TABLE IF NOT EXISTS task_skill_evaluation_admissions_v1 (
      principal_id TEXT NOT NULL, evaluation_id TEXT NOT NULL, ordinal INTEGER NOT NULL CHECK (ordinal >= 0),
      admitted_at INTEGER NOT NULL, observed_at INTEGER, PRIMARY KEY (principal_id, evaluation_id, ordinal)
    ) WITHOUT ROWID, STRICT;
    CREATE INDEX IF NOT EXISTS task_skill_evaluation_admissions_recent
      ON task_skill_evaluation_admissions_v1(principal_id, admitted_at);
    CREATE TABLE IF NOT EXISTS task_routine_model_requests_v1 (
      principal_id TEXT NOT NULL, id TEXT NOT NULL, execution_key TEXT NOT NULL, session_id TEXT NOT NULL,
      provider TEXT NOT NULL, model TEXT NOT NULL, admitted_at INTEGER NOT NULL, settled_at INTEGER,
      outcome TEXT CHECK (outcome IN ('completed', 'truncated', 'failed', 'cancelled')), usage TEXT,
      PRIMARY KEY (principal_id, id)
    ) WITHOUT ROWID, STRICT;
    CREATE INDEX IF NOT EXISTS task_routine_model_requests_recent
      ON task_routine_model_requests_v1(principal_id, admitted_at);
    CREATE TABLE IF NOT EXISTS task_skill_evaluation_holdouts_v1 (
      principal_id TEXT NOT NULL, name TEXT NOT NULL, baseline_version INTEGER NOT NULL CHECK (baseline_version > 0),
      baseline_digest TEXT NOT NULL CHECK (length(baseline_digest) = 64 AND baseline_digest NOT GLOB '*[^0-9a-f]*'),
      frozen_after_version INTEGER NOT NULL CHECK (frozen_after_version >= baseline_version),
      frozen_at INTEGER NOT NULL, case_digests TEXT NOT NULL CHECK (
        json_type(case_digests) = 'array' AND json_array_length(case_digests) BETWEEN 1 AND ${SKILL_EVALUATION_MAX_CASES}
      ),
      PRIMARY KEY (principal_id, name, baseline_version),
      FOREIGN KEY (principal_id, name, baseline_version) REFERENCES task_skill_candidates_v1
    ) WITHOUT ROWID, STRICT;
    CREATE TRIGGER IF NOT EXISTS task_skill_evaluation_holdouts_no_update
      BEFORE UPDATE ON task_skill_evaluation_holdouts_v1
      BEGIN SELECT raise(ABORT, 'Frozen skill evaluation holdouts are immutable'); END;
    CREATE TRIGGER IF NOT EXISTS task_skill_evaluation_holdouts_no_delete
      BEFORE DELETE ON task_skill_evaluation_holdouts_v1
      BEGIN SELECT raise(ABORT, 'Frozen skill evaluation holdouts are immutable'); END;
    CREATE TRIGGER IF NOT EXISTS task_skill_evaluation_holdouts_no_replace
      BEFORE INSERT ON task_skill_evaluation_holdouts_v1
      WHEN EXISTS (SELECT 1 FROM task_skill_evaluation_holdouts_v1
        WHERE principal_id = NEW.principal_id AND name = NEW.name AND baseline_version = NEW.baseline_version)
      BEGIN SELECT raise(ABORT, 'Frozen skill evaluation holdouts are immutable'); END;
  `)
  const admissionColumns = db.prepare('PRAGMA table_info(task_skill_evaluation_admissions_v1)').all()
  if (!admissionColumns.some(column => column.name === 'observed_at')) {
    db.exec('ALTER TABLE task_skill_evaluation_admissions_v1 ADD COLUMN observed_at INTEGER')
  }
  db.exec(`CREATE INDEX IF NOT EXISTS task_skill_evaluation_observations_recent
    ON task_skill_evaluation_admissions_v1(principal_id, observed_at) WHERE observed_at IS NOT NULL`)
  const suite = db.prepare(`SELECT *, json_array_length(case_digests) AS case_count FROM task_skill_evaluation_holdouts_v1
    WHERE principal_id = ? AND name = ? AND baseline_version = ?`)
  const eligible = db.prepare(`SELECT *, json_array_length(case_digests) AS case_count FROM task_skill_evaluation_holdouts_v1
    WHERE principal_id = ? AND name = ? AND frozen_after_version < ? ORDER BY baseline_version DESC`)
  const candidate = db.prepare('SELECT digest FROM task_skill_candidates_v1 WHERE principal_id = ? AND name = ? AND version = ?')
  const latest = db.prepare('SELECT max(version) AS version FROM task_skill_candidates_v1 WHERE principal_id = ? AND name = ?')
  const freeze = db.prepare(`INSERT INTO task_skill_evaluation_holdouts_v1
    (principal_id, name, baseline_version, baseline_digest, frozen_after_version, frozen_at, case_digests)
    VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING *, json_array_length(case_digests) AS case_count`)
  const recent = db.prepare(`SELECT * FROM task_skill_evaluations_v1 WHERE principal_id = ? AND name = ? AND version = ?
    ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`)
  const get = db.prepare('SELECT * FROM task_skill_evaluations_v1 WHERE principal_id = ? AND id = ?')
  const expire = db.prepare(`UPDATE task_skill_evaluations_v1 SET status = 'interrupted'
    WHERE principal_id = ? AND status = 'running' AND expires_at <= ?`)
  const running = db.prepare(`SELECT * FROM task_skill_evaluations_v1 WHERE principal_id = ? AND status = 'running'`)
  const insert = db.prepare(`INSERT INTO task_skill_evaluations_v1
    (principal_id, id, name, version, created_at, expires_at, status, plan, observations)
    VALUES (?, ?, ?, ?, ?, ?, 'running', ?, '[]')`)
  const admit = db.prepare('UPDATE task_skill_evaluations_v1 SET in_flight = ? WHERE principal_id = ? AND id = ?')
  const recordAdmission = db.prepare(`INSERT INTO task_skill_evaluation_admissions_v1
    (principal_id, evaluation_id, ordinal, admitted_at) VALUES (?, ?, ?, ?)`)
  const recordObservation = db.prepare(`UPDATE task_skill_evaluation_admissions_v1
    SET observed_at = ? WHERE principal_id = ? AND evaluation_id = ? AND ordinal = ? AND observed_at IS NULL`)
  const routineAttempt = db.prepare('SELECT 1 FROM task_routine_model_requests_v1 WHERE principal_id = ? AND id = ?')
  const admitRoutine = db.prepare(`INSERT INTO task_routine_model_requests_v1
    (principal_id, id, execution_key, session_id, provider, model, admitted_at) VALUES (?, ?, ?, ?, ?, ?, ?)`)
  const settleRoutine = db.prepare(`UPDATE task_routine_model_requests_v1
    SET settled_at = coalesce(settled_at, ?), outcome = coalesce(outcome, ?), usage = coalesce(usage, ?)
    WHERE principal_id = ? AND id = ? AND (settled_at IS NULL OR usage IS NULL)`)
  // A text-only delivery check has no session turn. Never attribute the
  // original task's last message usage to it during routine crash recovery.
  const listUnsettledRoutines = db.prepare(`SELECT id, session_id AS sessionId, admitted_at AS startedAt
    FROM task_routine_model_requests_v1
    WHERE principal_id = ? AND settled_at IS NULL AND execution_key NOT GLOB 'delivery:*'
    ORDER BY admitted_at ASC LIMIT 64`)
  // Old hosts recorded the number of attempted requests in the receipt. Use
  // their lease end as the latest possible admission time for those requests.
  const committed = db.prepare(`SELECT
    (SELECT count(*) FROM task_skill_evaluation_admissions_v1 WHERE principal_id = :principal AND admitted_at > :since)
    + (SELECT count(*) FROM task_routine_model_requests_v1 WHERE principal_id = :principal AND admitted_at > :since)
    + (SELECT coalesce(sum(max(0, json_array_length(e.observations) + (e.in_flight IS NOT NULL) -
        (SELECT count(*) FROM task_skill_evaluation_admissions_v1 a
          WHERE a.principal_id = e.principal_id AND a.evaluation_id = e.id))), 0)
      FROM task_skill_evaluations_v1 e WHERE e.principal_id = :principal AND e.expires_at > :since) AS requests`)
  const save = db.prepare(`UPDATE task_skill_evaluations_v1 SET status = ?, observations = ?, in_flight = NULL
    WHERE principal_id = ? AND id = ?`)
  const interrupt = db.prepare(`UPDATE task_skill_evaluations_v1 SET status = 'interrupted' WHERE principal_id = ? AND id = ?`)

  const optimizationSamples = `
    FROM task_skill_evaluation_admissions_v1 a
    JOIN task_skill_evaluations_v1 e ON e.principal_id = a.principal_id AND e.id = a.evaluation_id
    JOIN task_skill_optimizations_v1 o ON o.principal_id = e.principal_id AND o.id = e.id
      AND o.name = e.name AND o.candidate_version = e.version
  `
  const samplePath = "('$[' || a.ordinal || ']')"
  // Admission dates the request. The corresponding observed ordinal proves an
  // attempt reached the model or carried usage. A reservation alone proves neither.
  const recordedUsage = optimization && db.prepare(`
    WITH samples AS (
      SELECT json_extract(e.observations, ${samplePath}) AS sample ${optimizationSamples}
      WHERE a.principal_id = $owner AND a.admitted_at BETWEEN $startAt AND $asOf
        AND (a.observed_at IS NULL OR a.observed_at <= $asOf)
    ), counters AS (
      SELECT json_extract(sample, '$.outcome') AS outcome,
        CASE WHEN json_type(sample, '$.usage.inputTokens') = 'integer' THEN json_extract(sample, '$.usage.inputTokens') END AS input,
        CASE WHEN json_type(sample, '$.usage.outputTokens') = 'integer' THEN json_extract(sample, '$.usage.outputTokens') END AS output,
        CASE WHEN json_type(sample, '$.usage.totalTokens') = 'integer' THEN json_extract(sample, '$.usage.totalTokens') END AS reported_total
      FROM samples WHERE sample IS NOT NULL
    ), usage AS (
      SELECT *, typeof(input) = 'integer' AND input BETWEEN 0 AND 9007199254740991
        AND typeof(output) = 'integer' AND output BETWEEN 0 AND 9007199254740991 AS metered,
        typeof(reported_total) = 'integer' AND reported_total BETWEEN 0 AND 9007199254740991 AS has_total
      FROM counters
    )
    SELECT count(*) FILTER (WHERE outcome IN ('stop', 'truncated') OR metered) AS requests,
      count(*) FILTER (WHERE metered) AS metered,
      total(input) FILTER (WHERE metered) AS input_tokens, total(output) FILTER (WHERE metered) AS output_tokens,
      count(*) FILTER (WHERE metered AND has_total) AS totals,
      total(reported_total) FILTER (WHERE metered AND has_total) AS total_tokens
    FROM usage
  `)
  const failedRequests = optimization && db.prepare(`
    SELECT count(DISTINCT a.evaluation_id) AS failed ${optimizationSamples}
    WHERE a.principal_id = $owner AND a.observed_at BETWEEN $startAt AND $asOf
      AND json_extract(e.observations, ${samplePath} || '.outcome') = 'failed'
  `)

  function skillEvaluationGrowthReport(owner: string, { startAt, asOf }: GrowthReportWindow) {
    if (!recordedUsage || !failedRequests) return { evaluation: undefined, failed: 0 }
    const bounds = { owner, startAt, asOf }
    const usage = recordedUsage.get(bounds)!
    const requests = Number(usage.requests)
    const meteredRequests = Number(usage.metered)
    const evaluation: TaskBoardGrowthReport['evaluation'] = requests === 0 ? undefined : {
      requests, meteredRequests,
      ...(meteredRequests > 0 && validCounter(usage.input_tokens) ? { inputTokens: usage.input_tokens } : {}),
      ...(meteredRequests > 0 && validCounter(usage.output_tokens) ? { outputTokens: usage.output_tokens } : {}),
      ...(meteredRequests > 0 && meteredRequests === usage.totals && validCounter(usage.total_tokens)
        ? { totalTokens: usage.total_tokens } : {}),
    }
    return { evaluation, failed: Number(failedRequests.get(bounds)!.failed) }
  }

  function committedCalls(principal: string, now: number): number {
    return Number(committed.get({ principal, since: now - BACKGROUND_MODEL_BUDGET_WINDOW_MS })!.requests)
  }

  function budget(principal: string, now: number, active?: EvaluationRow): SkillEvaluationBudget {
    let reserved = 0
    // The single active lease reserves every call that has yet to be admitted.
    if (active !== undefined && Number(active.expires_at) > now) {
      const { plan, observations } = report(active, now)
      reserved = Math.max(0, plannedCalls(plan) - observations.length - Number(active.in_flight !== null))
    }
    const remaining = Math.max(0, BACKGROUND_MODEL_REQUEST_LIMIT - committedCalls(principal, now) - reserved)
    return { limit: BACKGROUND_MODEL_REQUEST_LIMIT, remaining, windowMs: BACKGROUND_MODEL_BUDGET_WINDOW_MS }
  }

  function routineModelBudget(
    principal: string,
    now: number,
    command: RoutineModelBudgetCommand,
  ): RoutineModelAdmission | RoutineModelUnsettledRow[] | void {
    return transaction(db, () => {
      if (command.kind === 'list-unsettled') {
        const rows = listUnsettledRoutines.all(principal) as Array<{ id: string; sessionId: string; startedAt: number }>
        return rows.map(row => ({ id: String(row.id), sessionId: String(row.sessionId), startedAt: Number(row.startedAt) }))
      }
      if (command.kind === 'settle') {
        const { id, outcome, usage } = command.result
        settleRoutine.run(now, outcome, serializeRoutineUsage(usage), principal, id)
        return
      }
      const { id, executionKey, sessionId, provider, model } = command.request
      // A recorded attempt stays a replay barrier after it ages out of the budget.
      if (routineAttempt.get(principal, id)) return 'unavailable'
      // The first role checks every possible sibling receipt under the same
      // BEGIN IMMEDIATE as its own admission, including pre-upgrade receipts.
      if (command.request.deliveryClaimIds?.some(key => key !== id && routineAttempt.get(principal, key))) return 'unavailable'
      if (budget(principal, now, running.get(principal)).remaining === 0) return 'exhausted'
      admitRoutine.run(principal, id, executionKey, sessionId, provider, model, now)
      return 'admitted'
    })
  }

  function skillEvaluations(principal: string, now: number, command: SkillEvaluationCommand): SkillEvaluationResult {
    if (command.kind === 'get-holdout') {
      const saved = suite.get(principal, command.name, command.baselineVersion)
      return { kind: 'holdout', holdout: saved ? frozenHoldout(saved) : null }
    }
    if (command.kind === 'list') {
      db.exec('BEGIN')
      try {
        const rows = recent.all(principal, command.name, command.version, SKILL_EVALUATION_PAGE_SIZE + 1, command.offset)
        const balance = budget(principal, now, running.get(principal))
        const frozen = suite.get(principal, command.name, command.version)
        const eligibleHoldouts = eligible.all(principal, command.name, command.version).map(frozenHoldout)
        const reflection = frozen && readSkillReflection(db, principal, command.name, command.version)
        const result = { kind: 'list' as const, reports: rows.slice(0, SKILL_EVALUATION_PAGE_SIZE).map(row => report(row, now)),
          hasMore: rows.length > SKILL_EVALUATION_PAGE_SIZE, budget: balance,
          ...(frozen ? { holdout: frozenHoldout(frozen) } : {}), ...(eligibleHoldouts.length ? { eligibleHoldouts } : {}),
          ...(reflection ? { reflection } : {}) }
        db.exec('COMMIT')
        return result
      } catch (error) { db.exec('ROLLBACK'); throw error }
    }
    return transaction(db, () => {
      if (command.kind === 'freeze-holdout') {
        const { name, baselineVersion, baselineDigest, caseDigests } = command
        const baseline = candidate.get(principal, name, baselineVersion)
        if (!baseline) return { kind: 'unavailable' }
        if (baseline.digest !== baselineDigest) return { kind: 'version-changed' }
        const digests = JSON.stringify(caseDigests)
        const saved = suite.get(principal, name, baselineVersion)
        if (saved) return saved.baseline_digest === baselineDigest && sameFrozenCases(saved, caseDigests)
          ? { kind: 'holdout', holdout: frozenHoldout(saved) } : { kind: 'holdout-conflict' }
        // Candidate saves use the same SQLite write lock. The version watermark
        // excludes every revision that was already present when the suite froze.
        const frozenAfterVersion = Number(latest.get(principal, name)!.version)
        const row = freeze.get(principal, name, baselineVersion, baselineDigest, frozenAfterVersion, now, digests)
        if (!row) throw new Error('Frozen skill evaluation holdout was not recorded')
        return { kind: 'holdout', holdout: frozenHoldout(row) }
      }
      const { id } = command
      const row = get.get(principal, id)
      if ((command.kind === 'begin' || command.kind === 'dispatch') &&
        !(optimization?.canEvaluate(principal, now, command) ?? command.optimizationId === undefined)) {
        return { kind: 'unavailable' }
      }
      if (command.kind === 'begin') {
        const verified = { ...command.plan }
        delete verified.holdout
        if (verified.automaticTrial && command.holdout !== true) return { kind: 'holdout-conflict' }
        const { name, version, candidateDigest, baselineVersion, baselineDigest, caseDigests } = verified
        if (command.holdout === true) {
          const saved = suite.get(principal, name, baselineVersion)
          if (!saved || version <= Number(saved.frozen_after_version) || baselineDigest !== saved.baseline_digest
            || !sameFrozenCases(saved, caseDigests)
            || candidate.get(principal, name, baselineVersion)?.digest !== baselineDigest
            || candidate.get(principal, name, version)?.digest !== candidateDigest) return { kind: 'holdout-conflict' }
          verified.holdout = frozenHoldout(saved)
          if (verified.grader !== verified.holdout.grader) return { kind: 'holdout-conflict' }
        }
        const plan = JSON.stringify(verified)
        if (row !== undefined) return row.plan === plan ? { kind: 'report', report: report(row, now) } : { kind: 'conflict' }
        if (verified.automaticTrial && !hasReflectionHoldoutEvidence(db, principal, name, version, baselineVersion)) {
          return { kind: 'reflection-holdout-unverified' }
        }
        expire.run(principal, now)
        if (running.get(principal) !== undefined) return { kind: 'busy' }
        const balance = budget(principal, now)
        const requested = plannedCalls(command.plan)
        if (requested > balance.remaining) return { kind: 'budget-exhausted', budget: { ...balance, requested } }
        insert.run(principal, id, name, version, now, now + SKILL_EVALUATION_LEASE_MS, plan)
        return { kind: 'created', report: { id, plan: verified, status: 'running', createdAt: now, observations: [], unsettled: false } }
      }
      if (row === undefined) return { kind: 'unavailable' }
      const current = report(row, now)
      if (row.status !== 'running' && (command.kind !== 'observe' || row.in_flight === null)) return { kind: 'report', report: current }
      if (command.kind === 'interrupt') {
        interrupt.run(principal, id)
        return { kind: 'report', report: { ...current, status: 'interrupted', unsettled: current.unsettled || row.in_flight !== null } }
      }
      const ordinal = current.observations.length
      const count = plannedCalls(current.plan)
      if (command.kind === 'dispatch') {
        if (current.status !== 'running' || command.ordinal !== ordinal || row.in_flight !== null || ordinal >= count) return { kind: 'conflict' }
        // A clock correction can return earlier admissions to the rolling window.
        if (committedCalls(principal, now) >= BACKGROUND_MODEL_REQUEST_LIMIT) {
          interrupt.run(principal, id)
          return { kind: 'report', report: { ...current, status: 'interrupted' } }
        }
        recordAdmission.run(principal, id, ordinal, now)
        admit.run(ordinal, principal, id)
        return { kind: 'admitted' }
      }
      const expected = evaluationTrial(current.plan, ordinal)
      const sample = command.observation
      if (row.in_flight !== ordinal || sample.caseIndex !== expected.caseIndex
        || sample.repetition !== expected.repetition || sample.variant !== expected.variant) return { kind: 'conflict' }
      const observations = [...current.observations, sample]
      const status = sample.outcome === 'cancelled' || sample.outcome === 'failed' || current.status !== 'running'
        ? 'interrupted' : observations.length === count ? 'completed' : 'running'
      save.run(status, JSON.stringify(observations), principal, id)
      recordObservation.run(now, principal, id, ordinal)
      return { kind: 'report', report: { ...current, status, observations, unsettled: observations.some(item => !item.usage) } }
    })
  }

  function canReserveEvaluation(principal: string, now: number, requests: number): boolean {
    const active = running.get(principal)
    return (active === undefined || Number(active.expires_at) <= now) && budget(principal, now).remaining >= requests
  }

  return { skillEvaluations, routineModelBudget, canReserveEvaluation, skillEvaluationGrowthReport }
}
