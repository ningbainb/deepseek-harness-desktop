import { describe, expect, it } from 'vitest'
import type { CalendarEvent } from '../src/core/skill-calendar-evaluation.ts'
import { evaluationTrial, type SkillEvaluationObservation, type SkillEvaluationReport } from '../src/core/skill-evaluation.ts'
import { applySkillReflection, calendarReflectionFailure, identifySkillReflection } from '../src/core/skill-reflection.ts'

const timed = {
  summary: 'Project review',
  start: '2026-12-31T17:00:00Z',
  end: '2026-12-31T18:00:00Z',
  description: 'Check owners.',
  location: 'Conference room',
}
const shifted = { ...timed, start: '2027-01-01T01:00:00Z', end: '2027-01-01T02:00:00Z' }
const allDay = { summary: 'Time off', start: '2028-02-27', end: '2028-03-01' }
const shortDay = { ...allDay, end: '2028-02-29' }

const output = (...events: CalendarEvent[]) => JSON.stringify(events)

describe('calendar reflection failure', () => {
  it('recognizes a UTC offset across a year boundary and permits reordered events', () => {
    expect(calendarReflectionFailure(output(allDay, shifted), output(timed, allDay))).toBe('calendar-utc-offset')
  })

  it('recognizes an all-day end that is one calendar day early across a leap day', () => {
    expect(calendarReflectionFailure(output(shortDay), output(allDay))).toBe('calendar-exclusive-end')
  })

  it('can compare unchanged duplicate events alongside an unambiguous change', () => {
    expect(calendarReflectionFailure(output(allDay, shifted, allDay), output(timed, allDay, allDay))).toBe('calendar-utc-offset')
  })

  it.each([
    ['equivalent reordered events', output(allDay, timed), output(timed, allDay)],
    ['a changed title', output({ ...shifted, summary: 'Project review ' }), output(timed)],
    ['changed description', output({ ...shifted, description: 'Other notes.' }), output(timed)],
    ['a missing location', output({ ...shifted, location: undefined }), output(timed)],
    ['a changed duration', output({ ...shifted, end: '2027-01-01T03:00:00Z' }), output(timed)],
    ['a missing timed end', output({ ...shifted, end: undefined }), output(timed)],
    ['an isolated start-only change', output({ ...shifted, end: undefined }), output({ ...timed, end: undefined })],
    ['a sub-minute shift', output({ ...timed, start: '2026-12-31T17:00:01Z', end: '2026-12-31T18:00:01Z' }), output(timed)],
    ['a full-day timed shift', output({ ...timed, start: '2027-01-01T17:00:00Z', end: '2027-01-01T18:00:00Z' }), output(timed)],
    ['a missing all-day end', output({ ...allDay, end: undefined }), output(allDay)],
    ['an all-day end two days early', output({ ...allDay, end: '2028-02-28' }), output(allDay)],
    ['a shifted all-day interval', output({ ...shortDay, start: '2028-02-26' }), output(allDay)],
    ['two unrelated time failures', output(shortDay, shifted), output(allDay, timed)],
    ['an ambiguous duplicate', output(shifted, timed), output({ ...timed, start: '2026-12-31T09:00:00Z', end: '2026-12-31T10:00:00Z' }, timed)],
    ['non-calendar content', 'not JSON', output(timed)],
  ])('ignores %s', (_label, actual, expected) => {
    expect(calendarReflectionFailure(actual, expected)).toBeUndefined()
  })
})

const sha = (character: string) => character.repeat(64)
const normalizedInput = (caseIndex: number) => sha(['a', 'b', 'c'][caseIndex]!)
const kind = 'calendar-utc-offset' as const

function report(): SkillEvaluationReport {
  const plan: SkillEvaluationReport['plan'] = {
    name: 'calendar', version: 2, candidateDigest: sha('d'), baselineVersion: 0, baselineDigest: null,
    provider: 'fixture', model: 'fixture-model', repetitions: 2, maxOutputTokens: 384, grader: 'calendar-ics',
    caseDigests: ['1', '2', '3'].map((input, index) => ({ input: sha(input), expected: sha(['4', '5', '6'][index]!), grader: 'calendar-ics' })),
  }
  const observations = Array.from({ length: 12 }, (_, ordinal): SkillEvaluationObservation => {
    const trial = evaluationTrial(plan, ordinal)
    const shared = { ...trial, outcome: 'stop' as const, controlsDigest: sha('7'), durationMs: 100,
      usage: { inputTokens: 60, outputTokens: 20, totalTokens: 80 } }
    if (trial.variant === 'baseline') return { ...shared, matched: false }
    const matched = trial.caseIndex === 2
    return { ...shared, matched, artifactDigest: sha('8'),
      outputDigest: matched ? plan.caseDigests[trial.caseIndex]!.expected : sha('9'),
      reflection: { inputDigest: normalizedInput(trial.caseIndex), ...(matched ? {} : { failure: kind }) } }
  })
  return { id: 'calendar-training', plan, observations, status: 'completed', createdAt: 100, unsettled: false }
}

