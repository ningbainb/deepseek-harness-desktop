import { isSkillDraftName } from '../core/skill-candidates.ts'
import { isEvaluationVersion } from '../core/skill-evaluation.ts'
import { parseSkillReleaseInput, TASK_SKILL_RELEASES_PATH } from '../core/skill-releases.ts'
import { writeJson } from './private-json-response.ts'
import { isTrustedReviewRequest, readReviewObject } from './run-feedback-route.ts'
import type { HostTaskStoreV3 } from './v3-file-store.ts'
import type { WebRoute } from './v3-routes.ts'

export function makeTaskBoardSkillReleaseRoute(
  store: HostTaskStoreV3, reviewOwner: () => string | undefined,
  runtimeReady: () => boolean, changed: () => void,
): WebRoute {
  return {
    kind: 'exact', path: TASK_SKILL_RELEASES_PATH,
    async handler(request, response, peer): Promise<void> {
      if (peer?.principal.kind !== 'owner' || !isTrustedReviewRequest(request)) return writeJson(response, 403, { code: 'forbidden' })
      if (request.method !== 'GET' && request.method !== 'POST') return writeJson(response, 405, { code: 'method-not-allowed' })
      const principal = reviewOwner()
      if (principal === undefined) return writeJson(response, 404, { code: 'skill-release-unavailable' })
      if (!runtimeReady()) return writeJson(response, 503, { code: 'skill-runtime-unavailable' })
      const owner = () => reviewOwner() === principal ? principal : undefined
      if (request.method === 'GET') {
        const query = new URL(request.url ?? '/', 'http://127.0.0.1').searchParams
        if (query.has('growth')) {
          if (query.size !== 1 || query.get('growth') !== '1') return writeJson(response, 400, { code: 'invalid-skill-release' })
          const result = await store.skillReleases(owner, { kind: 'growth' })
          return result.kind === 'growth' ? writeJson(response, 200, result.growth)
            : writeJson(response, 404, { code: 'skill-release-unavailable' })
        }
        const name = query.get('name')
        const version = Number(query.get('version'))
        if (!isSkillDraftName(name) || !isEvaluationVersion(version)) return writeJson(response, 400, { code: 'invalid-skill-release' })
        const result = await store.skillReleases(owner, { kind: 'state', name, version })
        return result.kind === 'state' ? writeJson(response, 200, { state: result.state })
          : writeJson(response, 404, { code: 'skill-release-unavailable' })
      }
      const input = parseSkillReleaseInput(await readReviewObject(request, 4096))
      if (input === undefined) return writeJson(response, 400, { code: 'invalid-skill-release' })
      const result = await store.skillReleases(() => runtimeReady() ? owner() : undefined, { kind: 'transition', input })
      if (result.kind === 'transitioned') changed()
      if (result.kind === 'transitioned' || result.kind === 'replayed') return writeJson(response, 200, { event: result.event })
      if (result.kind === 'conflict') return writeJson(response, 409, { code: 'skill-release-conflict' })
      if (result.kind === 'evidence-required') return writeJson(response, 422, { code: 'skill-release-evidence-required' })
      return writeJson(response, 404, { code: 'skill-release-unavailable' })
    },
  }
}
