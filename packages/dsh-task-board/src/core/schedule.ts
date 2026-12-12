/**
 * Minimal 5-field cron parsing and next-run computation for scheduled task
 * runs. Framework-free and dependency-free so the scheduler and controller
 * share one tiny pure module.
 *
 * Grammar: five whitespace-separated fields, 分 时 日 月 周. Every field
 * supports the wildcard, step (wildcard or range + "/n"), single value,
 * inclusive range a-b, and comma lists mixing any of those. Ranges: minutes
 * 0-59, hours 0-23, days 1-31, months 1-12, weekdays 0-7 (0 and 7 both mean
 * Sunday). When both the day and weekday fields are restricted they combine
 * with OR semantics (standard cron). Invalid expressions parse to null and
 * are rejected by the UI/controller.
 */

/** The parsed match sets of one cron expression. */
export interface CronSchedule {
  minutes: ReadonlySet<number>
  hours: ReadonlySet<number>
  days: ReadonlySet<number>
  months: ReadonlySet<number>
  /** Weekdays 0-6, 0 = Sunday (input 7 normalized to 0). */
  weekdays: ReadonlySet<number>
  /** Whether the day-of-month field was the literal '*' (unrestricted). */
  dayWildcard: boolean
  /** Whether the weekday field was the literal '*' (unrestricted). */
  weekdayWildcard: boolean
}

/** Calendar fields used by the local-time and IANA-timezone matchers. */
interface CronDateParts {
  minute: number
  hour: number
  day: number
  month: number
  weekday: number
}

/** Inclusive ranges per field, in cron order. */
const FIELD_RANGES: ReadonlyArray<readonly [number, number]> = [
  [0, 59], // minutes
  [0, 23], // hours
  [1, 31], // days
  [1, 12], // months
  [0, 7], // weekdays (7 = Sunday, normalized below)
]

/**
 * Parse a 5-field cron expression.
 * @returns the match sets, or null when the expression is invalid.
 */
export function parseCron(expr: string): CronSchedule | null {
  const fields = expr.trim().split(/\s+/)
  if (fields.length !== 5) return null
  const sets: Set<number>[] = []
  for (let index = 0; index < 5; index++) {
    const [min, max] = FIELD_RANGES[index]
    const set = new Set<number>()
    if (!parseField(fields[index], min, max, set)) return null
    sets.push(set)
  }
  const weekdays = new Set<number>()
  for (const day of sets[4]) weekdays.add(day === 7 ? 0 : day)
  return {
    minutes: sets[0],
    hours: sets[1],
    days: sets[2],
    months: sets[3],
    weekdays,
    // Only the literal '*' marks a field unrestricted: an explicit full
    // enumeration such as '1-31' is a restricted field and must not collapse
    // into the wildcard (it participates in day/weekday OR semantics).
    dayWildcard: fields[2] === '*',
    weekdayWildcard: fields[4] === '*',
  }
}

/** Whether the expression parses. */
export function isValidCron(expr: string): boolean {
  return parseCron(expr) !== null
}

/**
 * Compute the next matching instant after `fromMs` (ms epoch), in local time,
 * at minute granularity, strictly greater than `fromMs`. Returns the ms epoch
 * of the matching minute's start, or undefined for an impossible calendar rule.
 */
export function nextRunAtMs(expr: string, fromMs: number): number | undefined {
  const schedule = parseCron(expr)
  if (schedule === null) return undefined
  return scanCalendar(schedule, fromMs, at => matches(schedule, new Date(at)))
}

/**
 * Check that a user-supplied IANA time zone is supported by this runtime.
 * `Intl` is available in supported browsers and Node runtimes; returning
 * false rather than throwing keeps malformed persisted data recoverable.
 */
export function isValidTimeZone(value: unknown): value is string {
  if (typeof value !== 'string' || value.trim() === '' || value.length > 128) return false
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value }).format(0)
    return true
  } catch {
    return false
  }
}

/**
 * The host's resolved IANA zone, with a deterministic UTC fallback for
 * minimal runtimes. New durable rules may persist this value; legacy rules
 * intentionally leave it absent and retain their old local-time behavior.
 */
export function defaultTimeZone(): string {
  try {
    const value = Intl.DateTimeFormat().resolvedOptions().timeZone
    return isValidTimeZone(value) ? value : 'UTC'
  } catch {
    return 'UTC'
  }
}

/**
 * Compute the next cron occurrence in an explicit IANA time zone. The scan
 * advances in absolute minutes, so daylight-saving gaps are skipped and a
 * repeated wall-clock minute remains a distinct, deterministically keyed
 * instant. Passing `undefined` preserves the legacy local-time implementation.
 */
export function nextRunAtMsInTimeZone(expr: string, fromMs: number, timeZone: string | undefined): number | undefined {
  // Most rules store the local IANA zone. Native Date getters handle its DST
  // transitions without formatting thousands of wall-clock strings per rule.
  if (timeZone === undefined || timeZone === Intl.DateTimeFormat().resolvedOptions().timeZone) return nextRunAtMs(expr, fromMs)
  if (!isValidTimeZone(timeZone)) return undefined
  const schedule = parseCron(expr)
  if (schedule === null) return undefined
  const format = new Intl.DateTimeFormat('en-US', {
    timeZone,
    weekday: 'short',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    hourCycle: 'h23',
  })
  return scanCalendar(schedule, fromMs, at => matchesParts(schedule, timeZoneParts(format, at)))
}

