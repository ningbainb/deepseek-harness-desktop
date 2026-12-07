import type { IncomingMessage, ServerResponse } from 'node:http'
import { parseRunFeedbackChange, TASK_RUN_FEEDBACK_PATH } from '../core/run-feedback.ts'
import { parseTaskReviewModeChange, TASK_REVIEW_STATS_PATH, TASK_SKILL_DRAFT_PATH } from '../core/task-review-stats.ts'
import { isLoopbackRequest } from './loopback-request.ts'
import { writeJson } from './private-json-response.ts'
import type { HostTaskStoreV3 } from './v3-file-store.ts'

const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u
const BODY_CAP_BYTES = 1024
const SKILL_DRAFT_CAP_BYTES = 128 * 1024

export type SkillDraftArchive = (input: { name: string; description: string; body: string }) => Uint8Array

function isTrustedReviewRequest(request: IncomingMessage): boolean {
  return isLoopbackRequest(request) && (request.method !== 'POST' || request.headers.origin !== undefined)
}

async function readReviewObject(request: IncomingMessage, maxBytes = BODY_CAP_BYTES): Promise<Record<string, unknown> | undefined> {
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

export function makeTaskBoardRunFeedbackRoute(
  store: HostTaskStoreV3,
  reviewOwner: (sessionId: string) => string | undefined,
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
) {
  return {
    kind: 'exact' as const,
    path: TASK_REVIEW_STATS_PATH,
    async handler(request: IncomingMessage, response: ServerResponse): Promise<void> {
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
      const result = await store.taskReviewStats(reviewOwner, change)
      if (result.status === 'unavailable') writeJson(response, 404, { code: 'task-review-unavailable' })
      else if (result.status === 'conflict') writeJson(response, 409, { code: 'task-review-conflict', current: result.stats })
      else writeJson(response, 200, {
        ...result.stats,
        ...(result.stats.repeatedTasks?.length && canExportSkillDraft() ? { canExportSkillDraft: true } : {}),
      })
    },
  }
}

export function makeTaskBoardSkillDraftRoute(
  store: HostTaskStoreV3,
  reviewOwner: () => string | undefined,
  buildArchive: () => SkillDraftArchive | undefined,
) {
  return {
    kind: 'exact' as const,
    path: TASK_SKILL_DRAFT_PATH,
    async handler(request: IncomingMessage, response: ServerResponse): Promise<void> {
      if (!isTrustedReviewRequest(request)) {
        writeJson(response, 403, { code: 'forbidden' })
        return
      }
      if (request.method !== 'POST') {
        writeJson(response, 405, { code: 'method-not-allowed' })
        return
      }
      const input = await readReviewObject(request, SKILL_DRAFT_CAP_BYTES)
      const { taskId, revision, name, description, body } = input ?? {}
      if (input === undefined || Object.keys(input).length !== 5 || typeof taskId !== 'string' || !ID_PATTERN.test(taskId)
        || typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 0
        || typeof name !== 'string' || name.length > 64 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(name)
        || typeof description !== 'string' || typeof body !== 'string') {
        writeJson(response, 400, { code: 'invalid-skill-draft' })
        return
      }
      const principal = reviewOwner()
      if (principal === undefined) {
        writeJson(response, 404, { code: 'task-review-unavailable' })
        return
      }
      const result = await store.taskReviewStats(() => reviewOwner() === principal ? principal : undefined)
      if (result.status !== 'ok' || reviewOwner() !== principal || result.stats.revision !== revision
        || result.stats.mode === 'off' || !result.stats.repeatedTasks?.some(task => task.taskId === taskId)) {
        writeJson(response, 409, { code: 'task-review-changed' })
        return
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
      response.writeHead(200, {
        'content-type': 'application/zip',
        'cache-control': 'no-store',
        'referrer-policy': 'no-referrer',
        'content-disposition': 'attachment; filename="' + name + '-draft.zip"',
      })
      response.end(Buffer.from(bytes))
    },
  }
}
