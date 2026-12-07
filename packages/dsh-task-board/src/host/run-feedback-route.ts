import type { IncomingMessage, ServerResponse } from 'node:http'
import { parseRunFeedbackChange, TASK_RUN_FEEDBACK_PATH, type RunFeedbackChange } from '../core/run-feedback.ts'
import { isLoopbackRequest } from './loopback-request.ts'
import { writeJson } from './private-json-response.ts'
import type { HostTaskStoreV3 } from './v3-file-store.ts'

const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u
const BODY_CAP_BYTES = 1024

async function readChange(request: IncomingMessage): Promise<RunFeedbackChange | undefined> {
  const chunks: Buffer[] = []
  let bytes = 0
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array)
    bytes += buffer.length
    if (bytes > BODY_CAP_BYTES) return undefined
    chunks.push(buffer)
  }
  try {
    const value: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    const change = parseRunFeedbackChange(value)
    return change !== undefined && Object.keys(value as object).length === 3 ? change : undefined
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
      if (!isLoopbackRequest(request) || request.method === 'POST' && request.headers.origin === undefined) {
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
      let change: RunFeedbackChange | undefined
      if (request.method === 'POST') {
        if (request.headers['content-type']?.split(';')[0]?.trim() === 'application/json') change = await readChange(request)
        if (change === undefined) {
          writeJson(response, 400, { code: 'invalid-run-feedback' })
          return
        }
      }
      const result = await store.runFeedback({ taskId, executionId }, reviewOwner, change)
      if (result.status === 'unavailable') writeJson(response, 404, { code: 'run-feedback-unavailable' })
      else if (result.status === 'conflict') writeJson(response, 409, { code: 'run-feedback-conflict', current: result.receipt })
      else writeJson(response, 200, result.receipt)
    },
  }
}
