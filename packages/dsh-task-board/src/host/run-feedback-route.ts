import type { IncomingMessage, ServerResponse } from 'node:http'
import { parseRunFeedbackChange, TASK_RUN_FEEDBACK_PATH } from '../core/run-feedback.ts'
import { parseTaskReviewModeChange, TASK_REVIEW_STATS_PATH, TASK_SKILL_DRAFT_PATH, type TaskReviewStats } from '../core/task-review-stats.ts'
import { isSkillDraftName, TASK_SKILL_CANDIDATES_PATH, type SkillDraftInput } from '../core/skill-candidates.ts'
import { isEvaluationKey } from '../core/skill-evaluation.ts'
import { isLoopbackRequest } from './loopback-request.ts'
import { writeJson } from './private-json-response.ts'
import type { HostTaskStoreV3 } from './v3-file-store.ts'
import type { WebRoute } from './v3-routes.ts'

const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u
const BODY_CAP_BYTES = 1024
const SKILL_DRAFT_CAP_BYTES = 128 * 1024

export function isReviewLedgerId(value: unknown): value is string {
  return typeof value === 'string' && ID_PATTERN.test(value)
}

export type SkillDraftArchive = (input: SkillDraftInput) => Uint8Array
export interface SkillDraftArtifacts {
  format: (input: SkillDraftInput) => { path: string; text: string; description: string; bodyOffset: number }
  pack: (draft: { path: string; text: string }) => Uint8Array
}

export function isTrustedReviewRequest(request: IncomingMessage): boolean {
  return isLoopbackRequest(request) && (request.method !== 'POST' || request.headers.origin !== undefined)
}

export async function readReviewObject(request: IncomingMessage, maxBytes = BODY_CAP_BYTES): Promise<Record<string, unknown> | undefined> {
  if (request.headers['content-type']?.split(';')[0]?.trim().toLowerCase() !== 'application/json') return undefined
  const chunks: Buffer[] = []
  let bytes = 0
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array)
    bytes += buffer.length
    if (bytes > maxBytes) return undefined
    chunks.push(buffer)
  }
  try {
    const value: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : undefined
  } catch {
    return undefined
  }
}

