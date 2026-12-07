export interface CalendarEvent {
  summary: string
  start: string
  end?: string
  description?: string
  location?: string
}

export const MAX_CALENDAR_EVALUATION_EVENTS = 4

const MAX_CALENDAR_ARGUMENT_BYTES = 16 * 1024
// ICS escaping and line folding can expand a valid request beyond the JSON byte limit.
const MAX_CALENDAR_ARTIFACT_BYTES = 40 * 1024
const MAX_SHORT_TEXT_LENGTH = 512
const MAX_DESCRIPTION_LENGTH = 4096
const MAX_FILENAME_LENGTH = 240
const INVALID_TEXT = /[\x00-\x1f\x7f\uD800-\uDFFF]/u
const INVALID_MULTILINE_TEXT = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\uD800-\uDFFF]/u

function bounded(value: string, limit: number): boolean {
  return typeof value === 'string' && value.length <= limit && new TextEncoder().encode(value).byteLength <= limit
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function validText(value: unknown, limit: number, multiline = false): value is string {
  const invalid = multiline ? INVALID_MULTILINE_TEXT : INVALID_TEXT
  return typeof value === 'string' && value.length <= limit && Boolean(value.trim()) && !invalid.test(value)
}

function normalizeCalendarDate(value: string): string | undefined {
  const match = /^(\d{4}-\d{2}-\d{2})(?:T([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?(Z|[+-](?:[01]\d|2[0-3]):[0-5]\d))?$/u.exec(value)
  if (!match || match[1].startsWith('0000')) return undefined
  const [, day, hour, minute, second = '00', offset] = match
  const midnight = new Date(`${day}T00:00:00Z`)
  if (!Number.isFinite(midnight.getTime()) || midnight.toISOString().slice(0, 10) !== day) return undefined
  if (hour === undefined) return day

  const instant = new Date(`${day}T${hour}:${minute}:${second}${offset}`)
  if (!Number.isFinite(instant.getTime()) || instant.getUTCFullYear() < 1 || instant.getUTCFullYear() > 9999) return undefined
  return instant.toISOString().replace('.000Z', 'Z')
}

function validEnd(start: string, end: string | undefined): boolean {
  return end === undefined || (start.length === end.length && start < end)
}

function normalizeCalendarEvent(input: CalendarEvent): CalendarEvent | undefined {
  const start = normalizeCalendarDate(input.start)
  const end = input.end === undefined ? undefined : normalizeCalendarDate(input.end)
  if (!start || (input.end !== undefined && !end) || !validEnd(start, end)) return undefined
  const description = input.description?.replace(/\r\n?/gu, '\n')
  const { summary, location } = input
  return { summary, start, ...(end === undefined ? {} : { end }),
    ...(description === undefined ? {} : { description }), ...(location === undefined ? {} : { location }) }
}

interface CalendarEvaluationArguments {
  events: CalendarEvent[]
  filename?: string
}

const eventInputFields = new Set(['summary', 'start', 'end', 'description', 'location'])
const toolInputFields = new Set(['operation', 'events', 'filename'])

function parseCalendarPayload(value: string, kind: 'reference' | 'tool'): CalendarEvaluationArguments | undefined {
  if (!bounded(value, MAX_CALENDAR_ARGUMENT_BYTES)) return undefined
  let parsed: unknown
  try {
    parsed = JSON.parse(value)
  } catch {
    return undefined
  }
  if (!isRecord(parsed) || !Array.isArray(parsed.events)
    || !parsed.events.length || parsed.events.length > MAX_CALENDAR_EVALUATION_EVENTS) return undefined
  const topLevelFields = Object.keys(parsed)
  if (kind === 'reference' && topLevelFields.length !== 1) return undefined
  if (kind === 'tool' && (parsed.operation !== 'ics' || topLevelFields.some(key => !toolInputFields.has(key)))) return undefined
  const { filename } = parsed
  if (filename !== undefined && (!validText(filename, MAX_FILENAME_LENGTH) || !bounded(filename, MAX_FILENAME_LENGTH))) return undefined

  const events: CalendarEvent[] = []
  let fields = topLevelFields.length
  for (const row of parsed.events) {
    if (!isRecord(row)) return undefined
    const keys = Object.keys(row)
    const { summary, start, end, description, location } = row
    if (keys.some(key => !eventInputFields.has(key)) || !validText(summary, MAX_SHORT_TEXT_LENGTH)
      || typeof start !== 'string' || (end !== undefined && typeof end !== 'string')
      || (description !== undefined && !validText(description, MAX_DESCRIPTION_LENGTH, true))
      || (location !== undefined && !validText(location, MAX_SHORT_TEXT_LENGTH))) return undefined

    const normalized = normalizeCalendarEvent({ summary, start, end, description, location })
    if (!normalized) return undefined
    // Keep the original offset-aware dates for the serializer to convert.
    events.push({ ...normalized, start, ...(end === undefined ? {} : { end }) })
    fields += keys.length
  }

  // JSON.parse collapses duplicate keys. Count complete string tokens followed by a colon in the valid JSON.
  for (const token of value.matchAll(/"(?:\\.|[^"\\])*"(\s*:)?/gsu)) {
    if (token[1] !== undefined) fields -= 1
  }
  return fields === 0 ? { events, ...(filename === undefined ? {} : { filename }) } : undefined
}

export function parseCalendarEvaluationEvents(value: string): CalendarEvent[] | undefined {
  return parseCalendarPayload(value, 'reference')?.events
}

export function parseCalendarEvaluationToolArguments(value: string): CalendarEvaluationArguments | undefined {
  return parseCalendarPayload(value, 'tool')
}

function canonicalOutput(events: readonly CalendarEvent[]): string {
  return `[${events.map(event => JSON.stringify(event)).sort().join(',')}]`
}

export function expectedCalendarEvaluationOutput(events: readonly CalendarEvent[]): string {
  return canonicalOutput(events.map(event => {
    const normalized = normalizeCalendarEvent(event)
    if (!normalized) throw new Error('Invalid calendar evaluation event date.')
    return normalized
  }))
}

interface CalendarProperty {
  value: string
  dateOnly: boolean
}

const calendarProperties = new Map<string, string | undefined>([
  ['VERSION', '2.0'], ['PRODID', undefined], ['CALSCALE', 'GREGORIAN'], ['METHOD', 'PUBLISH'], ['X-PUBLISHED-TTL', 'PT1H'],
])
const eventProperties = new Set(['UID', 'DTSTAMP', 'SUMMARY', 'DTSTART', 'DTEND', 'DESCRIPTION', 'LOCATION'])

function unfoldCalendar(ics: string): string[] | undefined {
  if (!bounded(ics, MAX_CALENDAR_ARTIFACT_BYTES) || !ics.endsWith('\r\n')) return undefined
  const lines: string[] = []
  for (const line of ics.slice(0, -2).split('\r\n')) {
    const fold = line.startsWith(' ') || line.startsWith('\t')
    const content = fold ? line.slice(1) : line
    if (!content || INVALID_MULTILINE_TEXT.test(content) || /[\r\n]/u.test(content)) return undefined
    if (!fold) lines.push(content)
    else if (lines.length) lines[lines.length - 1] += content
    else return undefined
  }
  return lines
}

function readIcsDate(property: CalendarProperty | undefined): string | undefined {
  if (!property) return undefined
  const match = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})Z)?$/u.exec(property.value)
  if (!match) return undefined
  const [, year, month, day, hour, minute, second] = match
  if (property.dateOnly !== (hour === undefined)) return undefined
  const date = `${year}-${month}-${day}`
  return normalizeCalendarDate(property.dateOnly ? date : `${date}T${hour}:${minute}:${second}Z`)
}

