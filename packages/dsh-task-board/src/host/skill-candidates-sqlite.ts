import { createHash } from 'node:crypto'
import type { DatabaseSync, SQLOutputValue } from 'node:sqlite'
import {
  SKILL_CANDIDATE_PAGE_SIZE, type SkillCandidateRequest, type SkillCandidateResult, type SkillCandidateSummary,
} from '../core/skill-candidates.ts'
import type { SkillReflectionSuggestion } from '../core/skill-reflection.ts'
import { transaction } from './private-sqlite.ts'
import type { ReadSkillDistillation } from './skill-opportunities-sqlite.ts'
import { readSkillReflection } from './skill-reflection-sqlite.ts'
import type { SkillOptimizationLedger } from './skill-optimization-sqlite.ts'
import { TASK_REVIEW_RETENTION_MS, type openTaskReviewStats } from './task-review-stats-sqlite.ts'

function digestOf(manifest: string): string {
  return createHash('sha256').update(manifest).digest('hex')
}

function summary(row: Record<string, SQLOutputValue>, sourceCount: number): SkillCandidateSummary {
  return {
    taskId: String(row.task_id), name: String(row.name), version: Number(row.version),
    createdAt: Number(row.created_at), description: String(row.description), reason: String(row.reason),
    digest: String(row.digest), sourceCount,
  }
}

