import { DELIVERY_PATH, DELIVERY_TERMS_LIMIT, parseDeliveryChecklist } from '../core/delivery.ts'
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
  store: Pick<HostTaskStoreV3, 'deliverySource'> & Partial<Pick<HostTaskStoreV3, 'deliveryChecklist' | 'forgetDeliveryChecks'>>, services: DeliveryServices,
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
      if (!isReviewLedgerId(taskId)) return writeJson(response, 400, { code: 'invalid-run' })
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
        if (request.aborted || response.destroyed || signal.aborted) return
        if (fields.has('forget')) {
          const token = body?.forget
          if (fields.size !== 2 || fields.get('forget') !== '1' || (request.method === 'POST'
            && (!body || Object.keys(body).length !== 1 || typeof token !== 'string' || !/^[a-f0-9]{64}$/u.test(token)))) {
            return writeJson(response, 400, { code: 'invalid-removal' })
          }
          const result = await store.forgetDeliveryChecks?.(taskId, principal,
            scope => !signal.aborted && services.owner() === principal && services.canReadRun(principal, scope),
            typeof token === 'string' ? token : undefined)
          if (!result || signal.aborted || services.owner() !== principal) return unavailable()
          if (result === 'conflict') return writeJson(response, 409, { code: 'checklist-changed' })
          return writeJson(response, 200, result === 'forgotten' ? { forgotten: true } : { forget: result })
        }
        if (!isReviewLedgerId(executionId) || !version) return writeJson(response, 400, { code: 'invalid-run' })
        const approval = parseApproval(body)
        const save = body && Object.keys(body).length === 2 && typeof body.proof === 'string'
          ? parseDeliveryChecklist(body.checklist) : undefined
        if (request.method === 'POST' && !approval && !save) return writeJson(response, 400, { code: 'approval-required' })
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
            && live.promptDigest === source.promptDigest && live.afterSeq === source.afterSeq && live.generation === source.generation
        }
        // Only the digest leaves the host. A different owner or restored task cannot replay the proof.
        const anchor = { ...source, principal }
        const evidence = await readDeliveryEvidence(services.history, anchor, allowed, signal)
        if (!evidence || !await current()) return unavailable()
        if (body && body.proof !== evidence.proof) return writeJson(response, 409, { code: 'delivery-changed' })
        if (save) {
          const checklist = await store.deliveryChecklist?.(source, principal, save)
          if (!checklist || !allowed()) return unavailable()
          if (checklist === 'conflict') return writeJson(response, 409, { code: 'checklist-changed' })
          return writeJson(response, 200, { checklist })
        }
        if (!approval) {
          const checklist = await store.deliveryChecklist?.(source, principal)
          if (!allowed()) return unavailable()
          const providers = services.model()?.providers().filter(isEvaluationKey) ?? []
          return writeJson(response, 200, { evidence, providers, checklist })
        }
        const model = services.model()
        const allowance = services.budget(principal)
        if (!model?.providers().includes(approval.provider) || !allowance) return unavailable()
        const canReview = () => allowed() && services.model() === model
        const report = await reviewDelivery(evidence, approval, model, {
          admit: async request => {
            if (!canReview() || !await current()) return 'unavailable'
            const admission = await allowance.admit(request)
            if (admission !== 'admitted') return admission
            // Once reserved, this request needs a terminal receipt even when the
            // ledger becomes unreadable during the second authorization check.
            try {
              if (canReview() && await current() && canReview()) return admission
            } catch { /* A lost ledger cannot authorize sending the text. */ }
            await allowance.settle({ id: request.id, outcome: 'cancelled' })
            return 'unavailable'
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