function candidates(receipt: SkillEvaluationReport, caseIndex: number): SkillEvaluationObservation[] {
  return receipt.observations.filter(sample => sample.caseIndex === caseIndex && sample.variant === 'candidate')
}

describe('skill reflection evidence', () => {
  it('returns the evaluation ID and the number of independent failures with the same repair', () => {
    expect(identifySkillReflection(report(), new Set([sha('f')]))).toEqual({
      evaluationId: 'calendar-training', kind, supportingCases: 2,
    })
  })

  it('does not count additional repetitions or duplicate normalized inputs as independent', () => {
    const receipt = report()
    receipt.plan.caseDigests[1]!.expected = receipt.plan.caseDigests[0]!.expected
    for (const candidate of candidates(receipt, 1)) candidate.reflection!.inputDigest = normalizedInput(0)
    expect(identifySkillReflection(receipt, new Set())).toBeUndefined()
  })

  it.each([
    ['a supporting normalized input', normalizedInput(1)],
    ['a supporting original input', sha('2')],
    ['a passing normalized input', normalizedInput(2)],
    ['a passing original input', sha('3')],
  ])('excludes a report that overlaps the holdout by %s', (_label, excluded) => {
    expect(identifySkillReflection(report(), new Set([excluded]))).toBeUndefined()
  })

  const alter: [string, (receipt: SkillEvaluationReport) => void][] = [
    ['an interrupted report', receipt => { receipt.status = 'interrupted' }],
    ['a non-calendar report', receipt => { delete receipt.plan.grader }],
    ['a holdout report', receipt => {
      receipt.plan.holdout = { baselineVersion: 1, baselineDigest: sha('e'), frozenAfterVersion: 1, frozenAt: 99, caseCount: 3 }
    }],
    ['a missing observation', receipt => { receipt.observations.pop() }],
    ['extra observations', receipt => { receipt.observations.push(receipt.observations[0]!) }],
    ['reordered observations', receipt => {
      const [first, second] = receipt.observations
      receipt.observations.splice(0, 2, second!, first!)
    }],
    ['a missing reflection in a repetition', receipt => { delete candidates(receipt, 0)[0]!.reflection }],
    ['an input digest that changes across repeats', receipt => { candidates(receipt, 0)[0]!.reflection!.inputDigest = sha('e') }],
    ['an unrecognized failure', receipt => { delete candidates(receipt, 0)[0]!.reflection!.failure }],
    ['a conflicting repair', receipt => {
      for (const candidate of candidates(receipt, 1)) candidate.reflection!.failure = 'calendar-exclusive-end'
    }],
    ['a passing repetition for one supporting case', receipt => {
      const sample = candidates(receipt, 0)[0]!
      sample.matched = true
      sample.outputDigest = receipt.plan.caseDigests[0]!.expected
      delete sample.reflection!.failure
    }],
    ['a changed control digest', receipt => { candidates(receipt, 0)[0]!.controlsDigest = sha('e') }],
    ['an invalid control digest', receipt => { candidates(receipt, 0)[0]!.controlsDigest = 'invalid-controls' }],
    ['a missing artifact digest', receipt => { delete candidates(receipt, 0)[0]!.artifactDigest }],
    ['an invalid output digest', receipt => { candidates(receipt, 0)[0]!.outputDigest = 'invalid-output' }],
    ['a failure that outputs the expected digest', receipt => {
      candidates(receipt, 0)[0]!.outputDigest = receipt.plan.caseDigests[0]!.expected
    }],
  ]

  it.each(alter)('rejects %s', (_label, change) => {
    const receipt = report()
    change(receipt)
    expect(identifySkillReflection(receipt, new Set())).toBeUndefined()
  })
})

describe('localized reflection instruction', () => {
  it.each([
    ['calendar-utc-offset', 'UTC using the offset in effect at that time', '每个端点适用的 UTC 偏移换算'],
    ['calendar-exclusive-end', 'the day after the last included date', '最后一个包含日期的次日'],
  ] as const)('appends %s once in either language while retaining the previous body', (repair, english, chinese) => {
    const body = '# Existing skill\r\n\r\nKeep these instructions. \n'
    const revisedEn = applySkillReflection(body, repair, 'en')
    const revisedZh = applySkillReflection(body, repair, 'zh')
    expect(revisedEn?.startsWith(body)).toBe(true)
    expect(revisedZh?.startsWith(body)).toBe(true)
    expect(revisedEn).toContain(english)
    expect(revisedZh).toContain(chinese)
    expect(applySkillReflection(revisedEn!, repair, 'zh')).toBeUndefined()
    expect(applySkillReflection(revisedZh!, repair, 'en')).toBeUndefined()
  })

  it('enforces the existing skill body cap including the added text', () => {
    const instructionLength = applySkillReflection('x', kind, 'zh')!.length - 1
    const largestBody = 'x'.repeat(24576 - instructionLength)
    expect(applySkillReflection(largestBody, kind, 'zh')?.length).toBe(24576)
    expect(applySkillReflection(largestBody + 'x', kind, 'zh')).toBeUndefined()
  })
})
