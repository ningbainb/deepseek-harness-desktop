/** Only aggregate over verified, opted-in local reviews. Never send their timestamps to the browser. */
export interface WorkRhythm {
  taskId: string
  days: number
  hour: number
  minute: number
  cadence: 'daily' | 'weekdays' | 'weekly'
  weekday: number
  useRunDate?: true
}

/** A single explicit local calendar date. Keep identifiers, paths, ranges and timestamps literal. */
export function promptDay(prompt: string) {
  if (prompt.length > 16_000) return
  const dates = prompt.matchAll(/(20\d{2})(?:-(\d{2})-(\d{2})|年(\d{1,2})月(\d{1,2})日)/gu)
  const match = dates.next().value
  if (!match || !dates.next().done) return
  const before = prompt.slice(0, match.index)
  const after = prompt.slice(match.index + match[0].length)
  if (/[a-z0-9_./\\-]$/iu.test(before) || /^(?:[a-z0-9_/\\-]|\.\S)/iu.test(after)
    || !/\p{L}/u.test(before + after)) return
  const year = Number(match[1])
  const month = Number(match[2] ?? match[4])
  const day = Number(match[3] ?? match[5])
  const local = new Date(year, month - 1, day)
  if (local.getMonth() !== month - 1 || local.getDate() !== day) return
  return { before, after, year, month, day, iso: !!match[2] }
}

type PromptDay = NonNullable<ReturnType<typeof promptDay>>

export function matchesDay(slot: PromptDay, at: number) {
  const date = new Date(at)
  return date.getFullYear() === slot.year && date.getMonth() + 1 === slot.month && date.getDate() === slot.day
}

export function renderRunDate(slot: PromptDay, at: number) {
  const date = new Date(at)
  const y = date.getFullYear(), m = date.getMonth() + 1, d = date.getDate()
  const formatted = slot.iso ? [y, String(m).padStart(2, '0'), String(d).padStart(2, '0')].join('-') : y + '年' + m + '月' + d + '日'
  return slot.before + formatted + slot.after
}

export function rhythmCron({ minute, hour, cadence, weekday }: WorkRhythm): string {
  return [minute, hour, '*', '*', cadence === 'weekly' ? weekday : cadence === 'weekdays' ? '1-5' : '*'].join(' ')
}

export function parseRhythm(value: unknown): WorkRhythm | undefined {
  if (!value || typeof value !== 'object') return
  const { taskId, days, hour, minute, cadence, weekday, useRunDate } = value as WorkRhythm
  if (typeof taskId !== 'string' || !taskId || taskId.length > 128
    || !Number.isInteger(days) || days < 3 || days > 31 || !Number.isInteger(hour) || hour < 0 || hour > 23
    || !Number.isInteger(minute) || minute < 0 || minute > 59 || !Number.isInteger(weekday) || weekday < 0 || weekday > 6
    || !['daily', 'weekly', 'weekdays'].includes(cadence)) return
  if (useRunDate !== undefined && useRunDate !== true) return
  return { taskId, days, hour, minute, cadence, weekday, ...(useRunDate ? { useRunDate } : {}) }
}

const DAY = 86_400_000
/** Count each local calendar day once. A contiguous clock window must explain >= 80% of days.
 * Circular distance handles midnight. Calendar arithmetic avoids interpreting DST as a missed day. */
export function inferRhythm(taskId: string, starts: readonly number[], now: number): WorkRhythm | undefined {
  if (!Number.isSafeInteger(now) || now < 0 || now > 8.64e15) return
  const first = new Map<number, number>()
  let latest = -Infinity
  for (const time of starts) {
    if (!Number.isSafeInteger(time) || time > now || time < now - 30 * DAY) continue
    latest = Math.max(latest, time)
    const d = new Date(time)
    const day = Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / DAY
    const minute = d.getHours() * 60 + d.getMinutes()
    first.set(day, Math.min(first.get(day) ?? 1440, minute))
  }
  if (first.size < 3) return
  const days = [...first.keys()].sort((a, b) => a - b)
  const dow = (day: number) => new Date(day * DAY).getUTCDay()
  const weekday = dow(days[0]!)
  const span = days.at(-1)! - days[0]!
  const weekly = days.every(day => dow(day) === weekday)
  const weekdays = !weekly && days.every(day => dow(day) > 0 && dow(day) < 6)
  const cadence = weekly ? 'weekly' : weekdays ? 'weekdays' : 'daily'
  let expected = 0
  for (let i = 0; i <= span; i++) {
    const day = dow(days[0]! + i)
    if (weekly ? day === weekday : !weekdays || (day > 0 && day < 6)) expected++
  }
  if (days.length < expected * .8 || now - latest > (weekly ? 9 : 4) * DAY) return
  const clock = [...first.values()].sort((a, b) => a - b)
  const circular = [...clock, ...clock.map(min => min + 1440)]
  let best = 0
  let start = 0
  for (let i = 0, end = 0; i < clock.length; i++) {
    while (end < circular.length && circular[end]! - circular[i]! <= 60) end++
    if (end - i > best) { best = end - i; start = i }
  }
  if (best < clock.length * .8) return
  const median = circular[start + Math.floor(best / 2)]! % 1440
  return { taskId, days: days.length, hour: Math.floor(median / 60), minute: median % 60, cadence, weekday }
}
