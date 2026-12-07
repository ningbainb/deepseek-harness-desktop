import { SKILL_EVALUATION_LEASE_MS, type SkillEvaluationAutomaticRelease, type SkillEvaluationInput } from '../core/skill-evaluation.ts'
import { SKILL_OPTIMIZATION_REPETITIONS } from '../core/skill-optimization.ts'
import { applySkillReflection } from '../core/skill-reflection.ts'
import type { SkillDraftArtifacts } from './run-feedback-route.ts'
import { runEvaluation, type SkillEvaluationAutomation, type SkillEvaluationCalendarPreview, type SkillEvaluationModel } from './skill-evaluation-route.ts'
import type { HostTaskStoreV3 } from './v3-file-store.ts'

export interface SkillOptimizationContext {
  reviewOwner(): string | undefined
  resolveModel(): SkillEvaluationModel | undefined
  resolveArtifacts(): SkillDraftArtifacts | undefined
  resolveCalendarPreview(): SkillEvaluationCalendarPreview | undefined
  release: SkillEvaluationAutomation
}

export function skillOptimizationDependencies(context: SkillOptimizationContext) {
  const model = context.resolveModel()
  const artifacts = context.resolveArtifacts()
  const preview = context.resolveCalendarPreview()
  return typeof model?.authorizationKey === 'function' && artifacts && preview && context.release.ready()
    ? { model, artifacts, preview } : undefined
}

export async function runSkillOptimizationWhenIdle(
  store: Pick<HostTaskStoreV3, 'skillOptimization' | 'skillCandidates' | 'skillEvaluations' | 'skillReleases'>,
  context: SkillOptimizationContext,
  allowsIdleWork: () => boolean | Promise<boolean>,
  lifetime: AbortSignal,
): Promise<boolean> {
  const principal = context.reviewOwner()
  if (principal === undefined || lifetime.aborted) return false
  const stillOwner = () => context.reviewOwner() === principal ? principal : undefined
  const owner = () => lifetime.aborted ? undefined : stillOwner()
  if ((await store.skillOptimization(owner, { kind: 'due' })).kind !== 'due' || !await allowsIdleWork()) return false
  const dependencies = skillOptimizationDependencies(context)
  if (dependencies === undefined) return false
  const claim = await store.skillOptimization(owner, { kind: 'claim' })
  if (claim.kind !== 'claimed') return false
  const { plan } = claim
  const { model, artifacts, preview } = dependencies
  const signal = AbortSignal.any([lifetime, AbortSignal.timeout(SKILL_EVALUATION_LEASE_MS)])
  const authorizedOwner = () => {
    if (signal.aborted || !context.release.ready()
      || context.resolveModel()?.authorizationKey?.(plan.provider, plan.model) !== plan.authorizationKey) return undefined
    return stillOwner()
  }
  const canDispatch = async () => authorizedOwner() !== undefined && await allowsIdleWork() && authorizedOwner() !== undefined
  let candidateVersion: number | undefined
  let completed = false
  let release: SkillEvaluationAutomaticRelease['kind'] | undefined
  try {
    if (authorizedOwner() === undefined
      || (await store.skillOptimization(authorizedOwner, { kind: 'check', id: plan.id })).kind !== 'allowed') return false
    const base = await store.skillCandidates(authorizedOwner, { kind: 'read', name: plan.name, version: plan.version })
    if (base.status !== 'detail' || base.candidate.digest !== plan.digest || base.candidate.latestVersion !== plan.version) return false
    const evidence = await store.skillEvaluations(authorizedOwner, { kind: 'list', name: plan.name, version: plan.version, offset: 0 })
    if (evidence.kind !== 'list' || evidence.reflection?.evaluationId !== plan.reflectionEvaluationId) return false
    const locale = /\p{Script=Han}/u.test(base.candidate.body) ? 'zh' : 'en'
    const body = applySkillReflection(base.candidate.body, evidence.reflection.kind, locale)
    if (!body || !await canDispatch()) return false
    const draft = artifacts.format({ name: plan.name, description: base.candidate.description, body })
    const saved = await store.skillCandidates(authorizedOwner, {
      kind: 'save', taskId: base.candidate.taskId, name: plan.name, baseVersion: plan.version, revision: plan.reviewRevision,
      description: draft.description, manifest: draft.text, bodyOffset: draft.bodyOffset, optimizationId: plan.id,
      reason: locale === 'zh' ? '根据已核对的日历失败修订' : 'Refine calendar export from verified failures',
      reflectionEvaluationId: plan.reflectionEvaluationId,
    })
    if (saved.status !== 'saved' || saved.version !== plan.version + 1) return false
    candidateVersion = saved.version
    const revised = await store.skillCandidates(authorizedOwner, { kind: 'read', name: plan.name, version: saved.version })
    if (revised.status !== 'detail' || !await canDispatch()) return false
    const input: SkillEvaluationInput = {
      id: plan.id, name: plan.name, version: candidateVersion, digest: revised.candidate.digest, baselineVersion: plan.version,
      provider: plan.provider, model: plan.model, repetitions: SKILL_OPTIMIZATION_REPETITIONS, cases: plan.cases,
      approved: true, grader: 'calendar-ics', holdout: true, automaticTrial: { expectedRevision: plan.expectedReleaseRevision },
    }
    const result = await runEvaluation(store, model, input, principal, authorizedOwner, revised.candidate, base.candidate,
      signal, context.release, { calendar: preview }, { authorizationKey: plan.authorizationKey, canDispatch })
    completed = result.kind === 'report' && result.report.status === 'completed'
    release = result.automaticRelease?.kind
  } finally {
    const finished = await store.skillOptimization(stillOwner, {
      kind: 'finish', id: plan.id, state: completed ? 'completed' : 'interrupted',
      ...(candidateVersion === undefined ? {} : { candidateVersion }), ...(release === undefined ? {} : { release }),
    })
    completed = completed && finished.kind === 'status' && finished.status?.state === 'completed'
  }
  return completed
}
