import {
  evaluationCallCount, evaluationTrial, isEvaluationDigest, isEvaluationKey, isEvaluationModel, isEvaluationVersion, isSkillEvaluationGrader,
  SKILL_EVALUATION_MAX_CASES, SKILL_EVALUATION_MAX_OUTPUT_TOKENS, SKILL_EVALUATION_MAX_REPETITIONS, SKILL_EVALUATION_TRIAL_MS,
  type SkillEvaluationObservation, type SkillEvaluationPlan, type SkillEvaluationUsage,
} from './skill-evaluation.ts'

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function hasIndependentHoldout(plan: SkillEvaluationPlan): boolean {
  const { holdout, caseDigests, baselineVersion, baselineDigest, version, candidateDigest, repetitions, grader } = plan
  return holdout != null && isEvaluationVersion(baselineVersion) && isEvaluationVersion(version)
    && isEvaluationDigest(baselineDigest) && isEvaluationDigest(candidateDigest) && baselineDigest !== candidateDigest
    && holdout.baselineVersion === baselineVersion && holdout.baselineDigest === baselineDigest && isCount(holdout.frozenAt)
    && (grader === undefined || isSkillEvaluationGrader(grader)) && holdout.grader === grader
    && isEvaluationVersion(holdout.frozenAfterVersion) && holdout.frozenAfterVersion >= baselineVersion && holdout.frozenAfterVersion < version
    && Number.isSafeInteger(repetitions) && repetitions >= 2 && repetitions <= SKILL_EVALUATION_MAX_REPETITIONS
    && caseDigests.length >= 2 && caseDigests.length <= SKILL_EVALUATION_MAX_CASES && holdout.caseCount === caseDigests.length
    && caseDigests.every(fixture => isEvaluationDigest(fixture?.input) && isEvaluationDigest(fixture?.expected) && fixture.grader === grader)
    && new Set(caseDigests.map(fixture => fixture.input)).size === caseDigests.length
}

function reconciledUsage(usage: SkillEvaluationUsage | undefined) {
  if (!usage) return undefined
  const { inputTokens, outputTokens, totalTokens, cacheReadTokens = 0, cacheWriteTokens = 0, reasoningTokens } = usage
  // SDK input and cache buckets are disjoint. The SDK's exact total must
  // account for every token before an omitted cache bucket can count as zero.
  // Require positive input and output because compatible adapters may
  // substitute zero when a provider omits either counter from the receipt.
  if (![inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens].every(isCount) || inputTokens === 0 || outputTokens === 0
    || !isCount(totalTokens) || totalTokens !== inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens
    || (reasoningTokens !== undefined && (!isCount(reasoningTokens) || reasoningTokens > outputTokens))) return undefined
  return { inputTokens, outputTokens, totalTokens, cacheReadTokens, cacheWriteTokens, reasoningTokens }
}

function outputDoesNotIncrease(baseline: SkillEvaluationUsage, candidate: SkillEvaluationUsage): boolean {
  // Reasoning can be a separately metered subset of output. When the SDK
  // omits the split on both sides, compare only at a fixed output projection.
  if (baseline.reasoningTokens === undefined) return candidate.reasoningTokens === undefined && candidate.outputTokens === baseline.outputTokens
  return candidate.reasoningTokens !== undefined && candidate.reasoningTokens <= baseline.reasoningTokens
    && candidate.outputTokens - candidate.reasoningTokens <= baseline.outputTokens - baseline.reasoningTokens
}

function latencyMargin(durationMs: number): number {
  return Math.max(100, durationMs * 0.2)
}

/** Compare a single host-recorded run with one frozen SDK route and exact holdout. */
export function qualifiesForAutomaticTrial(plan: SkillEvaluationPlan, observations: readonly SkillEvaluationObservation[]): boolean {
  const { provider, model, maxOutputTokens, caseDigests, repetitions } = plan
  const controls = observations[0]?.controlsDigest
  if (!hasIndependentHoldout(plan) || !isEvaluationKey(provider) || !isEvaluationModel(model) || !isEvaluationDigest(controls)
    || !isEvaluationVersion(maxOutputTokens) || maxOutputTokens > SKILL_EVALUATION_MAX_OUTPUT_TOKENS
    || observations.length !== evaluationCallCount(caseDigests.length, repetitions)) return false

  for (let ordinal = 0; ordinal < observations.length; ++ordinal) {
    const sample = observations[ordinal]
    const { caseIndex, repetition, variant } = evaluationTrial(plan, ordinal)
    if (!sample || sample.caseIndex !== caseIndex || sample.repetition !== repetition || sample.variant !== variant
      || sample.controlsDigest !== controls || sample.outcome !== 'stop' || !isEvaluationDigest(sample.outputDigest)
      || (plan.grader !== undefined && !isEvaluationDigest(sample.artifactDigest))
      || sample.matched !== (sample.outputDigest === caseDigests[caseIndex]?.expected) || (variant === 'candidate' && !sample.matched)
      || !isCount(sample.durationMs) || sample.durationMs > SKILL_EVALUATION_TRIAL_MS) return false
  }

  let qualityImproved = false
  let usageImproved = false
  let baselineMs = 0
  let candidateMs = 0
  for (let ordinal = 0; ordinal < observations.length; ordinal += 2) {
    const first = observations[ordinal]!
    const second = observations[ordinal + 1]!
    const [baseline, candidate] = first.variant === 'baseline' ? [first, second] : [second, first]
    const before = reconciledUsage(baseline.usage)
    const after = reconciledUsage(candidate.usage)
    // Compare each metered bucket without inventing a price or trading one
    // kind of resource for another at unknown rates.
    if (!before || !after || before.outputTokens > maxOutputTokens
      || after.totalTokens > before.totalTokens || after.inputTokens > before.inputTokens
      || after.cacheReadTokens > before.cacheReadTokens || after.cacheWriteTokens > before.cacheWriteTokens
      || !outputDoesNotIncrease(before, after)
      || candidate.durationMs - baseline.durationMs > latencyMargin(baseline.durationMs)) return false
    qualityImproved ||= !baseline.matched
    usageImproved ||= after.totalTokens < before.totalTokens
    baselineMs += baseline.durationMs
    candidateMs += candidate.durationMs
  }

  const pairs = observations.length / 2
  return qualityImproved || usageImproved || (baselineMs - candidateMs) / pairs >= latencyMargin(baselineMs / pairs)
}