export function openSkillCandidatesSqlite(db: DatabaseSync, review: ReturnType<typeof openTaskReviewStats>, optimization?: SkillOptimizationLedger) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS task_skill_candidates_v1 (
      principal_id TEXT NOT NULL, name TEXT NOT NULL, version INTEGER NOT NULL CHECK (version > 0),
      task_id TEXT NOT NULL, created_at INTEGER NOT NULL, description TEXT NOT NULL, reason TEXT NOT NULL,
      manifest TEXT NOT NULL, body_offset INTEGER NOT NULL, digest TEXT NOT NULL,
      PRIMARY KEY (principal_id, name, version)
    ) WITHOUT ROWID, STRICT;
    CREATE INDEX IF NOT EXISTS task_skill_candidates_recent
      ON task_skill_candidates_v1(principal_id, created_at DESC, name, version DESC);
    CREATE TABLE IF NOT EXISTS task_skill_candidate_sources_v1 (
      principal_id TEXT NOT NULL, name TEXT NOT NULL, version INTEGER NOT NULL, review_sequence INTEGER NOT NULL,
      PRIMARY KEY (principal_id, name, version, review_sequence),
      FOREIGN KEY (principal_id, name, version) REFERENCES task_skill_candidates_v1 ON DELETE CASCADE,
      FOREIGN KEY (review_sequence) REFERENCES task_review_sources_v1(sequence) ON DELETE CASCADE
    ) WITHOUT ROWID, STRICT;
    CREATE INDEX IF NOT EXISTS task_skill_candidate_sources_review
      ON task_skill_candidate_sources_v1(review_sequence);
    CREATE TABLE IF NOT EXISTS task_skill_distillation_proofs_v1 (
      principal_id TEXT NOT NULL, name TEXT NOT NULL, version INTEGER NOT NULL, proof TEXT NOT NULL,
      PRIMARY KEY (principal_id, name, version),
      FOREIGN KEY (principal_id, name, version) REFERENCES task_skill_candidates_v1 ON DELETE CASCADE
    ) WITHOUT ROWID, STRICT;
    CREATE TABLE IF NOT EXISTS task_skill_candidate_reflections_v1 (
      principal_id TEXT NOT NULL, name TEXT NOT NULL, version INTEGER NOT NULL,
      evaluation_id TEXT NOT NULL, base_version INTEGER NOT NULL CHECK (base_version > 0 AND base_version = version - 1),
      kind TEXT NOT NULL,
      PRIMARY KEY (principal_id, name, version),
      FOREIGN KEY (principal_id, name, version) REFERENCES task_skill_candidates_v1 ON DELETE CASCADE,
      FOREIGN KEY (principal_id, name, base_version) REFERENCES task_skill_candidates_v1,
      FOREIGN KEY (principal_id, evaluation_id) REFERENCES task_skill_evaluations_v1
    ) WITHOUT ROWID, STRICT;
  `)
  const history = db.prepare(`
    SELECT task_id, name, version, created_at, description, reason, digest FROM task_skill_candidates_v1
    WHERE principal_id = ? ORDER BY created_at DESC, name, version DESC LIMIT ? OFFSET ?
  `)
  const latest = db.prepare(`
    SELECT task_id, version, digest, reason FROM task_skill_candidates_v1
    WHERE principal_id = ? AND name = ? ORDER BY version DESC LIMIT 1
  `)
  const detail = db.prepare('SELECT * FROM task_skill_candidates_v1 WHERE principal_id = ? AND name = ? AND version = ?')
  const liveSources = `
    FROM task_skill_candidate_sources_v1 c JOIN task_review_sources_v1 s
      ON s.sequence = c.review_sequence AND s.principal_id = c.principal_id
    WHERE c.principal_id = ? AND c.name = ? AND c.version = ? AND s.reviewed_at BETWEEN ? AND ?
  `
  const countSources = db.prepare(`SELECT count(*) AS count ${liveSources}`)
  const readSources = db.prepare(`SELECT s.sequence, s.execution_id, s.source_version, s.feedback_revision ${liveSources} ORDER BY s.sequence`)
  const insert = db.prepare(`
    INSERT INTO task_skill_candidates_v1
      (principal_id, name, version, task_id, created_at, description, reason, manifest, body_offset, digest)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `)
  const linkSource = db.prepare('INSERT INTO task_skill_candidate_sources_v1 VALUES (?, ?, ?, ?)')
  const committedProof = db.prepare('SELECT proof FROM task_skill_distillation_proofs_v1 WHERE principal_id = ? AND name = ? AND version = ?')
  const saveProof = db.prepare('INSERT INTO task_skill_distillation_proofs_v1 VALUES (?, ?, ?, ?)')
  const committedReflection = db.prepare(`SELECT evaluation_id, base_version FROM task_skill_candidate_reflections_v1
    WHERE principal_id = ? AND name = ? AND version = ?`)

  function read(principal: string, now: number, request: Exclude<SkillCandidateRequest, { kind: 'save' }>): SkillCandidateResult {
    const since = now - TASK_REVIEW_RETENTION_MS
    db.exec('BEGIN')
    try {
      const result = request.kind === 'list'
        ? page(principal, request.offset, since, now)
        : version(principal, request.name, request.version, since, now)
      db.exec('COMMIT')
      return result
    } catch (error) { db.exec('ROLLBACK'); throw error }
  }

  function page(principal: string, offset: number, since: number, now: number): SkillCandidateResult {
    const rows = history.all(principal, SKILL_CANDIDATE_PAGE_SIZE + 1, offset)
    const versions = rows.slice(0, SKILL_CANDIDATE_PAGE_SIZE).map(row => summary(row,
      Number(countSources.get(principal, row.name, row.version, since, now)?.count)))
    return { status: 'page', page: { versions, hasMore: rows.length > SKILL_CANDIDATE_PAGE_SIZE } }
  }

  function version(principal: string, name: string, requested: number, since: number, now: number): SkillCandidateResult {
    const row = detail.get(principal, name, requested)
    if (row === undefined) return { status: 'unavailable' }
    const manifest = String(row.manifest)
    if (digestOf(manifest) !== row.digest) throw new Error('Invalid skill candidate digest')
    const sources = readSources.all(principal, name, requested, since, now).map(source => ({
      executionId: String(source.execution_id), sourceVersion: String(source.source_version), reviewRevision: Number(source.feedback_revision),
    }))
    return { status: 'detail', candidate: {
      ...summary(row, sources.length), latestVersion: Number(latest.get(principal, name)?.version),
      manifest, body: manifest.slice(Number(row.body_offset), -1), sources,
    } }
  }

  function save(principal: string, now: number, request: Extract<SkillCandidateRequest, { kind: 'save' }>,
    readDistillation?: ReadSkillDistillation): SkillCandidateResult {
    return transaction(db, () => {
      const { taskId, revision, baseVersion, name, description, manifest, bodyOffset, reason, sourceProof, reflectionEvaluationId } = request
      if (sourceProof !== undefined && reflectionEvaluationId !== undefined) return { status: 'review-changed' }
      if (request.optimizationId !== undefined && !optimization?.canSave(principal, now, request)) return { status: 'review-changed' }
      let sourceSequences = review.acceptedSourceSequences(principal, taskId, revision, now)
      if (sourceSequences.length < 2) return { status: 'review-changed' }
      const current = latest.get(principal, name)
      const currentVersion = Number(current?.version ?? 0)
      const digest = digestOf(manifest)
      const sameDraft = current?.task_id === taskId && current.digest === digest
      if (baseVersion !== currentVersion) {
        if (currentVersion === baseVersion + 1 && sameDraft && current.reason === reason
          && (sourceProof === undefined || committedProof.get(principal, name, currentVersion)?.proof === sourceProof)) {
          const committed = committedReflection.get(principal, name, currentVersion)
          const sameReflection = reflectionEvaluationId === undefined ? committed === undefined
            : committed?.evaluation_id === reflectionEvaluationId && committed.base_version === baseVersion
          if (sameReflection) return { status: 'saved', version: currentVersion }
        }
        return { status: 'conflict', currentVersion }
      }
      if (sourceProof !== undefined) {
        const evidence = readDistillation?.(principal, taskId, revision, now)
        if (evidence?.proof !== sourceProof || (evidence.candidate?.version ?? 0) !== baseVersion
          || (evidence.candidate !== undefined && evidence.candidate.name !== name)) return { status: 'review-changed' }
        sourceSequences = evidence.sequences
      }
      let reflection: SkillReflectionSuggestion | undefined
      if (reflectionEvaluationId !== undefined) {
        if (current?.task_id !== taskId || current.digest === digest) return { status: 'review-changed' }
        reflection = readSkillReflection(db, principal, name, baseVersion, reflectionEvaluationId)
        if (reflection === undefined) return { status: 'review-changed' }
      }
      if (sameDraft) {
        const existing = readSources.all(principal, name, currentVersion, now - TASK_REVIEW_RETENTION_MS, now)
        if (existing.length === sourceSequences.length && existing.every((row, index) => Number(row.sequence) === sourceSequences[index])) {
          return { status: 'saved', version: currentVersion }
        }
      }
      const next = currentVersion + 1
      insert.run(principal, name, next, taskId, now, description, reason, manifest, bodyOffset, digest)
      for (const sequence of sourceSequences) linkSource.run(principal, name, next, sequence)
      if (sourceProof !== undefined) saveProof.run(principal, name, next, sourceProof)
      if (reflection !== undefined) {
        // Evaluation tables open after the candidate tables in the worker.
        db.prepare(`INSERT INTO task_skill_candidate_reflections_v1
          (principal_id, name, version, evaluation_id, base_version, kind) VALUES (?, ?, ?, ?, ?, ?)`)
          .run(principal, name, next, reflection.evaluationId, baseVersion, reflection.kind)
      }
      if (request.optimizationId !== undefined) optimization!.saveCandidate(principal, request.optimizationId, next)
      return { status: 'saved', version: next }
    })
  }

  return (principal: string, now: number, request: SkillCandidateRequest, readDistillation?: ReadSkillDistillation): SkillCandidateResult => request.kind === 'save'
    ? save(principal, now, request, readDistillation) : read(principal, now, request)
}