function isRevision(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function writeSkillZip(response: ServerResponse, filename: string, bytes: Uint8Array): void {
  response.writeHead(200, {
    'content-type': 'application/zip',
    'cache-control': 'no-store',
    'referrer-policy': 'no-referrer',
    'content-disposition': 'attachment; filename="' + filename + '"',
  })
  response.end(Buffer.from(bytes))
}

export function makeTaskBoardRunFeedbackRoute(
  store: HostTaskStoreV3,
  reviewOwner: (sessionId: string) => string | undefined,
  releaseChanged?: () => void,
) {
  return {
    kind: 'exact' as const,
    path: TASK_RUN_FEEDBACK_PATH,
    async handler(request: IncomingMessage, response: ServerResponse): Promise<void> {
      if (!isTrustedReviewRequest(request)) {
        writeJson(response, 403, { code: 'forbidden' })
        return
      }
      if (request.method !== 'GET' && request.method !== 'POST') {
        writeJson(response, 405, { code: 'method-not-allowed' })
        return
      }
      const url = new URL(request.url ?? '/', 'http://127.0.0.1')
      const taskId = url.searchParams.get('taskId')
      const executionId = url.searchParams.get('executionId')
      if (taskId === null || executionId === null || !ID_PATTERN.test(taskId) || !ID_PATTERN.test(executionId)) {
        writeJson(response, 400, { code: 'invalid-run-feedback-target' })
        return
      }
      const body = request.method === 'POST' ? await readReviewObject(request) : undefined
      const change = body !== undefined && Object.keys(body).length === 3 ? parseRunFeedbackChange(body) : undefined
      if (request.method === 'POST' && change === undefined) {
        writeJson(response, 400, { code: 'invalid-run-feedback' })
        return
      }
      const result = await store.runFeedback({ taskId, executionId }, reviewOwner, change)
      if (result.status === 'ok' && result.skillReleaseChanged) releaseChanged?.()
      if (result.status === 'unavailable') writeJson(response, 404, { code: 'run-feedback-unavailable' })
      else if (result.status === 'conflict') writeJson(response, 409, { code: 'run-feedback-conflict', current: result.receipt })
      else writeJson(response, 200, result.receipt)
    },
  }
}

export function makeTaskBoardTaskReviewRoute(
  store: HostTaskStoreV3,
  reviewOwner: () => string | undefined,
  canExportSkillDraft: () => boolean = () => false,
  candidateSupport?: () => boolean,
  distillationSupport?: () => boolean,
  automationSupport?: () => boolean,
): WebRoute {
  const withCapabilities = (stats: TaskReviewStats, includeSkillOpportunities: boolean): TaskReviewStats => ({
    ...stats,
    ...(stats.repeatedTasks?.length && canExportSkillDraft() ? { canExportSkillDraft: true } : {}),
    ...(candidateSupport === undefined ? {} : { hasSkillCandidates: true, ...(candidateSupport() ? { canSaveSkillCandidate: true } : {}) }),
    ...(includeSkillOpportunities && stats.repeatedTasks?.some(task => task.skillOpportunity !== undefined) && distillationSupport?.()
      ? { canDistillSkill: true } : {}),
    ...(includeSkillOpportunities && automationSupport?.() ? { supportsSkillAutomation: true } : {}),
  })
  return {
    kind: 'exact' as const,
    path: TASK_REVIEW_STATS_PATH,
    async handler(request, response, peer): Promise<void> {
      if (!isTrustedReviewRequest(request)) {
        writeJson(response, 403, { code: 'forbidden' })
        return
      }
      if (request.method !== 'GET' && request.method !== 'POST') {
        writeJson(response, 405, { code: 'method-not-allowed' })
        return
      }
      const body = request.method === 'POST' ? await readReviewObject(request) : undefined
      const change = body !== undefined && Object.keys(body).length === 2 ? parseTaskReviewModeChange(body) : undefined
      if (request.method === 'POST' && change === undefined) {
        writeJson(response, 400, { code: 'invalid-task-review-settings' })
        return
      }
      const includeSkillOpportunities = peer?.principal.kind === 'owner'
        && new URL(request.url ?? '', 'http://localhost').searchParams.get('opportunities') === '1'
      const result = await store.taskReviewStats(reviewOwner, change, includeSkillOpportunities)
      if (result.status === 'unavailable') writeJson(response, 404, { code: 'task-review-unavailable' })
      else if (result.status === 'conflict') writeJson(response, 409, { code: 'task-review-conflict', current: withCapabilities(result.stats, includeSkillOpportunities) })
      else writeJson(response, 200, withCapabilities(result.stats, includeSkillOpportunities))
    },
  }
}

export function makeTaskBoardSkillDraftRoute(
  store: HostTaskStoreV3,
  reviewOwner: () => string | undefined,
  buildArchive: () => SkillDraftArchive | undefined,
): WebRoute {
  return {
    kind: 'exact' as const,
    path: TASK_SKILL_DRAFT_PATH,
    async handler(request, response, peer): Promise<void> {
      if (!isTrustedReviewRequest(request)) {
        writeJson(response, 403, { code: 'forbidden' })
        return
      }
      if (request.method !== 'POST') {
        writeJson(response, 405, { code: 'method-not-allowed' })
        return
      }
      const input = await readReviewObject(request, SKILL_DRAFT_CAP_BYTES)
      const { taskId, revision, name, description, body, sourceProof, baseVersion } = input ?? {}
      if (input === undefined || Object.keys(input).length !== (sourceProof === undefined ? 5 : 7) || !isReviewLedgerId(taskId)
        || (sourceProof !== undefined && (typeof sourceProof !== 'string' || !/^[a-f0-9]{64}$/u.test(sourceProof) || !isRevision(baseVersion)))
        || !isRevision(revision) || !isSkillDraftName(name)
        || typeof description !== 'string' || typeof body !== 'string') {
        writeJson(response, 400, { code: 'invalid-skill-draft' })
        return
      }
      const principal = reviewOwner()
      if (principal === undefined) {
        writeJson(response, 404, { code: 'task-review-unavailable' })
        return
      }
      const owner = () => reviewOwner() === principal ? principal : undefined
      if (sourceProof !== undefined) {
        if (peer?.principal.kind !== 'owner') return writeJson(response, 403, { code: 'forbidden' })
        const evidence = await store.skillDistillationEvidence(owner, taskId, revision)
        if (owner() === undefined || evidence?.proof !== sourceProof || (evidence.candidate?.version ?? 0) !== baseVersion
          || (evidence.candidate !== undefined && evidence.candidate.name !== name)) {
          return writeJson(response, 409, { code: 'task-review-changed' })
        }
      } else {
        const result = await store.taskReviewStats(owner)
        if (result.status !== 'ok' || owner() === undefined || result.stats.revision !== revision
          || result.stats.mode === 'off' || !result.stats.repeatedTasks?.some(task => task.taskId === taskId)) {
          return writeJson(response, 409, { code: 'task-review-changed' })
        }
      }
      const build = buildArchive()
      if (build === undefined) {
        writeJson(response, 503, { code: 'skill-draft-unavailable' })
        return
      }
      let bytes: Uint8Array
      try { bytes = build({ name, description, body }) }
      catch {
        writeJson(response, 400, { code: 'invalid-skill-draft' })
        return
      }
      writeSkillZip(response, `${name}-draft.zip`, bytes)
    },
  }
}

export function makeTaskBoardSkillCandidateRoute(
  store: HostTaskStoreV3,
  reviewOwner: () => string | undefined,
  resolveArtifacts: () => SkillDraftArtifacts | undefined,
): WebRoute {
  return {
    kind: 'exact' as const,
    path: TASK_SKILL_CANDIDATES_PATH,
    async handler(request, response, peer): Promise<void> {
      if (peer?.principal.kind !== 'owner' || !isTrustedReviewRequest(request)) return writeJson(response, 403, { code: 'forbidden' })
      if (request.method !== 'GET' && request.method !== 'POST') return writeJson(response, 405, { code: 'method-not-allowed' })
      const principal = reviewOwner()
      if (principal === undefined) return writeJson(response, 404, { code: 'skill-candidate-unavailable' })
      const owner = () => reviewOwner() === principal ? principal : undefined
      if (request.method === 'POST') {
        const artifacts = resolveArtifacts()
        if (artifacts === undefined) return writeJson(response, 503, { code: 'skill-candidate-unavailable' })
        const input = await readReviewObject(request, SKILL_DRAFT_CAP_BYTES)
        const { taskId, revision, baseVersion, name, description, body, reason, sourceProof, reflectionEvaluationId } = input ?? {}
        if (input === undefined || Object.keys(input).length !== 7 + Number(sourceProof !== undefined) + Number(reflectionEvaluationId !== undefined)
          || (sourceProof !== undefined && (typeof sourceProof !== 'string' || !/^[a-f0-9]{64}$/u.test(sourceProof)))
          || (reflectionEvaluationId !== undefined && (sourceProof !== undefined || !isEvaluationKey(reflectionEvaluationId) || baseVersion === 0))
          || !isReviewLedgerId(taskId)
          || !isRevision(revision) || !isRevision(baseVersion) || !isSkillDraftName(name)
          || typeof description !== 'string' || typeof body !== 'string'
          || typeof reason !== 'string' || reason.length > 512 || reason.trim() === ''
          || /[\p{Cc}\p{Cs}]/u.test(reason)) {
          return writeJson(response, 400, { code: 'invalid-skill-candidate' })
        }
        let draft: ReturnType<SkillDraftArtifacts['format']>
        try { draft = artifacts.format({ name, description, body }) }
        catch { return writeJson(response, 400, { code: 'invalid-skill-candidate' }) }
        const result = await store.skillCandidates(owner, {
          kind: 'save', taskId, revision, baseVersion, name, description: draft.description,
          manifest: draft.text, bodyOffset: draft.bodyOffset, reason: reason.trim(),
          ...(sourceProof === undefined ? {} : { sourceProof }),
          ...(reflectionEvaluationId === undefined ? {} : { reflectionEvaluationId }),
        })
        if (result.status === 'saved') return writeJson(response, 200, { version: result.version })
        if (result.status === 'conflict') return writeJson(response, 409, { code: 'skill-candidate-conflict', currentVersion: result.currentVersion })
        if (result.status === 'review-changed') return writeJson(response, 409, { code: 'task-review-changed' })
        return writeJson(response, 404, { code: 'skill-candidate-unavailable' })
      }
      const query = new URL(request.url ?? '/', 'http://127.0.0.1').searchParams
      const name = query.get('name')
      if (name === null && !query.has('version') && !query.has('download')) {
        const offset = Number(query.get('offset') ?? 0)
        if (!isRevision(offset)) return writeJson(response, 400, { code: 'invalid-skill-candidate' })
        const result = await store.skillCandidates(owner, { kind: 'list', offset })
        return result.status === 'page' ? writeJson(response, 200, result.page)
          : writeJson(response, 404, { code: 'skill-candidate-unavailable' })
      }
      const version = Number(query.get('version'))
      const download = query.get('download')
      if (!isSkillDraftName(name) || !isRevision(version) || version === 0 || (download !== null && download !== 'zip')) {
        return writeJson(response, 400, { code: 'invalid-skill-candidate' })
      }
      const result = await store.skillCandidates(owner, { kind: 'read', name, version })
      if (result.status !== 'detail') return writeJson(response, 404, { code: 'skill-candidate-unavailable' })
      if (download === 'zip') {
        const artifacts = resolveArtifacts()
        if (artifacts === undefined) return writeJson(response, 503, { code: 'skill-candidate-unavailable' })
        const bytes = artifacts.pack({ path: `${name}/SKILL.md`, text: result.candidate.manifest })
        return writeSkillZip(response, `${name}-v${version}.zip`, bytes)
      }
      writeJson(response, 200, result.candidate)
    },
  }
}
