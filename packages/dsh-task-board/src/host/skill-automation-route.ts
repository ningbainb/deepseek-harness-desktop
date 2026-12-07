import { TASK_SKILL_AUTOMATION_PATH, type SkillAutomationCommand, type SkillAutomationResult } from '../core/skill-automation.ts'
import { writeJson } from './private-json-response.ts'
import { isReviewLedgerId, isTrustedReviewRequest, readReviewObject } from './run-feedback-route.ts'
import type { SkillDistillationRun } from './skill-opportunities-sqlite.ts'
import type { HostTaskStoreV3 } from './v3-file-store.ts'
import type { WebRoute } from './v3-routes.ts'

function isSourceProof(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f0-9]{64}$/u.test(value)
}

export function makeTaskBoardSkillAutomationRoute(
  store: Pick<HostTaskStoreV3, 'skillAutomation' | 'skillDistillationEvidence'>,
  reviewOwner: () => string | undefined,
  available: () => boolean,
  canReadRun: (principal: string, run: SkillDistillationRun) => boolean,
): WebRoute {
  return {
    kind: 'exact', path: TASK_SKILL_AUTOMATION_PATH,
    async handler(request, response, peer) {
      if (peer?.principal.kind !== 'owner' || !isTrustedReviewRequest(request)) return writeJson(response, 403, { code: 'forbidden' })
      const principal = reviewOwner()
      if (principal === undefined) return writeJson(response, 403, { code: 'forbidden' })
      const owner = () => reviewOwner() === principal ? principal : undefined
      const invalid = () => writeJson(response, 400, { code: 'invalid-skill-automation' })
      const changed = () => writeJson(response, 409, { code: 'task-review-changed' })
      const unavailable = () => writeJson(response, 503, { code: 'skill-automation-unavailable' })
      const state = (result: SkillAutomationResult) => {
        if (result.kind === 'state') return writeJson(response, 200, { ...result.state, available: available() })
        if (result.kind === 'conflict') return writeJson(response, 409, { current: { ...result.state, available: available() } })
        return unavailable()
      }

      if (request.method === 'GET') {
        const query = new URL(request.url ?? '/', 'http://localhost').searchParams
        if (query.size === 0) return state(await store.skillAutomation(owner, { kind: 'state' }))
        const taskId = query.get('taskId')
        const sourceProof = query.get('sourceProof')
        if (query.size !== 2 || !isReviewLedgerId(taskId) || !isSourceProof(sourceProof)) return invalid()
        const prepared = await store.skillAutomation(owner, { kind: 'preview', taskId, sourceProof })
        if (prepared.kind !== 'preview') return changed()
        const current = await store.skillDistillationEvidence(owner, taskId, prepared.reviewRevision)
        if (current?.proof !== sourceProof || owner() === undefined || !current.runs.every(run => canReadRun(principal, run))) return changed()
        return writeJson(response, 200, prepared.reply)
      }

      if (request.method !== 'POST') return writeJson(response, 405, { code: 'method-not-allowed' })
      const input = await readReviewObject(request)
      const kind = input?.kind
      if (input?.kind === 'dismiss') {
        const { taskId, sourceProof } = input
        if (Object.keys(input).length !== 3 || !isReviewLedgerId(taskId) || !isSourceProof(sourceProof)) return invalid()
        const result = await store.skillAutomation(owner, { kind: 'dismiss', taskId, sourceProof })
        if (result.kind === 'unavailable') {
          const current = await store.skillAutomation(owner, { kind: 'state' })
          return current.kind === 'state' ? state({ kind: 'conflict', state: current.state }) : changed()
        }
        return result.kind === 'finished' ? state(await store.skillAutomation(owner, { kind: 'state' })) : state(result)
      }
      const { enabled, revision, locale } = input ?? {}
      if (kind !== 'settings' || input === undefined || Object.keys(input).length !== 4 || typeof enabled !== 'boolean'
        || typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 0 || (locale !== 'zh' && locale !== 'en')) return invalid()
      if (enabled && !available()) return unavailable()
      const command: SkillAutomationCommand = { kind, enabled, revision, locale }
      return state(await store.skillAutomation(() => !enabled || available() ? owner() : undefined, command))
    },
  }
}
