import { createHash } from 'node:crypto'
import type { DatabaseSync, SQLOutputValue } from 'node:sqlite'
import type { GrowthReportWindow } from '../core/growth-report.ts'
import { expectedCalendarEvaluationOutput, parseCalendarEvaluationEvents } from '../core/skill-calendar-evaluation.ts'
import { isSkillDraftName, type SkillCandidateRequest } from '../core/skill-candidates.ts'
import {
  evaluationCallCount, evaluationText, isEvaluationDigest, isEvaluationKey, isEvaluationModel, isEvaluationVersion,
  SKILL_AUTOMATIC_MIN_CASES, SKILL_EVALUATION_LEASE_MS, SKILL_EVALUATION_MAX_CASES, SKILL_EVALUATION_MAX_OUTPUT_TOKENS, SKILL_EVALUATION_MAX_TEXT,
  type SkillEvaluationCommand, type SkillEvaluationCaseDigest,
} from '../core/skill-evaluation.ts'
import {
  SKILL_OPTIMIZATION_REPETITIONS,
  type SkillOptimizationCommand, type SkillOptimizationPlan, type SkillOptimizationResult, type SkillOptimizationStatus,
} from '../core/skill-optimization.ts'
import { applySkillReflection } from '../core/skill-reflection.ts'
import { transaction } from './private-sqlite.ts'
import { readSkillReflection } from './skill-reflection-sqlite.ts'

type Row = Record<string, SQLOutputValue>
type SaveCandidate = Extract<SkillCandidateRequest, { kind: 'save' }>
type StartEvaluation = Extract<SkillEvaluationCommand, { kind: 'begin' | 'dispatch' }>
type CanReserve = (principal: string, now: number, requests: number) => boolean

const CONSENT_MS = 24 * 60 * 60_000
const digest = (value: string) => createHash('sha256').update(value).digest('hex')

function status(row: Row): SkillOptimizationStatus {
  return {
    id: String(row.id), name: String(row.name), version: Number(row.version), provider: String(row.provider),
    model: String(row.model), state: row.state as SkillOptimizationStatus['state'],
    maxRequests: Number(row.max_requests), createdAt: Number(row.created_at), expiresAt: Number(row.expires_at),
    ...(row.candidate_version === null ? {} : { candidateVersion: Number(row.candidate_version) }),
    ...(row.release === null ? {} : { release: row.release as NonNullable<SkillOptimizationStatus['release']> }),
  }
}

function storedPlan(row: Row): SkillOptimizationPlan | undefined {
  return typeof row.plan === 'string' ? JSON.parse(row.plan) as SkillOptimizationPlan : undefined
}

function sameFixtures(left: readonly SkillEvaluationCaseDigest[], right: readonly SkillEvaluationCaseDigest[], normalized: boolean): boolean {
  return left.length === right.length && left.every((entry, index) => {
    const other = right[index]
    return other !== undefined && entry !== null && other.input === entry.input && other.expected === entry.expected && other.grader === entry.grader
      && (!normalized || other.normalizedInput === entry.normalizedInput)
  })
}

function validatePlan(plan: SkillOptimizationPlan): boolean {
  const { id, name, version, digest: manifest, provider, model, cases, approved, caseDigests,
    expectedReleaseRevision, reviewRevision, reflectionEvaluationId, authorizationKey } = plan
  if (!isEvaluationKey(id) || !isSkillDraftName(name) || !isEvaluationVersion(version) ||
    !isEvaluationDigest(manifest) || !isEvaluationKey(provider) || !isEvaluationModel(model) || approved !== true ||
    !isEvaluationVersion(expectedReleaseRevision) || !isEvaluationVersion(reviewRevision) || !isEvaluationKey(reflectionEvaluationId) ||
    typeof authorizationKey !== 'string' || authorizationKey.trim() === '' || authorizationKey.length > 128 ||
    !Array.isArray(caseDigests) || !Array.isArray(cases) ||
    cases.length < SKILL_AUTOMATIC_MIN_CASES || cases.length > SKILL_EVALUATION_MAX_CASES) return false
  const verified: SkillEvaluationCaseDigest[] = []
  for (const fixture of cases) {
    if (!fixture || typeof fixture.input !== 'string' || fixture.input.length > SKILL_EVALUATION_MAX_TEXT ||
      !fixture.input.trim() || /[\u0000\p{Cs}]/u.test(fixture.input) || typeof fixture.expected !== 'string') return false
    // Frozen expected outputs are canonical event arrays. Validate against the same calendar grammar as the HTTP input.
    const events = parseCalendarEvaluationEvents('{"events":' + fixture.expected + '}')
    if (!events || expectedCalendarEvaluationOutput(events) !== fixture.expected) return false
    verified.push({
      input: digest(fixture.input), expected: digest(fixture.expected),
      normalizedInput: digest(evaluationText(fixture.input)), grader: 'calendar-ics',
    })
  }
  return new Set(verified.map(fixture => fixture.normalizedInput)).size === verified.length &&
    sameFixtures(caseDigests, verified, true)
}

