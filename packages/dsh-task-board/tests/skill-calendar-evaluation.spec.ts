import { describe, expect, it } from 'vitest'
import {
  expectedCalendarEvaluationOutput,
  parseCalendarEvaluationEvents,
  parseCalendarEvaluationToolArguments,
  readCalendarEvaluationOutput,
} from '../src/core/skill-calendar-evaluation.ts'

const timed = { summary: '  会议,复核;目录\\n  ', start: '2027-01-01T01:03+08:00', end: '2026-12-31T12:04:05-05:00' }
const allDay = { summary: '休假', start: '2028-02-29', end: '2028-03-01' }
const noEnd = { summary: '午饭', start: '0001-01-01' }
const withDetails = {
  ...allDay,
  description: '第一行\r\n\t第二行,复核;目录\\n\r末行',
  location: '  三楼,东侧;A\\B:会议室  ',
}

function input(...events: unknown[]): string {
  return JSON.stringify({ events })
}

function ics(...events: string[][]): string {
  return [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'CALSCALE:GREGORIAN', 'PRODID:-//Fixture//Calendar//EN', 'METHOD:PUBLISH',
    'X-PUBLISHED-TTL:PT1H',
    ...events.flatMap((event, index) => [
      'BEGIN:VEVENT', `UID:fixture-${index}`, 'DTSTAMP:20261208T000000Z', ...event, 'END:VEVENT',
    ]),
    'END:VCALENDAR', '',
  ].join('\r\n')
}

const timedLines = ['SUMMARY:  会议\\,复', ' 核\\;目录\\\\n  ', 'DTSTART:20261231T170300Z', 'DTEND:20261231T170405Z']
const allDayLines = ['SUMMARY:休假', 'DTSTART;VALUE=DATE:20280229', 'DTEND;VALUE=DATE:20280301']
const noEndLines = ['SUMMARY:午饭', 'DTSTART;VALUE=DATE:00010101']

describe('calendar evaluation input', () => {
  it('preserves event text and input offsets for the serializer', () => {
    expect(parseCalendarEvaluationEvents(input(timed, allDay, noEnd))).toEqual([timed, allDay, noEnd])
    const summary = '所'.repeat(510) + ':空'
    expect(parseCalendarEvaluationEvents(input({ ...allDay, summary }))).toEqual([{ ...allDay, summary }])
  })

  it('normalizes line endings in descriptions and retains location text exactly', () => {
    expect(parseCalendarEvaluationEvents(input(withDetails))).toEqual([{
      ...withDetails, description: '第一行\n\t第二行,复核;目录\\n\n末行',
    }])
    expect(parseCalendarEvaluationEvents(input({ ...allDay, description: '所'.repeat(4096) }))).toEqual([
      { ...allDay, description: '所'.repeat(4096) },
    ])
  })

  it.each([
    ['non-JSON text', '```json\n' + input(timed) + '\n```'],
    ['a bare array', JSON.stringify([timed])],
    ['an extra top-level field', JSON.stringify({ events: [timed], destination: 'workspace' })],
    ['an extra event property', input({ ...timed, organizer: 'owner' })],
    ['a duplicate field', input(timed).replace('"summary":', '"summ\\u0061ry":"other","summary":')],
    ['a duplicate top-level field', '{"events":[],' + input(timed).slice(1)],
    ['zero events', input()],
    ['five events', input(timed, allDay, noEnd, allDay, timed)],
    ['missing summary', input({ start: allDay.start })],
    ['blank summary', input({ ...timed, summary: '  ' })],
    ['summary too long', input({ ...timed, summary: '所'.repeat(513) })],
    ['unpaired surrogate', input({ ...timed, summary: '\ud800' })],
    ['line injection', input({ ...timed, summary: 'Meeting\r\nEND:VEVENT' })],
    ['blank description', input({ ...timed, description: '\r\n\t ' })],
    ['invalid description control', input({ ...timed, description: 'draft\vitems' })],
    ['description too long', input({ ...timed, description: 'x'.repeat(4097) })],
    ['invalid location control', input({ ...timed, location: 'Meeting\nRoom' })],
    ['location too long', input({ ...timed, location: 'x'.repeat(513) })],
    ['null end', input({ ...timed, end: null })],
    ['floating time', input({ ...timed, start: '2027-01-01T01:03' })],
    ['invalid offset', input({ ...timed, start: '2027-01-01T01:03+24:01' })],
    ['invalid leap day', input({ ...allDay, start: '2027-02-29' })],
    ['UTC year underflow', input({ ...noEnd, start: '0001-01-01T00:00+01:00' })],
    ['UTC year overflow', input({ ...noEnd, start: '9999-12-31T23:59-01:00' })],
    ['non-increasing UTC interval', input({ ...timed, end: '2026-12-31T12:03:00-05:00' })],
    ['non-exclusive all-day end', input({ ...allDay, end: allDay.start })],
    ['mixed start/end types', input({ ...allDay, end: '2028-03-01T00:00:00Z' })],
  ])('rejects %s', (_label, value) => {
    expect(parseCalendarEvaluationEvents(value)).toBeUndefined()
  })
})

