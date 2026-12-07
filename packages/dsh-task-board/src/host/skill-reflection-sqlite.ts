import { createHash } from 'node:crypto'
import type { DatabaseSync, SQLOutputValue } from 'node:sqlite'
import {
  isEvaluationDigest, isEvaluationKey, isEvaluationVersion, SKILL_EVALUATION_PAGE_SIZE,
  type SkillEvaluationCaseDigest, type SkillEvaluationObservation, type SkillEvaluationPlan, type SkillEvaluationReport,
} from '../core/skill-evaluation.ts'
import { identifySkillReflection, type SkillReflectionSuggestion } from '../core/skill-reflection.ts'

function holdoutInputs(db: DatabaseSync, principal: string, name: string, version: number, digest: string): Set<string> | undefined {
  const suites = db.prepare(`SELECT baseline_version, baseline_digest, frozen_after_version, case_digests
    FROM task_skill_evaluation_holdouts_v1 WHERE principal_id = ? AND name = ? ORDER BY baseline_version DESC`)
  const excluded = new Set<string>()
  let currentFrozen = false
  for (const suite of suites.iterate(principal, name)) {
    if (!currentFrozen && (suite.baseline_version !== version || suite.frozen_after_version !== version
      || suite.baseline_digest !== digest)) return undefined
    const fixtures = JSON.parse(String(suite.case_digests)) as SkillEvaluationCaseDigest[]
    if (!currentFrozen) {
      if (!fixtures.every(fixture => fixture?.grader === 'calendar-ics' && isEvaluationDigest(fixture.input)
        && isEvaluationDigest(fixture.expected) && isEvaluationDigest(fixture.normalizedInput))
        || new Set(fixtures.map(fixture => fixture.normalizedInput)).size < 2) return undefined
      currentFrozen = true
    }
    // Older freezes still exclude their exact inputs when they lack normalized fingerprints.
    for (const fixture of fixtures) {
      if (isEvaluationDigest(fixture?.input)) excluded.add(fixture.input)
      if (isEvaluationDigest(fixture?.normalizedInput)) excluded.add(fixture.normalizedInput)
    }
  }
  return currentFrozen ? excluded : undefined
}

function completedReport(row: Record<string, SQLOutputValue>): SkillEvaluationReport | undefined {
  try {
    const plan = JSON.parse(String(row.plan)) as SkillEvaluationPlan
    const observations = JSON.parse(String(row.observations)) as SkillEvaluationObservation[]
    if (!Array.isArray(plan?.caseDigests) || !Array.isArray(observations)) return undefined
    return { id: String(row.id), plan, status: 'completed', createdAt: Number(row.created_at), observations,
      unsettled: observations.some(sample => !sample?.usage) }
  } catch { return undefined }
}

// The caller holds one SQLite transaction across candidate, freeze and receipt reads.
export function readSkillReflection(
  db: DatabaseSync, principal: string, name: string, version: number, evaluationId?: string,
): SkillReflectionSuggestion | undefined {
  if (!isEvaluationVersion(version) || (evaluationId !== undefined && !isEvaluationKey(evaluationId))) return undefined
  const base = db.prepare(`SELECT version, manifest, digest FROM task_skill_candidates_v1
    WHERE principal_id = ? AND name = ? ORDER BY version DESC LIMIT 1`).get(principal, name)
  if (base?.version !== version || !isEvaluationDigest(base.digest) || typeof base.manifest !== 'string'
    || createHash('sha256').update(base.manifest).digest('hex') !== base.digest) return undefined
  const excluded = holdoutInputs(db, principal, name, version, base.digest)
  if (excluded === undefined) return undefined

  const completed = `SELECT id, created_at, plan, observations FROM task_skill_evaluations_v1
    WHERE principal_id = ? AND name = ? AND version = ? AND status = 'completed' AND in_flight IS NULL`
  const receipts = evaluationId === undefined
    ? db.prepare(`${completed} ORDER BY created_at DESC, id DESC LIMIT ?`).iterate(principal, name, version, SKILL_EVALUATION_PAGE_SIZE)
    : db.prepare(`${completed} AND id = ?`).iterate(principal, name, version, evaluationId)
  for (const row of receipts) {
    const report = completedReport(row)
    if (report?.plan.name !== name || report.plan.version !== version || report.plan.candidateDigest !== base.digest) continue
    const suggestion = identifySkillReflection(report, excluded)
    if (suggestion !== undefined) return suggestion
  }
  return undefined
}