function readIcsText(property: CalendarProperty | undefined, limit: number, multiline = false): string | undefined {
  if (!property || !/^(?:[^\\,;]|\\[\\,;nN])+$/u.test(property.value)) return undefined
  const text = property.value.replace(/\\([\\,;nN])/gu, (_escape, character: string) => /[nN]/u.test(character) ? '\n' : character)
  return validText(text, limit, multiline) ? text : undefined
}

function readIcsEvent(properties: ReadonlyMap<string, CalendarProperty>): { uid: string; event: CalendarEvent } | undefined {
  const uid = properties.get('UID')?.value
  const summary = readIcsText(properties.get('SUMMARY'), MAX_SHORT_TEXT_LENGTH)
  const start = readIcsDate(properties.get('DTSTART'))
  const end = readIcsDate(properties.get('DTEND'))
  const description = readIcsText(properties.get('DESCRIPTION'), MAX_DESCRIPTION_LENGTH, true)
  const location = readIcsText(properties.get('LOCATION'), MAX_SHORT_TEXT_LENGTH)
  if (!uid?.trim() || !readIcsDate(properties.get('DTSTAMP')) || !summary || !start
    || (properties.has('DTEND') && !end) || !validEnd(start, end)
    || (properties.has('DESCRIPTION') && description === undefined)
    || (properties.has('LOCATION') && location === undefined)) return undefined
  return { uid, event: { summary, start, ...(end === undefined ? {} : { end }),
    ...(description === undefined ? {} : { description }), ...(location === undefined ? {} : { location }) } }
}

/** Read the subset emitted by the Utility Kit calendar serializer. */
export function readCalendarEvaluationOutput(ics: string): string | undefined {
  const lines = unfoldCalendar(ics)
  if (!lines || lines[0] !== 'BEGIN:VCALENDAR' || lines.at(-1) !== 'END:VCALENDAR') return undefined

  const headers = new Set<string>()
  const uids = new Set<string>()
  const events: CalendarEvent[] = []
  let event: Map<string, CalendarProperty> | undefined
  for (const line of lines.slice(1, -1)) {
    if (line === 'BEGIN:VEVENT') {
      if (event || events.length === MAX_CALENDAR_EVALUATION_EVENTS) return undefined
      event = new Map()
      continue
    }
    if (line === 'END:VEVENT') {
      const parsed = event && readIcsEvent(event)
      if (!parsed || uids.has(parsed.uid)) return undefined
      uids.add(parsed.uid)
      events.push(parsed.event)
      event = undefined
      continue
    }

    const match = /^([A-Z-]+)(;VALUE=DATE)?:(.+)$/su.exec(line)
    if (!match) return undefined
    const [, name, dateParameter, value] = match
    if (name !== 'DESCRIPTION' && value.includes('\t')) return undefined
    if (dateParameter && name !== 'DTSTART' && name !== 'DTEND') return undefined
    if (event) {
      if (!eventProperties.has(name) || event.has(name)) return undefined
      event.set(name, { value, dateOnly: dateParameter !== undefined })
    } else {
      const requiredValue = calendarProperties.get(name)
      if (events.length || !calendarProperties.has(name) || headers.has(name) || !value.trim()
        || (requiredValue !== undefined && value !== requiredValue)) return undefined
      headers.add(name)
    }
  }
  if (event || !events.length || !headers.has('VERSION') || !headers.has('PRODID')) return undefined
  return canonicalOutput(events)
}
