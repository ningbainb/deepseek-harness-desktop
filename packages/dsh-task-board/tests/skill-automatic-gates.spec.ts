import { expect, it } from 'vitest'
import { qualifiesForAutomaticTrial } from '../src/core/skill-automatic-gates.ts'
import type { SkillEvaluationObservation, SkillEvaluationPlan, SkillEvaluationUsage } from '../src/core/skill-evaluation.ts'

const digest = (digit: string) => digit.repeat(64)
const plan: SkillEvaluationPlan = {
  name: 'check-totals', version: 3, candidateDigest: digest('1'), baselineVersion: 1, baselineDigest: digest('2'),
  provider: 'configured', model: 'text-model', repetitions: 2, maxOutputTokens: 384,
  caseDigests: [{ input: digest('3'), expected: digest('4') }, { input: digest('5'), expected: digest('6') }],
  holdout: { baselineVersion: 1, baselineDigest: digest('2'), frozenAfterVersion: 2, frozenAt: 100, caseCount: 2 },
}

const meteredUsage: SkillEvaluationUsage = { inputTokens: 11, outputTokens: 6, totalTokens: 17 }

function comparison(baselineMatches = false): SkillEvaluationObservation[] {
  // Two cases with counterbalanced ordering, repeated twice.
  return ([
    [0, 0, 'baseline'], [0, 0, 'candidate'], [1, 0, 'candidate'], [1, 0, 'baseline'],
    [0, 1, 'baseline'], [0, 1, 'candidate'], [1, 1, 'candidate'], [1, 1, 'baseline'],
  ] as const).map(([caseIndex, repetition, variant]) => {
    const matched = variant === 'candidate' || baselineMatches || caseIndex === 1
    return { caseIndex, repetition, variant, matched, outcome: 'stop',
      outputDigest: matched ? plan.caseDigests[caseIndex]!.expected : digest('7'), controlsDigest: digest('8'),
      durationMs: 1000, usage: meteredUsage }
  })
}

function changeCandidate(change: Partial<SkillEvaluationObservation>) {
  const observations = comparison()
  observations[1] = { ...observations[1]!, ...change }
  return observations
}

it('accepts improved exact answers at the same metered usage with SDK-omitted zero cache buckets', () => {
  expect(qualifiesForAutomaticTrial(plan, comparison())).toBe(true)
})

it('requires a real EPUB artifact for every side of a separately frozen book comparison', () => {
  const grader = 'book-epub'
  const epubPlan: SkillEvaluationPlan = { ...plan, grader, holdout: { ...plan.holdout!, grader },
    caseDigests: plan.caseDigests.map(fixture => ({ ...fixture, grader })) }
  const artifacts = comparison().map(sample => ({ ...sample, artifactDigest: digest('a') }))
  expect(qualifiesForAutomaticTrial(epubPlan, artifacts)).toBe(true)
  expect(qualifiesForAutomaticTrial(epubPlan, [{ ...artifacts[0]!, artifactDigest: undefined }, ...artifacts.slice(1)])).toBe(false)
  expect(qualifiesForAutomaticTrial(epubPlan, [artifacts[0]!, { ...artifacts[1]!, artifactDigest: undefined }, ...artifacts.slice(2)])).toBe(false)
  expect(qualifiesForAutomaticTrial({ ...epubPlan, holdout: { ...epubPlan.holdout!, grader: 'calendar-ics' } }, artifacts)).toBe(false)
})

