import { describe, expect, it } from 'vitest'
import {
  buildDistilledSkill, parseSkillDistillationReply, type SkillDistillationStep,
} from '../src/core/skill-distillation.ts'

type StepKind = SkillDistillationStep['kind']
const draftName = 'local-artifact-workflow'

function step(kind: StepKind, recovered = false): SkillDistillationStep {
  return { kind, recovered }
}

function pair(...kinds: StepKind[]) {
  return [kinds.map(kind => step(kind)), kinds.map(kind => step(kind))]
}

function draft(...kinds: StepKind[]) {
  const result = buildDistilledSkill({ name: draftName, locale: 'en', traces: pair(...kinds) })
  expect(result).toBeDefined()
  return result!
}

describe('building a skill draft from accepted executions', () => {
  it('gives all-day calendar exports date-only values and the exclusive end convention', () => {
    const result = draft('calendar-all-day')
    expect(result).toMatchObject({ name: draftName, description: expect.stringContaining('all-day') })
    expect(result.body).toContain('\x60utility_kit\x60')
    expect(result.body).toContain('\x60ics\x60')
    expect(result.body).toContain('\x60events\x60')
    expect(result.body).toContain('YYYY-MM-DD')
    expect(result.body).toContain('day after the last included day')
    expect(result.body).toContain('DTSTART;VALUE=DATE')
    expect(result.body).toContain('DTEND;VALUE=DATE')
    expect(result.body).not.toContain('UTC offset')
  })

  it('gives timed calendar exports offset-aware inputs and independently verifies UTC instants', () => {
    const result = draft('calendar-timed')
    expect(result.description).toContain('timed')
    expect(result.body).toContain('explicit UTC offset')
    expect(result.body).toContain('the intended UTC instants')
    expect(result.body).not.toContain('day after the last included day')
    expect(result.body).not.toContain('VALUE=DATE')
  })

  it('handles both calendar forms in one export without applying the all-day convention to timed entries', () => {
    const result = draft('calendar-mixed')
    expect(result.description).toContain('all-day and timed')
    expect(result.body).toContain('day after the last included day')
    expect(result.body).toContain('explicit UTC offset')
    expect(result.body).toContain('DTEND;VALUE=DATE')
    expect(result.body).toContain('the intended UTC instants')
    expect(result.body.match(/set to \x60ics\x60/gu)).toHaveLength(1)
  })

  it('follows the accepted tool order and gives EPUB and ZIP independent acceptance checks', () => {
    const result = draft('epub', 'zip')
    expect(result.body.indexOf('set to \x60epub\x60')).toBeLessThan(result.body.indexOf('set to \x60zip\x60'))
    expect(result.body).toContain('at least one chapter')
    expect(result.body).toContain('table of contents')
    expect(result.body).toContain('chapter order')
    expect(result.body).toContain('application/epub+zip')
    expect(result.body).toContain('workspace-relative')
    expect(result.body).toContain('archive integrity')
    expect(result.body).toContain('32 MiB')
    expect(result.body).toContain('\x60destination\x60')
    expect(result.body).toContain('existing parent')
  })

  it('localizes the trigger and instructions while keeping the SDK schema names unchanged', () => {
    const result = buildDistilledSkill({ name: draftName, locale: 'zh', traces: pair('epub', 'zip') })
    expect(result?.description).toContain('电子书')
    expect(result?.body).toContain('核验产物')
    expect(result?.body).toContain('\x60utility_kit\x60')
    expect(result?.body).toContain('\x60operation\x60')
    expect(result?.body).toContain('\x60book\x60')
    expect(result?.body).toContain('\x60paths\x60')
  })

  it('rejects insufficient, overlong, mismatched and unsupported whole traces', () => {
    const inputs = [
      [pair('epub')[0]],
      [...pair('epub'), [step('epub')]],
      pair(),
      pair('epub', 'epub', 'epub', 'epub', 'epub'),
      [[step('epub'), step('zip')], [step('zip'), step('epub')]],
      [[step('epub'), step('zip')], [step('epub')]],
      [[step('calendar-all-day')], [step('calendar-timed')]],
      [[step('epub'), step('shell' as StepKind)], [step('epub'), step('shell' as StepKind)]],
      [[step('epub'), , step('zip')], [step('epub'), , step('zip')]],
      [[{ kind: 'epub', recovered: 'true' }], [step('epub')]],
    ]
    for (const traces of inputs) {
      expect(buildDistilledSkill({ name: draftName, locale: 'en',
        traces: traces as SkillDistillationStep[][] })).toBeUndefined()
    }
    expect(buildDistilledSkill({ name: '../invalid', locale: 'en', traces: pair('epub') })).toBeUndefined()
  })

  it('accepts semantic steps alone and cannot fold private execution values into a fresh draft', () => {
    const privateRuns = [
      { prompt: 'PRIVATE quarterly instructions', title: 'PRIVATE meeting', date: '2044-02-29',
        filename: 'private-budget.ics', url: 'https://example.invalid/private-run', eventId: 'private-event-31' },
      { prompt: 'Different private text', title: 'Named private customer', date: '2069-03-27',
        filename: 'private-renewal.ics', url: 'https://example.invalid/renewal', eventId: 'private-event-92' },
    ]
    const traces = privateRuns.map(() => [step('calendar-all-day')])
    const input = { name: draftName, locale: 'en' as const }
    const generated = buildDistilledSkill({ ...input, traces })
    expect(generated).toEqual(draft('calendar-all-day'))
    for (const fields of privateRuns) {
      for (const value of Object.values(fields)) expect(JSON.stringify(generated)).not.toContain(value)
    }
    const invalid = privateRuns.map(fields => [{ ...step('calendar-all-day'), ...fields }])
    expect(buildDistilledSkill({ ...input, traces: invalid })).toBeUndefined()
  })

  it('records recovery only at a step with a recognized retry in an accepted trace', () => {
    const traces = [[step('epub'), step('zip', true)], [step('epub'), step('zip')]]
    const recovered = buildDistilledSkill({ name: draftName, locale: 'en', traces })
    expect(recovered?.body).toContain('Accepted runs included successful retries at these steps (2).')
    expect(draft('epub', 'zip').body).not.toContain('Accepted runs included successful retries')
  })
})