const MINUTE_MS = 60_000
const DAY_MS = 24 * 60 * MINUTE_MS

/** Check absolute minutes only on UTC dates that can contain a matching local date. */
function scanCalendar(schedule: CronSchedule, fromMs: number, matchesInstant: (at: number) => boolean): number | undefined {
  if (!Number.isFinite(new Date(fromMs).getTime())) return undefined
  const first = (Math.floor(fromMs / MINUTE_MS) + 1) * MINUTE_MS
  // Eight years cover the leap-day gap across a non-leap century such as 2100.
  const limit = Math.min(8_640_000_000_000_000, fromMs + 8 * 366 * DAY_MS)
  for (let day = Math.floor(first / DAY_MS) * DAY_MS; day <= limit; day += DAY_MS) {
    // A zone offset can move a local date to either adjacent UTC day.
    let possible = false
    for (let shift = -1; shift <= 1; shift++) {
      const date = new Date(day + shift * DAY_MS)
      if (matchesCalendar(schedule, date.getUTCMonth() + 1, date.getUTCDate(), date.getUTCDay())) {
        possible = true
        break
      }
    }
    if (!possible) continue
    const last = Math.min(limit, day + DAY_MS - MINUTE_MS)
    // Absolute steps keep the two real occurrences of a repeated hour distinct.
    for (let at = Math.max(first, day); at <= last; at += MINUTE_MS) {
      if (matchesInstant(at)) return at
    }
  }
  return undefined
}

/** Advance a due slot past a sleep gap without replaying its backlog. */
export function advanceDueSlot(cron: string, due: number, now: number, timezone: string | undefined) {
  const following = nextRunAtMsInTimeZone(cron, due, timezone)
  const missed = following !== undefined && following <= now
  return { missed, nextRunAt: missed ? nextRunAtMsInTimeZone(cron, now, timezone) : following }
}

/** Parse one comma-list field into the match set. */
function parseField(field: string, min: number, max: number, out: Set<number>): boolean {
  if (field === '*') {
    for (let value = min; value <= max; value++) out.add(value)
    return true
  }
  for (const part of field.split(',')) {
    if (part === '') return false
    const [range, stepRaw] = part.split('/')
    let low: number
    let high: number
    if (range === '*') {
      low = min
      high = max
    } else if (range.includes('-')) {
      const [a, b] = range.split('-')
      if (a === '' || b === '' || !isDigits(a) || !isDigits(b)) return false
      low = Number(a)
      high = Number(b)
    } else if (isDigits(range)) {
      low = Number(range)
      high = Number(range)
    } else {
      return false
    }
    if (low < min || high > max || low > high) return false
    const step = stepRaw === undefined ? 1 : isDigits(stepRaw) ? Number(stepRaw) : NaN
    if (!Number.isInteger(step) || step < 1) return false
    for (let value = low; value <= high; value += step) out.add(value)
  }
  return true
}

/** Day/weekday OR semantics: a restricted day field alone gates, and vice versa. */
function matches(schedule: CronSchedule, date: Date): boolean {
  return matchesParts(schedule, {
    minute: date.getMinutes(),
    hour: date.getHours(),
    day: date.getDate(),
    month: date.getMonth() + 1,
    weekday: date.getDay(),
  })
}

function matchesParts(schedule: CronSchedule, date: CronDateParts): boolean {
  if (!schedule.minutes.has(date.minute)) return false
  if (!schedule.hours.has(date.hour)) return false
  return matchesCalendar(schedule, date.month, date.day, date.weekday)
}

function matchesCalendar(schedule: CronSchedule, month: number, day: number, weekday: number): boolean {
  if (!schedule.months.has(month)) return false
  const dayMatches = schedule.days.has(day)
  const weekdayMatches = schedule.weekdays.has(weekday)
  if (schedule.dayWildcard) return weekdayMatches
  if (schedule.weekdayWildcard) return dayMatches
  return dayMatches || weekdayMatches
}

function timeZoneParts(format: Intl.DateTimeFormat, at: number): CronDateParts {
  const parts = format.formatToParts(new Date(at))
  const value = (type: Intl.DateTimeFormatPartTypes): number => {
    const raw = parts.find(part => part.type === type)?.value
    return raw === undefined ? NaN : Number(raw)
  }
  const weekdayText = parts.find(part => part.type === 'weekday')?.value
  const weekdays: Record<string, number> = {
    Sun: 0,
    Mon: 1,
    Tue: 2,
    Wed: 3,
    Thu: 4,
    Fri: 5,
    Sat: 6,
  }
  const hour = value('hour')
  return {
    minute: value('minute'),
    // Some ICU builds render midnight as 24 despite h23; cron treats it as 0.
    hour: hour === 24 ? 0 : hour,
    day: value('day'),
    month: value('month'),
    weekday: weekdayText === undefined ? NaN : weekdays[weekdayText] ?? NaN,
  }
}

function isDigits(value: string): boolean {
  return /^\d+$/.test(value)
}
