import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import test from 'node:test'

import { compareEvolutionWorkloads } from './compare-evolution-workloads.mjs'

const inputSha256 = 'f'.repeat(64)
const sourceSha256 = 'a'.repeat(64)
const manifest = JSON.stringify({
  schemaVersion: 1,
  id: 'held-out-evaluation',
  cases: [{ id: 'fixed-skill-input', inputSha256, repetitions: 3 }],
  metrics: ['latencyMs', 'inputTokens'],
})
const manifestSha256 = createHash('sha256').update(manifest).digest('hex')
const passedGates = { quality: true, ownership: true, privacy: true, integrity: true }

function variant(id, latencyMs, inputTokens, gates = passedGates) {
  return {
    id,
    samples: [0, 1, 2].map(repetition => ({
      caseId: 'fixed-skill-input',
      inputSha256,
      sourceSha256,
      repetition,
      gates,
      metrics: { latencyMs: latencyMs === null ? null : latencyMs + repetition, inputTokens },
    })),
  }
}

function evidence(...variants) {
  return { schemaVersion: 1, manifestSha256, baseline: 'baseline', variants }
}

test('compares repeated matched samples and retains non-dominated tradeoffs', () => {
  const comparison = compareEvolutionWorkloads(manifest, evidence(
    variant('baseline', 10, 300),
    variant('faster', 6, 300),
    variant('smaller', 15, 200),
    variant('broken', 1, 40, { ...passedGates, integrity: false }),
  ))
  assert.deepEqual(comparison.frontier, ['faster', 'smaller'])
  assert.deepEqual(comparison.dominatesBaseline, ['faster'])
  assert.deepEqual(comparison.variants[1].cases[0].medians, { latencyMs: 7, inputTokens: 300 })
  assert.deepEqual(comparison.variants[3].cases[0].failedGates, ['integrity'])
})

test('keeps unavailable measurements and incomplete repetitions out of candidate selection', () => {
  const missing = variant('incomplete', 3, 100)
  missing.samples.pop()
  const comparison = compareEvolutionWorkloads(manifest, evidence(
    variant('baseline', 10, 300), variant('unmeasured', null, 100), missing,
  ))
  assert.deepEqual(comparison.frontier, ['baseline'])
  assert.deepEqual(comparison.dominatesBaseline, [])
  assert.deepEqual(comparison.variants[1].cases[0].missingMetrics, ['latencyMs'])
  assert.deepEqual(comparison.variants[2].cases[0].missingRepetitions, [2])
})

test('requires a verified baseline to compare or rank', () => {
  const comparison = compareEvolutionWorkloads(manifest, evidence(
    variant('baseline', 10, 300, { ...passedGates, quality: false }),
    variant('faster', 5, 100),
  ))
  assert.equal(comparison.baselineEligible, false)
  assert.deepEqual(comparison.frontier, [])
  assert.deepEqual(comparison.dominatesBaseline, [])
})

test('rejects changed fixtures, changed manifests and duplicate evidence rows', () => {
  const baseline = variant('baseline', 10, 300)
  const changed = variant('changed', 1, 20)
  changed.samples[0].inputSha256 = 'e'.repeat(64)
  assert.throws(() => compareEvolutionWorkloads(manifest, evidence(baseline, changed)), /fixture digest/u)
  assert.throws(() => compareEvolutionWorkloads(manifest + '\n', evidence(baseline)), /manifest digest/u)
  const duplicate = variant('duplicate', 1, 20)
  duplicate.samples.push(duplicate.samples[0])
  assert.throws(() => compareEvolutionWorkloads(manifest, evidence(baseline, duplicate)), /duplicate repetition/u)
})

test('recomputes source evidence and excludes outputs that differ from the frozen reference', () => {
  const digest = text => createHash('sha256').update(text).digest('hex')
  const expected = JSON.stringify({ skills: ['checked-report'], diagnostics: [] })
  const altered = JSON.stringify({ skills: ['different-report'], diagnostics: [] })
  const frozen = JSON.parse(manifest)
  frozen.cases[0].expectedSourceSha256 = digest(expected)
  const sealedManifest = JSON.stringify(frozen)
  const measure = (id, sourceEvidence) => {
    const result = variant(id, 5, 200)
    for (const sample of result.samples) {
      sample.sourceEvidence = sourceEvidence
      sample.sourceSha256 = digest(sourceEvidence)
    }
    return result
  }
  const verified = measure('baseline', expected)
  const incorrectlyPassed = measure('incorrect', altered)
  const withVariants = (...variants) => ({ ...evidence(...variants), manifestSha256: digest(sealedManifest) })

  const tampered = measure('tampered', expected)
  tampered.samples[0].sourceEvidence = altered
  assert.throws(() => compareEvolutionWorkloads(sealedManifest, withVariants(verified, tampered)), /source evidence digest/u)
  const missing = measure('missing', expected)
  delete missing.samples[0].sourceEvidence
  assert.throws(() => compareEvolutionWorkloads(sealedManifest, withVariants(verified, missing)), /source evidence digest/u)

  const result = compareEvolutionWorkloads(sealedManifest, withVariants(verified, incorrectlyPassed))
  assert.deepEqual(result.frontier, ['baseline'])
  assert.equal(result.variants[0].cases[0].matchesFrozenOutput, true)
  assert.equal(result.variants[1].cases[0].matchesFrozenOutput, false)
  assert.deepEqual(result.variants[1].cases[0].failedGates, ['quality'])
})