function planFingerprint(plan: SkillOptimizationPlan): string {
  return digest(JSON.stringify([
    plan.id, plan.name, plan.version, plan.digest, plan.provider, plan.model, plan.approved,
    plan.expectedReleaseRevision, plan.reviewRevision, plan.reflectionEvaluationId, plan.authorizationKey,
    plan.cases.map(fixture => [fixture.input, fixture.expected]),
    plan.caseDigests.map(entry => [entry.input, entry.expected, entry.grader, entry.normalizedInput]),
  ]))
}

/** SQLite owner of one-shot optimization consent and its disposable evaluation inputs. */
export function openSkillOptimizationSqlite(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS task_skill_optimizations_v1 (
      principal_id TEXT NOT NULL, id TEXT NOT NULL, name TEXT NOT NULL, version INTEGER NOT NULL,
      provider TEXT NOT NULL, model TEXT NOT NULL, review_revision INTEGER NOT NULL,
      state TEXT NOT NULL CHECK (state IN ('queued', 'running', 'completed', 'interrupted', 'cancelled')),
      max_requests INTEGER NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
      plan_digest TEXT NOT NULL, plan TEXT,
      candidate_version INTEGER CHECK (candidate_version = version + 1), release TEXT, settled_at INTEGER,
      PRIMARY KEY (principal_id, id),
      FOREIGN KEY(principal_id, name, version) REFERENCES task_skill_candidates_v1,
      CHECK ((state IN ('queued', 'running')) = (plan IS NOT NULL))
    ) WITHOUT ROWID, STRICT;
    CREATE UNIQUE INDEX IF NOT EXISTS task_skill_optimizations_unfinished
      ON task_skill_optimizations_v1(principal_id, name) WHERE state IN ('queued', 'running');
    CREATE UNIQUE INDEX IF NOT EXISTS task_skill_optimizations_running
      ON task_skill_optimizations_v1(principal_id) WHERE state = 'running';
    CREATE INDEX IF NOT EXISTS task_skill_optimizations_ready
      ON task_skill_optimizations_v1(principal_id, state, created_at, id);
    CREATE INDEX IF NOT EXISTS task_skill_optimizations_status
      ON task_skill_optimizations_v1(principal_id, name, version, created_at DESC, id DESC);
    CREATE TRIGGER IF NOT EXISTS task_skill_optimizations_revoke
    AFTER INSERT ON task_review_mode_v1
    BEGIN
      UPDATE task_skill_evaluations_v1 SET status = 'interrupted'
        WHERE principal_id = NEW.principal_id AND status = 'running' AND EXISTS (
          SELECT 1 FROM task_skill_optimizations_v1 o WHERE o.principal_id = NEW.principal_id
            AND o.id = task_skill_evaluations_v1.id AND o.state = 'running'
            AND (NEW.mode <> 'active' OR o.review_revision <> NEW.revision)
        );
      UPDATE task_skill_optimizations_v1 SET state = 'interrupted', plan = NULL
        WHERE principal_id = NEW.principal_id AND state IN ('queued', 'running')
          AND (NEW.mode <> 'active' OR review_revision <> NEW.revision);
    END;
  `)
  const columns = db.prepare('PRAGMA table_info(task_skill_optimizations_v1)').all()
  if (!columns.some(column => column.name === 'settled_at')) {
    db.exec('ALTER TABLE task_skill_optimizations_v1 ADD COLUMN settled_at INTEGER')
  }
  db.exec(`CREATE INDEX IF NOT EXISTS task_skill_optimization_rejections
    ON task_skill_optimizations_v1(principal_id, settled_at)
    WHERE state = 'completed' AND release = 'evidence-required'`)
  const get = db.prepare('SELECT * FROM task_skill_optimizations_v1 WHERE principal_id = ? AND id = ?')
  const latest = db.prepare(`SELECT * FROM task_skill_optimizations_v1 WHERE principal_id = ? AND name = ? AND version = ?
    ORDER BY CASE WHEN state IN ('queued', 'running') THEN 0 ELSE 1 END, created_at DESC, id DESC LIMIT 1`)
  const pending = db.prepare(`SELECT 1 FROM task_skill_optimizations_v1 WHERE principal_id = ? AND name = ?
    AND state IN ('queued', 'running')`)
  const anyUnfinished = db.prepare("SELECT 1 FROM task_skill_optimizations_v1 WHERE principal_id = ? AND state IN ('queued', 'running') LIMIT 1")
  const running = db.prepare("SELECT 1 FROM task_skill_optimizations_v1 WHERE principal_id = ? AND state = 'running'")
  const queue = db.prepare(`SELECT * FROM task_skill_optimizations_v1 WHERE principal_id = ? AND state = 'queued'
    ORDER BY created_at, id`)
  const start = db.prepare(`UPDATE task_skill_optimizations_v1 SET state = 'running', expires_at = ?
    WHERE principal_id = ? AND id = ? AND state = 'queued'`)
  const rememberCandidate = db.prepare(`UPDATE task_skill_optimizations_v1 SET candidate_version = ?
    WHERE principal_id = ? AND id = ? AND state = 'running' AND candidate_version IS NULL`)
  const settle = db.prepare(`UPDATE task_skill_optimizations_v1 SET state = ?, plan = NULL, release = ?, settled_at = ?
    WHERE principal_id = ? AND id = ? AND state IN ('queued', 'running') RETURNING *`)
  const expired = db.prepare(`UPDATE task_skill_optimizations_v1 SET state = 'interrupted', plan = NULL
    WHERE principal_id = ? AND state IN ('queued', 'running') AND expires_at <= ?`)

  // Some feature tables are also opened by this worker during startup.
  function authority() {
    return {
      enqueue: db.prepare(`INSERT INTO task_skill_optimizations_v1
    (principal_id, id, name, version, provider, model, review_revision, state,
     max_requests, created_at, expires_at, plan_digest, plan)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'queued', ?, ?, ?, ?, ?) RETURNING *`),
      head: db.prepare(`SELECT c.*, h.revision AS release_revision, m.revision AS review_revision,
        a.candidate_digest AS automatic_digest,
        (SELECT max(version) FROM task_skill_candidates_v1
          WHERE principal_id = h.principal_id AND name = h.name) AS latest_version
        FROM task_skill_release_current_v1 h
        JOIN task_skill_release_events_v1 r USING (principal_id, name, revision)
        JOIN task_skill_candidates_v1 c ON c.principal_id = h.principal_id AND c.name = h.name AND c.version = r.to_version
        JOIN task_review_mode_v1 m ON m.principal_id = h.principal_id AND m.mode = 'active'
        LEFT JOIN task_skill_release_automatic_v1 a ON a.principal_id = h.principal_id AND a.name = h.name AND a.revision = h.revision
        WHERE h.principal_id = ? AND h.name = ?`),
      frozen: db.prepare(`SELECT baseline_digest, frozen_after_version, case_digests FROM task_skill_evaluation_holdouts_v1
        WHERE principal_id = ? AND name = ? AND baseline_version = ?`),
      evaluation: db.prepare('SELECT status FROM task_skill_evaluations_v1 WHERE principal_id = ? AND id = ?'),
      rejections: db.prepare(`SELECT count(*) AS failed FROM task_skill_optimizations_v1 o
        JOIN task_skill_evaluations_v1 e ON e.principal_id = o.principal_id AND e.id = o.id
          AND e.name = o.name AND e.version = o.candidate_version
        WHERE o.principal_id = ? AND o.settled_at BETWEEN ? AND ?
          AND o.state = 'completed' AND o.release = 'evidence-required' AND e.status = 'completed'`),
      interrupt: db.prepare(`UPDATE task_skill_evaluations_v1 SET status = 'interrupted'
        WHERE principal_id = ? AND id = ? AND status = 'running'`),
      interruptExpired: db.prepare(`UPDATE task_skill_evaluations_v1 SET status = 'interrupted'
        WHERE principal_id = ? AND status = 'running' AND EXISTS (
          SELECT 1 FROM task_skill_optimizations_v1 o
          WHERE o.principal_id = task_skill_evaluations_v1.principal_id AND o.id = task_skill_evaluations_v1.id
            AND o.state = 'running' AND o.expires_at <= ?
        )`),
    }
  }
  let statements: ReturnType<typeof authority> | undefined
  const ready = () => statements ??= authority()

  function baseline(principal: string, plan: SkillOptimizationPlan, latestVersion: number) {
    const row = ready().head.get(principal, plan.name)
    if (row?.version !== plan.version || row.latest_version !== latestVersion || row.digest !== plan.digest ||
      row.release_revision !== plan.expectedReleaseRevision || row.review_revision !== plan.reviewRevision ||
      (row.automatic_digest !== null && row.automatic_digest !== plan.digest) ||
      typeof row.manifest !== 'string' || digest(row.manifest) !== plan.digest) return undefined
    return row
  }

  function queuedEligibility(principal: string, plan: SkillOptimizationPlan): boolean {
    if (baseline(principal, plan, plan.version) === undefined) return false
    const frozen = ready().frozen.get(principal, plan.name, plan.version)
    return frozen?.baseline_digest === plan.digest && frozen.frozen_after_version === plan.version &&
      sameFixtures(JSON.parse(String(frozen.case_digests)) as SkillEvaluationCaseDigest[], plan.caseDigests, true) &&
      readSkillReflection(db, principal, plan.name, plan.version, plan.reflectionEvaluationId) !== undefined
  }

  function activePlan(row: Row, principal: string, now: number): SkillOptimizationPlan | undefined {
    if (row.state !== 'running' || Number(row.created_at) > now || Number(row.expires_at) <= now) return undefined
    const plan = storedPlan(row)
    return plan !== undefined && baseline(principal, plan, Number(row.candidate_version ?? plan.version)) !== undefined ? plan : undefined
  }

  function end(principal: string, id: string, now: number, state: 'completed' | 'interrupted' | 'cancelled', release?: string): Row | undefined {
    if (state !== 'completed') ready().interrupt.run(principal, id)
    return settle.get(state, release ?? null, now, principal, id)
  }

  function expire(principal: string, now: number): void {
    ready().interruptExpired.run(principal, now)
    expired.run(principal, now)
  }

  function execute(principal: string, now: number, command: SkillOptimizationCommand, canReserve: CanReserve): SkillOptimizationResult {
    if (command.kind === 'due' && !anyUnfinished.get(principal)) return { kind: 'not-ready' }
    return transaction(db, () => {
      expire(principal, now)
      switch (command.kind) {
        case 'arm': {
          const { plan } = command
          if (!validatePlan(plan)) return { kind: 'unavailable' }
          const fingerprint = planFingerprint(plan)
          const previous = get.get(principal, plan.id)
          if (previous !== undefined) return previous.plan_digest === fingerprint
            ? { kind: 'status', status: status(previous) } : { kind: 'conflict' }
          if (pending.get(principal, plan.name) || ready().evaluation.get(principal, plan.id)) return { kind: 'conflict' }
          if (!queuedEligibility(principal, plan)) return { kind: 'unavailable' }
          const inserted = ready().enqueue.get(principal, plan.id, plan.name, plan.version, plan.provider, plan.model, plan.reviewRevision,
            evaluationCallCount(plan.cases.length, SKILL_OPTIMIZATION_REPETITIONS), now, now + CONSENT_MS, fingerprint, JSON.stringify(plan))
          if (inserted === undefined) throw new Error('Skill optimization consent was not recorded')
          return { kind: 'status', status: status(inserted) }
        }
        case 'due':
        case 'claim': {
          if (running.get(principal)) return { kind: 'not-ready' }
          for (const row of queue.all(principal)) {
            if (Number(row.created_at) > now) continue
            const plan = storedPlan(row)
            if (!plan || !queuedEligibility(principal, plan)) {
              end(principal, String(row.id), now, 'interrupted')
              continue
            }
            if (!canReserve(principal, now, Number(row.max_requests))) continue
            if (command.kind === 'due') return { kind: 'due' }
            start.run(Math.min(Number(row.expires_at), now + SKILL_EVALUATION_LEASE_MS), principal, plan.id)
            return { kind: 'claimed', plan }
          }
          return { kind: 'not-ready' }
        }
        case 'status': {
          let row = latest.get(principal, command.name, command.version)
          if (!row) return { kind: 'status', status: null }
          const plan = storedPlan(row)
          if (plan && Number(row.created_at) <= now && (row.state === 'queued'
            ? !queuedEligibility(principal, plan) : !activePlan(row, principal, now))) {
            row = end(principal, String(row.id), now, 'interrupted') ?? row
          }
          return { kind: 'status', status: status(row) }
        }
        case 'check': {
          const row = get.get(principal, command.id)
          if (row && activePlan(row, principal, now)) return { kind: 'allowed' }
          if (row?.state === 'running') end(principal, command.id, now, 'interrupted')
          return { kind: 'unavailable' }
        }
        case 'cancel': {
          const row = get.get(principal, command.id)
          if (!row) return { kind: 'unavailable' }
          return { kind: 'status', status: status(end(principal, command.id, now, 'cancelled') ?? row) }
        }
        case 'finish': {
          const row = get.get(principal, command.id)
          if (!row || row.state === 'queued') return { kind: 'unavailable' }
          if (row.state !== 'running') return { kind: 'status', status: status(row) }
          if ((command.candidateVersion !== undefined && row.candidate_version !== command.candidateVersion)
            || (command.state === 'completed' && ready().evaluation.get(principal, command.id)?.status !== 'completed')) {
            return { kind: 'conflict' }
          }
          return { kind: 'status', status: status(end(principal, command.id, now, command.state, command.release) ?? row) }
        }
      }
    })
  }

  function canSave(principal: string, now: number, request: SaveCandidate): boolean {
    if (request.optimizationId === undefined) return true
    const row = get.get(principal, request.optimizationId)
    if (!row) return false
    const plan = activePlan(row, principal, now)
    if (!plan || request.name !== plan.name || request.baseVersion !== plan.version || request.revision !== plan.reviewRevision ||
      request.sourceProof !== undefined || request.reflectionEvaluationId !== plan.reflectionEvaluationId) return false
    // A trusted optimizer may only append the existing reflection rule and retain the reviewed task.
    const base = baseline(principal, plan, Number(row.candidate_version ?? plan.version))
    if (!base || base.task_id !== request.taskId || base.description !== request.description || base.body_offset !== request.bodyOffset) return false
    if (row.candidate_version !== null) return true // The candidate writer validates the exact idempotent replay.
    const reflection = readSkillReflection(db, principal, plan.name, plan.version, plan.reflectionEvaluationId)
    if (!reflection) return false
    const manifest = String(base.manifest)
    const body = manifest.slice(request.bodyOffset, -1)
    const header = manifest.slice(0, request.bodyOffset)
    return (['zh', 'en'] as const).some(locale => {
      const revised = applySkillReflection(body, reflection.kind, locale)
      return revised !== undefined && request.manifest === header + revised + '\n'
    })
  }

  function saveCandidate(principal: string, id: string, version: number): void {
    if (rememberCandidate.run(version, principal, id).changes !== 1) throw new Error('Skill optimization candidate was not recorded')
  }

  function canEvaluate(principal: string, now: number, command: StartEvaluation): boolean {
    const row = get.get(principal, command.id)
    if (row === undefined) return command.optimizationId === undefined
    if (command.optimizationId !== command.id || row.candidate_version === null) return false
    const plan = activePlan(row, principal, now)
    if (!plan) return false
    if (command.kind === 'dispatch') return command.ordinal < Number(row.max_requests)
    const evaluation = command.plan
    return command.holdout === true && evaluation.name === plan.name && evaluation.version === row.candidate_version
      && evaluation.baselineVersion === plan.version && evaluation.baselineDigest === plan.digest
      && evaluation.provider === plan.provider && evaluation.model === plan.model && evaluation.grader === 'calendar-ics'
      && evaluation.repetitions === SKILL_OPTIMIZATION_REPETITIONS && evaluation.maxOutputTokens === SKILL_EVALUATION_MAX_OUTPUT_TOKENS
      && evaluation.automaticTrial?.expectedRevision === plan.expectedReleaseRevision
      && sameFixtures(plan.caseDigests, evaluation.caseDigests, false)
  }

  function canRelease(principal: string, now: number, evaluationId: string, optimizationId?: string): boolean {
    const row = get.get(principal, evaluationId)
    if (row === undefined) return optimizationId === undefined
    if (optimizationId !== evaluationId || row.candidate_version === null) return false
    if (activePlan(row, principal, now) !== undefined) return true
    if (row.state !== 'completed' || row.release !== 'transitioned') return false
    // A retry may read the exact committed receipt after its inputs were scrubbed.
    return db.prepare(`SELECT 1 FROM task_skill_release_events_v1
      WHERE principal_id = ? AND name = ? AND id = ? AND evaluation_id = ? AND to_version = ?`)
      .get(principal, row.name, 'auto-trial/' + evaluationId, evaluationId, row.candidate_version) !== undefined
  }

  function completeRelease(principal: string, id: string, now: number): void {
    if (end(principal, id, now, 'completed', 'transitioned') === undefined) {
      throw new Error('Skill optimization release was not recorded')
    }
  }

  function growthReportFailures(principal: string, { startAt, asOf }: GrowthReportWindow): number {
    return Number(ready().rejections.get(principal, startAt, asOf)!.failed)
  }

  return { execute, canSave, saveCandidate, canEvaluate, canRelease, completeRelease, growthReportFailures }
}

export type SkillOptimizationLedger = ReturnType<typeof openSkillOptimizationSqlite>
