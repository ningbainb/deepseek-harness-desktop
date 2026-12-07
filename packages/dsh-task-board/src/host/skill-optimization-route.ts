import { isSkillDraftName } from '../core/skill-candidates.ts'
import { isEvaluationKey, isEvaluationVersion, SKILL_EVALUATION_MAX_CASES, SKILL_EVALUATION_MAX_TEXT } from '../core/skill-evaluation.ts'
import { parseSkillOptimizationInput, TASK_SKILL_OPTIMIZATION_PATH } from '../core/skill-optimization.ts'
import { writeJson } from './private-json-response.ts'
import { isTrustedReviewRequest, readReviewObject } from './run-feedback-route.ts'
import { skillEvaluationCaseDigests } from './skill-evaluation-route.ts'
import { skillOptimizationDependencies, type SkillOptimizationContext } from './skill-optimization-runtime.ts'
import type { HostTaskStoreV3 } from './v3-file-store.ts'
import type { WebRoute } from './v3-routes.ts'

const approvalBodyCap = SKILL_EVALUATION_MAX_CASES * SKILL_EVALUATION_MAX_TEXT * 2 * 6 + 2048

export function makeTaskBoardSkillOptimizationRoute(
  store: Pick<HostTaskStoreV3, 'skillOptimization' | 'skillEvaluations' | 'skillReleases' | 'taskReviewStats'>,
  context: SkillOptimizationContext,
  backgroundEnabled: () => boolean,
): WebRoute {
  const available = () => backgroundEnabled() && skillOptimizationDependencies(context) !== undefined
  return {
    kind: 'exact', path: TASK_SKILL_OPTIMIZATION_PATH,
    async handler(request, response, peer) {
      if (peer?.principal.kind !== 'owner' || !isTrustedReviewRequest(request)) return writeJson(response, 403, { code: 'forbidden' })
      if (request.method !== 'GET' && request.method !== 'POST') return writeJson(response, 405, { code: 'method-not-allowed' })
      const principal = context.reviewOwner()
      if (principal === undefined) return writeJson(response, 404, { code: 'skill-optimization-unavailable' })
      const owner = () => context.reviewOwner() === principal ? principal : undefined
      const invalid = () => writeJson(response, 400, { code: 'invalid-skill-optimization' })
      const unavailable = () => writeJson(response, 503, { code: 'skill-optimization-unavailable' })
      const conflict = () => writeJson(response, 409, { code: 'skill-optimization-conflict' })

      if (request.method === 'GET') {
        const query = new URL(request.url ?? '/', 'http://127.0.0.1').searchParams
        const name = query.get('name')
        const version = Number(query.get('version'))
        if (!isSkillDraftName(name) || !isEvaluationVersion(version)) return invalid()
        const result = await store.skillOptimization(owner, { kind: 'status', name, version })
        return result.kind === 'status' ? writeJson(response, 200, { status: result.status, available: available() }) : unavailable()
      }

      const payload = await readReviewObject(request, approvalBodyCap)
      if (request.aborted || response.destroyed) return
      if (payload?.kind === 'cancel') {
        if (Object.keys(payload).length !== 2 || !isEvaluationKey(payload.id)) return invalid()
        const result = await store.skillOptimization(owner, { kind: 'cancel', id: payload.id })
        return result.kind === 'status' ? writeJson(response, 200, { status: result.status, available: available() }) : conflict()
      }

      if (payload?.kind !== 'arm') return invalid()
      const input = parseSkillOptimizationInput(payload)
      if (input === undefined) return invalid()
      const dependencies = skillOptimizationDependencies(context)
      if (!backgroundEnabled() || dependencies === undefined) return unavailable()
      const { model } = dependencies
      if (!model.providers().includes(input.provider)) return invalid()
      let authorizationKey: string | undefined
      try {
        const previous = model.authorizationKey?.(input.provider, input.model)
        if (!(await model.models(input.provider)).includes(input.model)) return invalid()
        authorizationKey = model.authorizationKey?.(input.provider, input.model)
        if (previous !== undefined && authorizationKey !== previous) return conflict()
      } catch { return unavailable() }
      if (authorizationKey === undefined) return unavailable()
      const armOwner = () => !request.aborted && !response.destroyed && available()
        && context.resolveModel()?.authorizationKey?.(input.provider, input.model) === authorizationKey ? owner() : undefined
      const [release, review, evidence] = await Promise.all([
        store.skillReleases(armOwner, { kind: 'state', name: input.name, version: input.version }),
        store.taskReviewStats(armOwner),
        store.skillEvaluations(armOwner, { kind: 'list', name: input.name, version: input.version, offset: 0 }),
      ])
      if (request.aborted || response.destroyed) return
      if (release.kind !== 'state' || release.state.current?.version !== input.version || release.state.current.digest !== input.digest
        || review.status !== 'ok' || review.stats.mode !== 'active' || evidence.kind !== 'list' || !evidence.reflection) return conflict()
      const result = await store.skillOptimization(armOwner, { kind: 'arm', plan: {
        ...input,
        caseDigests: skillEvaluationCaseDigests(input.cases, 'calendar-ics', true),
        authorizationKey, expectedReleaseRevision: release.state.revision, reviewRevision: review.stats.revision,
        reflectionEvaluationId: evidence.reflection.evaluationId,
      } })
      if (result.kind === 'status') return writeJson(response, 200, { status: result.status, available: available() })
      return result.kind === 'unavailable' ? unavailable() : conflict()
    },
  }
}