describe('calendar evaluation tool arguments', () => {
  it('accepts Utility Kit ICS arguments with an optional output filename', () => {
    expect(parseCalendarEvaluationToolArguments(JSON.stringify({ operation: 'ics', events: [timed] }))).toEqual({ events: [timed] })
    const filename = '项目复核.ICS'
    expect(parseCalendarEvaluationToolArguments(JSON.stringify({ operation: 'ics', events: [withDetails], filename }))).toEqual({
      filename, events: [{ ...withDetails, description: '第一行\n\t第二行,复核;目录\\n\n末行' }],
    })
  })

  it.each([
    ['a non-ICS operation', JSON.stringify({ operation: 'zip', events: [timed] })],
    ['a missing operation', input(timed)],
    ['a workspace destination', JSON.stringify({ operation: 'ics', events: [timed], destination: 'work' })],
    ['a duplicate operation', '{"operation":"zip","operation":"ics","events":[' + JSON.stringify(timed) + ']}'],
    ['a non-string filename', JSON.stringify({ operation: 'ics', events: [timed], filename: null })],
    ['a filename control', JSON.stringify({ operation: 'ics', events: [timed], filename: 'review\n.ics' })],
    ['a filename over 240 bytes', JSON.stringify({ operation: 'ics', events: [timed], filename: '所'.repeat(79) + '.ics' })],
  ])('rejects %s', (_label, value) => {
    expect(parseCalendarEvaluationToolArguments(value)).toBeUndefined()
  })
})