describe('revising a generated skill draft', () => {
  const original = { name: draftName, description: 'Owner-authored trigger', body: '# Original steps\r\n\r\nKeep this wording. \t\n', version: 1 }
  const input = { name: draftName, locale: 'en' as const }

  it('adds a bounded generated section and preserves the candidate name, description and all prior body bytes', () => {
    const revised = buildDistilledSkill({ ...input, traces: pair('epub'), base: original })
    expect(revised).toMatchObject({ name: original.name, description: original.description })
    expect(revised?.body.startsWith(original.body)).toBe(true)
    expect(revised?.body.match(/^## Generated procedure$/gmu)).toHaveLength(1)
    expect(revised?.body).toContain('\x60epub\x60')
  })

  it('updates a single generated section for new evidence and keeps authored content on both sides', () => {
    const initial = buildDistilledSkill({ ...input, traces: pair('epub'), base: original })!
    const suffix = '\n\n## Author notes\nDouble-check the cover separately.'
    const base = { ...initial, body: initial.body + suffix, version: 2 }
    const traces = [[step('epub', true), step('zip')], [step('epub'), step('zip')]]
    const next = buildDistilledSkill({ ...input, traces, base })
    expect(next?.body.startsWith(original.body)).toBe(true)
    expect(next?.body.endsWith(suffix)).toBe(true)
    expect(next?.body.match(/^## Generated procedure$/gmu)).toHaveLength(1)
    expect(next?.body).toContain('Accepted runs included successful retries at these steps (1).')
    expect(next?.body).toContain('set to \x60zip\x60')
  })

  it('leaves an identical procedure or already-recorded recovery alone', () => {
    const plain = { ...draft('epub'), version: 2 }
    expect(buildDistilledSkill({ ...input, traces: pair('epub'), base: plain })).toBeUndefined()
    expect(buildDistilledSkill({ ...input, locale: 'zh', traces: pair('epub'), base: plain })).toBeUndefined()
    const recovered = buildDistilledSkill({ ...input, traces: [[step('epub', true)], [step('epub')]], base: plain })!
    expect(buildDistilledSkill({ ...input, traces: pair('epub'), base: { ...recovered, version: 3 } })).toBeUndefined()
  })

  it('declines conflicting changes, manually edited generated blocks and drafts beyond the formatter limit', () => {
    const calendar = { ...draft('calendar-all-day'), version: 1 }
    expect(buildDistilledSkill({ ...input, traces: pair('calendar-timed'), base: calendar })).toBeUndefined()
    const book = { ...draft('epub'), version: 1 }
    const manualEdit = { ...book, body: book.body.replace('table of contents', 'custom reading order') }
    const duplicate = { ...book, body: book.body + '\n\n' + book.body }
    const tooLong = { ...original, body: 'X'.repeat(24575) }
    const wrongName = { ...original, name: 'another-skill' }
    for (const base of [manualEdit, duplicate, tooLong, wrongName]) {
      expect(buildDistilledSkill({ ...input, traces: pair('epub', 'zip'), base })).toBeUndefined()
    }
  })
})

describe('parsing a skill distillation reply', () => {
  const valid = { draft: { name: draftName, description: 'Export an EPUB', body: 'Check the chapters.',
    baseVersion: 0, sourceProof: 'ab'.repeat(32) }, sources: 2 }

  it('returns only draft fields and the bounded source receipt', () => {
    expect(parseSkillDistillationReply({ ...valid, draft: { ...valid.draft, sessionId: 'private-session' },
      sourceRuns: [{ executionId: 'private-execution' }] })).toEqual(valid)
  })

  it('rejects missing or malformed source receipts and invalid draft text', () => {
    for (const value of [null, { ...valid, sources: 3 }, { ...valid, draft: { ...valid.draft, sourceProof: 'id' } },
      { ...valid, draft: { ...valid.draft, baseVersion: -1 } }, { ...valid, draft: { ...valid.draft, body: ' \n ' } },
      { ...valid, draft: { ...valid.draft, body: '\ud800' } },
      { ...valid, draft: { ...valid.draft, description: 'invalid\nsecond line' } },
      { ...valid, draft: { ...valid.draft, body: 'X'.repeat(24577) } }]) {
      expect(parseSkillDistillationReply(value)).toBeUndefined()
    }
  })
})
