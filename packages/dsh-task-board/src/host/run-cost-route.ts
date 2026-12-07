import type { DelegatedTaskCostSource } from '../core/delegated-cost.ts'
import { parseRunFeedbackChange } from '../core/run-feedback.ts'
import { combineTaskRunModelCost, TASK_RUN_COST_PATH } from '../core/task-run-cost.ts'
import { writeJson } from './private-json-response.ts'
import { isReviewLedgerId, isTrustedReviewRequest } from './run-feedback-route.ts'
import type { HostTaskStoreV3 } from './v3-file-store.ts'
import type { WebRoute } from './v3-routes.ts'

export function makeTaskBoardRunCostRoute(
  store: Pick<HostTaskStoreV3, 'readAcceptedTaskRunModelCost'>,
  sessionOwner: (sessionId: string) => string | undefined,
  readDelegated: () => DelegatedTaskCostSource | undefined,
): WebRoute {
  return {
    kind: 'exact', path: TASK_RUN_COST_PATH,
    async handler(request, response, peer) {
      if (peer?.principal.kind !== 'owner' || !isTrustedReviewRequest(request)) {
        return writeJson(response, 403, { code: 'forbidden' })
      }
      if (request.method !== 'GET') return writeJson(response, 405, { code: 'method-not-allowed' })
      const query = new URL(request.url ?? '/', 'http://127.0.0.1').searchParams
      const taskId = query.get('taskId')
      const executionId = query.get('executionId')
      const rawRevision = query.get('revision')
      const receipt = parseRunFeedbackChange({
        sourceVersion: query.get('sourceVersion'), revision: Number(rawRevision), decision: 'accepted',
      })
      if (!isReviewLedgerId(taskId) || !isReviewLedgerId(executionId) || rawRevision === null
        || !/^[1-9][0-9]*$/u.test(rawRevision) || receipt === undefined) {
        return writeJson(response, 400, { code: 'invalid-task-model-cost-target' })
      }
      const controller = await store.readAcceptedTaskRunModelCost({ taskId, executionId }, sessionOwner, {
        sourceVersion: receipt.sourceVersion, revision: receipt.revision,
      })
      if (response.destroyed) return
      if (controller === undefined) return writeJson(response, 404, { code: 'task-model-cost-unavailable' })
      if (controller === null) return writeJson(response, 200, null)
      let delegated
      try {
        delegated = readDelegated()?.(controller.sessionId, controller.messageId)
      } catch {
        // The controller receipt remains valid when optional delegated metering fails.
      }
      return writeJson(response, 200, combineTaskRunModelCost(controller.controller, delegated))
    },
  }
}
