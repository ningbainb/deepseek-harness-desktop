import { randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'
import type { DateArray, EventAttributes } from 'ics'
import { leaf } from './paths.ts'

const require = createRequire(import.meta.url)
export interface CalendarEvent {
  summary: string
  start: string
  end?: string
  description?: string
  location?: string
}

export interface SkillDraft {
  name: string
  description: string
  body: string
}

export function textValue(value: unknown, label: string, max: number, multiline = false): string {
  const invalid = multiline ? /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/u : /[\x00-\x1f\x7f]/u
  if (typeof value !== 'string' || !value.trim() || value.length > max || invalid.test(value) || !value.isWellFormed()) {
    throw new Error(`Invalid ${label}.`)
  }
  return value
}

function calendarDate(input: unknown): { allDay: boolean; utc: Date } {
  if (typeof input !== 'string') throw new Error('Specify a calendar date or a time with a UTC offset.')
  const match = /^(\d{4}-\d{2}-\d{2})(?:T([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?(Z|[+-](?:[01]\d|2[0-3]):[0-5]\d))?$/u.exec(input)
  if (!match || match[1]?.startsWith('0000')) throw new Error('Specify YYYY-MM-DD or an ISO date-time with a UTC offset.')
  const day = new Date(`${match[1]}T00:00:00Z`)
  if (!Number.isFinite(day.getTime()) || day.toISOString().slice(0, 10) !== match[1]) {
    throw new Error('Invalid calendar date.')
  }
  if (!match[2]) return { allDay: true, utc: day }
  const utc = new Date(`${match[1]}T${match[2]}:${match[3]}:${match[4] ?? '00'}${match[5]}`)
  if (!Number.isFinite(utc.getTime()) || utc.getUTCFullYear() < 1 || utc.getUTCFullYear() > 9999) {
    throw new Error('Invalid calendar date or offset.')
  }
  return { allDay: false, utc }
}

function foldCalendarLine(line: string): string {
  let bytes = 0
  let folded = ''
  for (const character of line) {
    const size = Buffer.byteLength(character)
    if (bytes + size > 75) {
      folded += '\r\n '
      bytes = 1
    }
    folded += character
    bytes += size
  }
  return folded
}

function utcText(value: Date): string {
  return value.toISOString().replace(/[-:]|\.\d{3}/gu, '')
}

function calendarValue(value: ReturnType<typeof calendarDate>): DateArray | string {
  const date = value.utc
  return value.allDay ? [date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate()] : utcText(date)
}

export function calendar(events: readonly CalendarEvent[], now = new Date()): string {
  if (!events.length || events.length > 50) throw new Error('Provide 1 to 50 calendar events.')
  const records = events.map(event => {
    const start = calendarDate(event.start)
    const end = event.end === undefined ? undefined : calendarDate(event.end)
    if (end && (start.allDay !== end.allDay || start.utc >= end.utc)) {
      throw new Error('Event end must be later than its start and use the same date or date-time form.')
    }
    return {
      productId: '-//DeepSeek Harness Desktop//Utility Kit//EN',
      uid: randomUUID() + '@deepseek-harness-desktop',
      timestamp: utcText(now),
      start: calendarValue(start), startInputType: 'utc' as const, startOutputType: 'utc' as const,
      ...(end ? { end: calendarValue(end), endInputType: 'utc' as const, endOutputType: 'utc' as const } : {}),
      title: textValue(event.summary, 'event summary', 512),
      ...(event.description !== undefined ? {
        description: textValue(event.description, 'event description', 4096, true).replace(/\r\n?/gu, '\n'),
      } : {}),
      ...(event.location !== undefined ? { location: textValue(event.location, 'event location', 512) } : {}),
    }
  })
  const { createEvents } = require('ics') as typeof import('ics')
  // The public typings require an end or duration, while the writer accepts a start-only event.
  const { error, value } = createEvents(records as EventAttributes[])
  if (error || typeof value !== 'string') throw new Error('Unable to serialize the calendar events.')
  // ics formats the year of all-day arrays without leading zeros.
  const padded = value.replace(/^(DT(?:START|END);VALUE=DATE:)(\d{5,7})(?=\r?$)/gmu,
    (_line, prefix: string, date: string) => prefix + date.padStart(8, '0'))
  // Fold logical lines by UTF-8 bytes for standard Chinese calendar import.
  return padded.replace(/\r?\n[\t ]/gu, '').split(/\r?\n/u).map(foldCalendarLine).join('\r\n')
}

export function skillDraft(input: SkillDraft): { path: string; text: string; description: string; bodyOffset: number } {
  const name = leaf(textValue(input.name, 'skill name', 64))
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(name)) throw new Error('Skill name must use lowercase letters, digits, and single hyphens.')
  const description = textValue(input.description, 'skill description', 1024).trim()
  const body = textValue(input.body, 'skill instructions', 24576, true).replace(/\r\n?/gu, '\n').trim()
  const quotedDescription = `'${description.replaceAll("'", "''")}'`
  const header = `---\nname: '${name}'\ndescription: ${quotedDescription}\n---\n\n`
  return { path: `${name}/SKILL.md`, text: `${header}${body}\n`, description, bodyOffset: header.length }
}