describe('calendar evaluation artifact', () => {
  it('projects folded and escaped summaries, Gregorian dates and UTC instants', () => {
    const projected = [
      { summary: timed.summary, start: '2026-12-31T17:03:00Z', end: '2026-12-31T17:04:05Z' },
      allDay,
      noEnd,
    ]
    expect(expectedCalendarEvaluationOutput([timed, allDay, noEnd])).toBe(JSON.stringify(projected))
    expect(readCalendarEvaluationOutput(ics(allDayLines, noEndLines, timedLines))).toBe(JSON.stringify(projected))
  })

  it('projects escaped event details with the same line endings and whitespace as the intended event', () => {
    const projected = JSON.stringify([{
      ...allDay, description: '第一行\n\t第二行,复核;目录\\n\n末行', location: withDetails.location,
    }])
    expect(expectedCalendarEvaluationOutput([withDetails])).toBe(projected)
    expect(readCalendarEvaluationOutput(ics([
      'LOCATION:  三楼\\,东侧\\;A\\\\B:会议室  ', ...allDayLines,
      'DESCRIPTION:第一行\\n\t第二行\\,复核\\;目', ' 录\\\\n\\n末行',
    ]))).toBe(projected)

    const request = { ...allDay, description: 'Bring agenda.\nConfirm owners.', location: 'Building A, Room 2' }
    const artifact = ics([...allDayLines, 'DESCRIPTION:Bring agenda.\\nConfirm owners.', 'LOCATION:Building A\\, Room 2'])
    expect(readCalendarEvaluationOutput(artifact)).toBe(JSON.stringify([request]))
  })

  it('reads an artifact that expands beyond the argument cap through ICS text escaping', () => {
    const description = ',;'.repeat(1600)
    const events = Array.from({ length: 4 }, () => ({ ...allDay, description }))
    const escapedDescription = ['DESCRIPTION:' + '\\,\\;'.repeat(16),
      ...Array.from({ length: 88 }, () => ' ' + '\\,\\;'.repeat(18))]
    const output = ics(...events.map(() => [...allDayLines, ...escapedDescription]))
    expect(parseCalendarEvaluationEvents(input(...events))).toEqual(events)
    expect(readCalendarEvaluationOutput(output)).toBe(JSON.stringify(events))
  })

  it('compares an unordered set of events while retaining identical event counts', () => {
    const reorderedProperties = [...allDayLines].reverse()
    expect(readCalendarEvaluationOutput(ics(noEndLines, reorderedProperties, allDayLines))).toBe(
      expectedCalendarEvaluationOutput([allDay, allDay, noEnd]),
    )
    expect(readCalendarEvaluationOutput(ics(noEndLines, allDayLines))).not.toBe(
      expectedCalendarEvaluationOutput([allDay, allDay, noEnd]),
    )
  })

  it('retains changed summaries, times and optional end dates in the comparison', () => {
    expect(readCalendarEvaluationOutput(ics(['SUMMARY:休假 ', allDayLines[1], allDayLines[2]]))).toBe(
      JSON.stringify([{ ...allDay, summary: '休假 ' }]),
    )
    expect(readCalendarEvaluationOutput(ics([allDayLines[0], 'DTSTART;VALUE=DATE:20280228', allDayLines[2]]))).toBe(
      JSON.stringify([{ ...allDay, start: '2028-02-28' }]),
    )
    expect(readCalendarEvaluationOutput(ics(allDayLines.slice(0, 2)))).toBe(
      JSON.stringify([{ summary: '休假', start: '2028-02-29' }]),
    )
  })

  it.each([
    ['missing calendar envelope', ics(allDayLines).replace('BEGIN:VCALENDAR\r\n', '')],
    ['extra calendar', ics(allDayLines) + ics(noEndLines)],
    ['missing event', ics()],
    ['extra events', ics(allDayLines, allDayLines, noEndLines, allDayLines, noEndLines)],
    ['event smuggled outside the envelope', ics(allDayLines) + 'BEGIN:VEVENT\r\nEND:VEVENT\r\n'],
    ['injected attendee', ics([...allDayLines, 'ATTENDEE:mailto:test@example.invalid'])],
    ['injected alarm', ics([...allDayLines, 'BEGIN:VALARM', 'END:VALARM'])],
    ['stray LF', ics(allDayLines).replace('SUMMARY:休假', 'SUMMARY:休\n假')],
    ['duplicate summary', ics(['SUMMARY:duplicate', ...allDayLines])],
    ['duplicate description', ics([...allDayLines, 'DESCRIPTION:one', 'DESCRIPTION:two'])],
    ['invalid description escape', ics([...allDayLines, 'DESCRIPTION:会议\\x'])],
    ['multiline location', ics([...allDayLines, 'LOCATION:会议\\n室'])],
    ['tab in a header', ics(allDayLines).replace('-//Fixture', '-//\tFixture')],
    ['duplicate DTSTART in different forms', ics([...allDayLines, 'DTSTART:20280229T000000Z'])],
    ['duplicate UID', ics(allDayLines, noEndLines).replace('UID:fixture-1', 'UID:fixture-0')],
    ['missing summary', ics(allDayLines.slice(1))],
    ['invalid escape', ics(['SUMMARY:会议\\x', allDayLines[1]])],
    ['unescaped comma', ics(['SUMMARY:会议,复核', allDayLines[1]])],
    ['invalid calendar date', ics(['SUMMARY:休假', 'DTSTART;VALUE=DATE:20270229'])],
    ['timed event without UTC', ics(['SUMMARY:午饭', 'DTSTART:20281229T080000'])],
    ['DATE payload without DATE parameter', ics(['SUMMARY:休假', 'DTSTART:20280229'])],
    ['non-increasing end', ics([allDayLines[0], allDayLines[1], 'DTEND;VALUE=DATE:20280229'])],
    ['mixed start/end forms', ics([allDayLines[0], allDayLines[1], 'DTEND:20280229T170405Z'])],
    ['oversized content', ics([`SUMMARY:${'所'.repeat(16_384)}`, allDayLines[1]])],
  ])('rejects %s', (_label, value) => {
    expect(readCalendarEvaluationOutput(value)).toBeUndefined()
  })
})