it('requires an independently frozen baseline and distinct exact cases in at least two repetitions', () => {
  const holdout = plan.holdout!
  const invalidPlans: Partial<SkillEvaluationPlan>[] = [
    { holdout: undefined },
    { baselineVersion: 0, baselineDigest: null },
    { holdout: { ...holdout, frozenAfterVersion: plan.version } },
    { holdout: { ...holdout, baselineDigest: digest('9') } },
    { holdout: { ...holdout, caseCount: 3 } },
    { repetitions: 1 },
    { caseDigests: [plan.caseDigests[0]!], holdout: { ...holdout, caseCount: 1 } },
    { caseDigests: [plan.caseDigests[0]!, { ...plan.caseDigests[1]!, input: plan.caseDigests[0]!.input }] },
    { candidateDigest: plan.baselineDigest! },
  ]
  for (const change of invalidPlans) expect(qualifiesForAutomaticTrial({ ...plan, ...change }, comparison())).toBe(false)
})

it('requires a receipt from each exact side and ordinal of the frozen comparison', () => {
  const observations = comparison()
  const reordered = [observations[1]!, observations[0]!, ...observations.slice(2)]
  expect(qualifiesForAutomaticTrial(plan, observations.slice(0, -1))).toBe(false)
  expect(qualifiesForAutomaticTrial(plan, reordered)).toBe(false)
  expect(qualifiesForAutomaticTrial(plan, changeCandidate({ repetition: 1 }))).toBe(false)
  expect(qualifiesForAutomaticTrial(plan, changeCandidate({ caseIndex: 1 }))).toBe(false)
})

it.each(['failed', 'cancelled', 'truncated'] as const)('requires a terminal stop instead of %s on both sides', outcome => {
  const observations = comparison()
  observations[0] = { ...observations[0]!, outcome }
  expect(qualifiesForAutomaticTrial(plan, observations)).toBe(false)
  expect(qualifiesForAutomaticTrial(plan, changeCandidate({ outcome }))).toBe(false)
})

it('requires every candidate answer to match its frozen reference hash and verdict', () => {
  expect(qualifiesForAutomaticTrial(plan, changeCandidate({ outputDigest: digest('7') }))).toBe(false)
  expect(qualifiesForAutomaticTrial(plan, changeCandidate({ matched: false }))).toBe(false)
  expect(qualifiesForAutomaticTrial(plan, changeCandidate({ outputDigest: undefined }))).toBe(false)
  const observations = comparison(true)
  observations[0] = { ...observations[0]!, matched: false }
  expect(qualifiesForAutomaticTrial(plan, observations)).toBe(false)
})

it('requires known identical route controls across the complete comparison', () => {
  expect(qualifiesForAutomaticTrial(plan, changeCandidate({ controlsDigest: undefined }))).toBe(false)
  expect(qualifiesForAutomaticTrial(plan, changeCandidate({ controlsDigest: digest('9') }))).toBe(false)
  const changedBetweenPairs = comparison().map((sample, index) => ({ ...sample, controlsDigest: index >= 2 ? digest('9') : digest('8') }))
  expect(qualifiesForAutomaticTrial(plan, changedBetweenPairs)).toBe(false)
  expect(qualifiesForAutomaticTrial(plan, comparison().map(sample => ({ ...sample, controlsDigest: 'unknown' })))).toBe(false)
})

it.each([
  ['missing', undefined],
  ['missing authoritative total', { inputTokens: 11, outputTokens: 6 }],
  ['unallocated cache or other tokens', { ...meteredUsage, totalTokens: 18 }],
  ['inconsistent disjoint buckets', { ...meteredUsage, cacheReadTokens: 1 }],
  ['SDK empty fallback', { inputTokens: 0, outputTokens: 0, totalTokens: 0 }],
  ['missing input normalized to zero', { inputTokens: 0, outputTokens: 6, totalTokens: 6 }],
  ['missing output normalized to zero', { inputTokens: 11, outputTokens: 0, totalTokens: 11 }],
  ['fractional input', { ...meteredUsage, inputTokens: 10.5 }],
  ['invalid reasoning subset', { ...meteredUsage, reasoningTokens: 7 }],
] as const)('blocks automatic trial with %s usage', (_name, usage) => {
  expect(qualifiesForAutomaticTrial(plan, changeCandidate({ usage }))).toBe(false)
})

