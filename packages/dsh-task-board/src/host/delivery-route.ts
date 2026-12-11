import { DELIVERY_PATH, DELIVERY_TERMS_LIMIT } from '../core/delivery.ts'
import { isEvaluationKey, isEvaluationModel } from '../core/skill-evaluation.ts'
import type { RoutineModelBudgetSource } from '../core/task-scheduler-contract.ts'
import { readDeliveryEvidence, type DeliveryHistory } from './delivery-evidence.ts'
import { reviewDelivery, type DeliveryApproval } from './delivery-review.ts'
import { writeJson } from './private-json-response.ts'
import { isReviewLedgerId, isTrustedReviewRequest, readReviewObject } from './run-feedback-route.ts'
import type { SkillEvaluationModel } from './skill-evaluation-route.ts'
import type { HostTaskStoreV3 } from './v3-file-store.ts'
import type { WebRoute } from './v3-routes.ts'

interface DeliveryServices {
  owner(): string | undefined
  canReadRun(principal: string, scope: { sessionId: string; workspaceId: string }): boolean
  history: DeliveryHistory
  model(): SkillEvaluationModel | undefined
  budget: RoutineModelBudgetSource
  lifetime: AbortSignal
}

function parseApproval(body: Record<string, unknown> | undefined): DeliveryApproval | undefined {
  if (body?.approved !== true || Object.keys(body).length !== 9) return
  const { id, provider, model, repair, json, terms, locale } = body
  if (!isReviewLedgerId(id) || !isEvaluationKey(provider) || !isEvaluationModel(model)
    || typeof repair !== 'boolean' || typeof json !== 'boolean' || typeof terms !== 'string'
    || terms.length > DELIVERY_TERMS_LIMIT || (locale !== 'en' && locale !== 'zh')) return
  return { id, provider, model, repair, json, terms, locale }
}

/** Local preview first. A paid review rereads the same evidence and checks its digest. */
export function makeDeliveryRoute(
  store: Pick<HostTaskStoreV3, 'deliverySource'>, services: DeliveryServices,
): WebRoute {
  const busy = new Set<string>()
  return {
    kind: 'exact', path: DELIVERY_PATH,
    async handler(request, response, peer) {
      if (peer?.principal.kind !== 'owner' || !isTrustedReviewRequest(request)) return writeJson(response, 403, { code: 'forbidden' })
      if (request.method !== 'GET' && request.method !== 'POST') return writeJson(response, 405, { code: 'method-not-allowed' })
      const fields = new URL(request.url ?? '/', 'http://127.0.0.1').searchParams
      const taskId = fields.get('taskId')
      const executionId = fields.get('executionId')
      const version = fields.get('sourceVersion')
      if (!isReviewLedgerId(taskId) || !isReviewLedgerId(executionId) || !version) return writeJson(response, 400, { code: 'invalid-run' })
      const unavailable = () => { if (!response.destroyed) writeJson(response, 404, { code: 'delivery-unavailable' }) }
      const principal = services.owner()
      if (!principal) return unavailable()
      const connection = new AbortController()
      const disconnect = () => connection.abort()
      request.once('aborted', disconnect)
      response.once('close', disconnect)
      const signal = AbortSignal.any([connection.signal, services.lifetime, AbortSignal.timeout(120_000)])
      let locked = false
      try {
        const body = request.method === 'POST' ? await readReviewObject(request, 4096) : undefined
        const approval = parseApproval(body)
        if (request.method === 'POST' && !approval) return writeJson(response, 400, { code: 'approval-required' })
        if (request.aborted || response.destroyed || signal.aborted) return
        if (approval) {
          if (busy.has(principal)) return writeJson(response, 409, { code: 'delivery-busy' })
          busy.add(principal)
          locked = true
        }
        const key = { taskId, executionId }
        const source = await store.deliverySource(key)
        if (!source?.workspaceId || source.sourceVersion !== version) return unavailable()
        const scope = { sessionId: source.sessionId, workspaceId: source.workspaceId }
        const allowed = () => !signal.aborted && services.owner() === principal && services.canReadRun(principal, scope)
        const current = async () => {
          const live = await store.deliverySource(key)
          return allowed() && live?.sourceVersion === version && live.workspaceId === source.workspaceId
            && live.promptDigest === source.promptDigest && live.afterSeq === source.afterSeq
        }
        const evidence = await readDeliveryEvidence(services.history, source, allowed, signal)
        if (!evidence || !await current()) return unavailable()
        if (!approval) {
          const providers = services.model()?.providers().filter(isEvaluationKey) ?? []
          return writeJson(response, 200, { evidence, providers })
        }
        if (body?.proof !== evidence.proof) return writeJson(response, 409, { code: 'delivery-changed' })
        const model = services.model()
        const allowance = services.budget(principal)
        if (!model?.providers().includes(approval.provider) || !allowance) return unavailable()
        const canReview = () => allowed() && services.model() === model
        const report = await reviewDelivery(evidence, approval, model, {
          admit: async request => {
            if (!canReview() || !await current()) return 'unavailable'
            const admission = await allowance.admit(request)
            if (admission === 'admitted' && (!canReview() || !await current())) {
              await allowance.settle({ id: request.id, outcome: 'cancelled' })
              return 'unavailable'
            }
            return admission
          },
          settle: receipt => allowance.settle(receipt),
        }, source, canReview, signal)
        if (!canReview() || !await current()) return unavailable()
        writeJson(response, 200, report)
      } catch { unavailable() }
      finally {
        if (locked) busy.delete(principal)
        request.off('aborted', disconnect)
        response.off('close', disconnect)
      }
    },
  }
}
