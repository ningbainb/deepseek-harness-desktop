import { createHash } from 'node:crypto'
import type { SkillCandidate } from '../core/skill-candidates.ts'
import { buildDistilledSkill, TASK_SKILL_DISTILLATION_PATH, type SkillDistillationReply, type SkillDistillationStep } from '../core/skill-distillation.ts'
import { writeJson } from './private-json-response.ts'
import { isReviewLedgerId, isTrustedReviewRequest, readReviewObject, type SkillDraftArtifacts } from './run-feedback-route.ts'
import type { SkillDistillationRun } from './skill-opportunities-sqlite.ts'
import type { HostTaskStoreV3 } from './v3-file-store.ts'
import type { WebRoute } from './v3-routes.ts'

export interface SkillDistillationSource {
  read(run: SkillDistillationRun, signal?: AbortSignal): Promise<readonly SkillDistillationStep[] | undefined>
}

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
      const reader = resolveSource()
      const artifacts = resolveArtifacts()
      if (!reader || !artifacts) return writeJson(response, 503, { code: 'skill-distillation-unavailable' })
      if (request.aborted || response.destroyed) return
      if (inFlight.has(principal)) return writeJson(response, 409, { code: 'skill-distillation-busy' })

      const connection = new AbortController()
      const disconnect = () => connection.abort()
      request.once('aborted', disconnect)
      response.once('close', disconnect)
      inFlight.add(principal)
      const signal = AbortSignal.any([connection.signal, AbortSignal.timeout(8_000)])
      const owner = () => !signal.aborted && reviewOwner() === principal ? principal : undefined
      const unavailable = () => writeJson(response, 503, { code: 'skill-distillation-unavailable' })
      const changed = () => writeJson(response, 409, { code: 'task-review-changed' })
      const insufficient = () => writeJson(response, 422, { code: 'skill-distillation-no-evidence' })
      try {
        const evidence = await store.skillDistillationEvidence(owner, taskId, revision)
        if (connection.signal.aborted) return
        if (signal.aborted) return unavailable()
        if (evidence === undefined || !evidence.runs.every(run => canReadRun(principal, run))) return changed()
        let base: SkillCandidate | undefined
        if (evidence.candidate !== undefined) {
          const { name, version, digest } = evidence.candidate
          const result = await store.skillCandidates(owner, { kind: 'read', name, version })
          if (connection.signal.aborted) return
          if (signal.aborted) return unavailable()
          if (result.status !== 'detail' || result.candidate.digest !== digest || result.candidate.latestVersion !== version
            || result.candidate.taskId !== taskId) return changed()
          base = result.candidate
        }
        const traces = await Promise.all(evidence.runs.map(run => owner() !== undefined && canReadRun(principal, run) ? reader.read(run, signal) : undefined))
        if (connection.signal.aborted) return
        if (signal.aborted || resolveSource() !== reader) return unavailable()
        const current = await store.skillDistillationEvidence(owner, taskId, revision)
        if (connection.signal.aborted) return
        if (signal.aborted) return unavailable()
        if (current?.proof !== evidence.proof || !current.runs.every(run => canReadRun(principal, run))) return changed()
        if (traces.some(trace => trace === undefined)) return insufficient()

        const name = base?.name ?? `task-skill-${createHash('sha256').update(taskId).digest('hex').slice(0, 12)}`
        const draft = buildDistilledSkill({ name, locale, traces: traces.filter(trace => trace !== undefined), base })
        if (draft === undefined) return insufficient()
        artifacts.format(draft)
        const result: SkillDistillationReply = { draft: { ...draft, baseVersion: base?.version ?? 0, sourceProof: current.proof }, sources: current.runs.length }
        return writeJson(response, 200, result)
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
