import { TASK_SKILL_DISTILLATION_PATH } from '../core/skill-distillation.ts'
import { prepareSkillDistillation, type SkillDistillationSource } from './prepare-skill-distillation.ts'
import { writeJson } from './private-json-response.ts'
import { isReviewLedgerId, isTrustedReviewRequest, readReviewObject, type SkillDraftArtifacts } from './run-feedback-route.ts'
import type { SkillDistillationRun } from './skill-opportunities-sqlite.ts'
import type { HostTaskStoreV3 } from './v3-file-store.ts'
import type { WebRoute } from './v3-routes.ts'

export type { SkillDistillationSource } from './prepare-skill-distillation.ts'

export function makeTaskBoardSkillDistillationRoute(
  store: HostTaskStoreV3,
  reviewOwner: () => string | undefined,
  resolveSource: () => SkillDistillationSource | undefined,
  canReadRun: (principal: string, run: SkillDistillationRun) => boolean,
  resolveArtifacts: () => SkillDraftArtifacts | undefined,
): WebRoute {
  const inFlight = new Set<string>()
  return {
    kind: 'exact', path: TASK_SKILL_DISTILLATION_PATH,
    async handler(request, response, peer) {
      if (peer?.principal.kind !== 'owner' || !isTrustedReviewRequest(request)) return writeJson(response, 403, { code: 'forbidden' })
      if (request.method !== 'POST') return writeJson(response, 405, { code: 'method-not-allowed' })
      const principal = reviewOwner()
      if (principal === undefined) return writeJson(response, 403, { code: 'forbidden' })
      const input = await readReviewObject(request)
      const { taskId, revision, locale, approved } = input ?? {}
      if (input === undefined || Object.keys(input).length !== 4 || !isReviewLedgerId(taskId) || typeof revision !== 'number'
        || !Number.isSafeInteger(revision) || revision <= 0 || (locale !== 'zh' && locale !== 'en') || approved !== true) {
        return writeJson(response, 400, { code: 'invalid-skill-distillation' })
      }
      if (request.aborted || response.destroyed) return
      const unavailable = () => writeJson(response, 503, { code: 'skill-distillation-unavailable' })
      const changed = () => writeJson(response, 409, { code: 'task-review-changed' })
      if (inFlight.has(principal)) {
        if (!resolveSource() || !resolveArtifacts()) return unavailable()
        return writeJson(response, 409, { code: 'skill-distillation-busy' })
      }

      const connection = new AbortController()
      const disconnect = () => connection.abort()
      request.once('aborted', disconnect)
      response.once('close', disconnect)
      inFlight.add(principal)
      const signal = AbortSignal.any([connection.signal, AbortSignal.timeout(8_000)])
      try {
        const result = await prepareSkillDistillation(store, {
          owner: reviewOwner, principal, taskId, revision, locale, signal, resolveSource, canReadRun, resolveArtifacts,
        })
        if (connection.signal.aborted || response.destroyed) return
        if (signal.aborted) return unavailable()
        switch (result.kind) {
          case 'ready': return reviewOwner() === principal ? writeJson(response, 200, result.reply) : changed()
          case 'unavailable': return unavailable()
          case 'changed': return changed()
          case 'insufficient': return writeJson(response, 422, { code: 'skill-distillation-no-evidence' })
        }
      } catch {
        if (!connection.signal.aborted && !response.destroyed) return unavailable()
      } finally {
        inFlight.delete(principal)
        request.off('aborted', disconnect)
        response.off('close', disconnect)
      }
    },
  }
}