it('infers a missing cache bucket as zero only when the authoritative disjoint total reconciles', () => {
  const observations = comparison().map(sample => ({ ...sample, usage: { ...meteredUsage, totalTokens: 19, cacheReadTokens: 2 } }))
  observations[1] = { ...observations[1]!, usage: { ...observations[1]!.usage, cacheWriteTokens: 0 } }
  expect(qualifiesForAutomaticTrial(plan, observations)).toBe(true)
})

it('blocks redistribution into a growing cache or output bucket even with a falling total', () => {
  expect(qualifiesForAutomaticTrial(plan, changeCandidate({
    usage: { inputTokens: 7, outputTokens: 6, cacheReadTokens: 1, totalTokens: 14 },
  }))).toBe(false)
  const withReasoning = comparison().map(sample => ({ ...sample, usage: { ...meteredUsage, reasoningTokens: 2 } }))
  withReasoning[1] = { ...withReasoning[1]!, usage: { inputTokens: 7, outputTokens: 7, totalTokens: 14, reasoningTokens: 2 } }
  expect(qualifiesForAutomaticTrial(plan, withReasoning)).toBe(false)
})

it('keeps an unreported reasoning split distinct from zero and requires stable unknown output projection', () => {
  expect(qualifiesForAutomaticTrial(plan, changeCandidate({ usage: { ...meteredUsage, reasoningTokens: 0 } }))).toBe(false)
  expect(qualifiesForAutomaticTrial(plan, changeCandidate({
    usage: { inputTokens: 11, outputTokens: 5, totalTokens: 16 },
  }))).toBe(false)
  const withReasoning = comparison().map(sample => ({ ...sample, usage: { ...meteredUsage, reasoningTokens: 2 } }))
  withReasoning[1] = { ...withReasoning[1]!, usage: { inputTokens: 7, outputTokens: 6, totalTokens: 13, reasoningTokens: 3 } }
  expect(qualifiesForAutomaticTrial(plan, withReasoning)).toBe(false)
  withReasoning[1] = { ...withReasoning[1]!, usage: { inputTokens: 7, outputTokens: 6, totalTokens: 13, reasoningTokens: 1 } }
  expect(qualifiesForAutomaticTrial(plan, withReasoning)).toBe(false)
})

it('accepts an equivalent-quality reduction in comparable metered work', () => {
  const observations = comparison(true).map(sample => sample.variant === 'candidate'
    ? { ...sample, usage: { inputTokens: 9, outputTokens: 6, totalTokens: 15 } } : sample)
  expect(qualifiesForAutomaticTrial(plan, observations)).toBe(true)
})

it('accepts smaller output when both its reasoning and ordinary token counts are known', () => {
  const observations = comparison(true).map(sample => sample.variant === 'candidate'
    ? { ...sample, usage: { inputTokens: 11, outputTokens: 4, reasoningTokens: 1, totalTokens: 15 } }
    : { ...sample, usage: { ...meteredUsage, reasoningTokens: 2 } })
  expect(qualifiesForAutomaticTrial(plan, observations)).toBe(true)
})

it('accepts an equivalent-quality latency improvement while ignoring small timing differences', () => {
  function measuredCandidate(durationMs: number) {
    return comparison(true).map(sample => sample.variant === 'candidate' ? { ...sample, durationMs } : sample)
  }
  expect(qualifiesForAutomaticTrial(plan, measuredCandidate(750))).toBe(true)
  expect(qualifiesForAutomaticTrial(plan, measuredCandidate(999))).toBe(false)
  expect(qualifiesForAutomaticTrial(plan, measuredCandidate(1000))).toBe(false)
})

it('blocks material latency regression in any pair even with improved quality', () => {
  expect(qualifiesForAutomaticTrial(plan, changeCandidate({ durationMs: 1300 }))).toBe(false)
  expect(qualifiesForAutomaticTrial(plan, changeCandidate({ durationMs: -1 }))).toBe(false)
})
