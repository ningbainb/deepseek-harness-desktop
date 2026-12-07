import { createHash } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import type { RunFeedbackDecision } from '../core/run-feedback.ts'
import { taskExecutionPrompt, type TaskRecord } from '../core/tasks.ts'
import type { SkillOpportunity } from '../core/task-review-stats.ts'
import type { RunFeedbackSource } from './run-feedback-source.ts'

export interface VerifiedTaskReview {
  source: RunFeedbackSource
  sequence: number
  decision: Exclude<RunFeedbackDecision, null>
}

interface SkillOpportunitySelection {
  opportunity: SkillOpportunity
  accepted: VerifiedTaskReview[]
}

export interface SkillDistillationRun {
  sessionId: string
  workspaceId: string
  requestId: string
  promptDigest: string
  afterSeq: number
  startedAt: number
  finishedAt: number
}

export interface SkillDistillationEvidence {
  proof: string
  runs: SkillDistillationRun[]
  sequences: number[]
  candidate?: SkillOpportunity['candidate']
}

export type ReadSkillDistillation = (principal: string, taskId: string, revision: number, now: number) => SkillDistillationEvidence | undefined

export function selectDistillationEvidence(principal: string, taskId: string, revision: number, selection: SkillOpportunitySelection): SkillDistillationEvidence | undefined {
  const { accepted, opportunity: { candidate } } = selection
  const chosen = accepted.slice().sort((left, right) => right.source.finishedAt - left.source.finishedAt || right.sequence - left.sequence)
    .slice(0, 2).sort((left, right) => left.sequence - right.sequence)
  const runs = chosen.flatMap(({ source }): SkillDistillationRun[] => {
    const { sessionId, workspaceId, executionId, promptDigest, afterSeq, startedAt, finishedAt } = source
    return workspaceId === undefined || promptDigest === undefined || afterSeq === undefined ? [] : [
      { sessionId, workspaceId, requestId: executionId, promptDigest, afterSeq, startedAt, finishedAt },
    ]
  })
  if (runs.length !== 2) return undefined
  const sequences = chosen.map(({ sequence }) => sequence)
  const proof = createHash('sha256').update(JSON.stringify(['distillation-v1', principal, taskId, revision, candidate, sequences, runs])).digest('hex')
  return { proof, runs, sequences, ...(candidate === undefined ? {} : { candidate }) }
}

export function openSkillOpportunitiesSqlite(db: DatabaseSync) {
  db.exec(`CREATE INDEX IF NOT EXISTS task_skill_candidates_task
    ON task_skill_candidates_v1(principal_id, task_id, name, version DESC)`)
  const lineages = db.prepare(`
    SELECT c.name, c.version, c.digest, c.created_at, (
      SELECT max(n.version) FROM task_skill_candidates_v1 n
      WHERE n.principal_id = c.principal_id AND n.name = c.name
    ) AS latest_version
    FROM task_skill_candidates_v1 c
    WHERE c.principal_id = ? AND c.task_id = ? AND c.version = (
      SELECT max(t.version) FROM task_skill_candidates_v1 t
      WHERE t.principal_id = c.principal_id AND t.name = c.name AND t.task_id = c.task_id
    ) ORDER BY c.name LIMIT 2
  `)
  const links = db.prepare(`SELECT review_sequence FROM task_skill_candidate_sources_v1
    WHERE principal_id = ? AND name = ? AND version = ?`)

  return function findOpportunity(principal: string, task: TaskRecord, reviews: readonly VerifiedTaskReview[]): SkillOpportunitySelection | undefined {
    const latest = task.executions.at(-1)
    const workspace = latest?.workspaceId
    if (typeof workspace !== 'string' || workspace.trim() === '') return undefined
    const digest = createHash('sha256').update(taskExecutionPrompt(task)).digest('hex')
    if (latest?.promptDigest !== digest) return undefined
    const matching = reviews.filter(({ source }) => source.workspaceId === workspace && source.promptDigest === digest)
    const accepted = matching.filter(review => review.decision === 'accepted')
    if (accepted.length < 2) return undefined
    const mostRecent = Math.max(...accepted.map(({ source }) => source.finishedAt))
    if (matching.some(({ decision, source }) => decision === 'needs-work' && source.finishedAt >= mostRecent)) return undefined

    const candidates = lineages.all(principal, task.id)
    if (candidates.length === 0) return { opportunity: { accepted: accepted.length }, accepted }
    const candidate = candidates[0]!
    if (candidates.length !== 1 || candidate.version !== candidate.latest_version || mostRecent <= Number(candidate.created_at)) return undefined
    const linked = new Set(links.all(principal, candidate.name, candidate.version).map(row => Number(row.review_sequence)))
    if (!accepted.some(({ sequence }) => linked.has(sequence))) return undefined
    return { opportunity: { accepted: accepted.length,
      candidate: { name: String(candidate.name), version: Number(candidate.version), digest: String(candidate.digest) } }, accepted }
  }
}
