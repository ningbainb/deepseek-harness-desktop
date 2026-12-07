import { expect, it } from 'vitest'
import { parseSkillEvaluationInput } from '../src/core/skill-evaluation.ts'

const manual = {
  id: 'manual-comparison', name: 'check-totals', version: 2, digest: 'a'.repeat(64),
  provider: 'model-provider', model: 'model', baselineVersion: 1, repetitions: 2,
  cases: [{ input: 'First board', expected: '5' }, { input: 'Second board', expected: '8' }],
  approved: true,
}
const authorized = { ...manual, holdout: true, automaticTrial: { expectedRevision: 3 } }

it('allows an explicit automatic trial only with a frozen sufficiently repeated comparison and exact current revision', () => {
  expect(parseSkillEvaluationInput(manual)).toEqual(manual)
  expect(parseSkillEvaluationInput(authorized)).toEqual(authorized)
  for (const invalid of [
    { ...manual, automaticTrial: authorized.automaticTrial },
    { ...authorized, repetitions: 1 },
    { ...authorized, cases: [authorized.cases[0]] },
    { ...authorized, automaticTrial: { expectedRevision: 0 } },
    { ...authorized, automaticTrial: { expectedRevision: 3, unauthorized: true } },
    { ...authorized, automaticTrial: true },
    { ...authorized, approved: false },
  ]) expect(parseSkillEvaluationInput(invalid)).toBeUndefined()
})
