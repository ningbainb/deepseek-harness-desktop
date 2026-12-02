/**
 * Cron parser + next-run tests: expression validity, field-set parsing, and
 * next-run computation across minute/day/month/weekday boundaries.
 */
import { execFileSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import { isValidCron, isValidTimeZone, nextRunAtMs, nextRunAtMsInTimeZone, parseCron } from '../src/core/schedule.ts'

/** Local-time ms epoch helper. */
function at(year: number, month: number, day: number, hour: number, minute: number, second = 0): number {
  return new Date(year, month - 1, day, hour, minute, second).getTime()
}

describe('isValidCron', () => {
  it('accepts well-formed expressions', () => {
    expect(isValidCron('* * * * *')).toBe(true)
    expect(isValidCron('*/5 * * * *')).toBe(true)
    expect(isValidCron('0 9 * * 1')).toBe(true)
    expect(isValidCron('1,15,30 * * * *')).toBe(true)
    expect(isValidCron('0 0 1 1 *')).toBe(true)
    expect(isValidCron('0 8-18/2 * * *')).toBe(true)
    expect(isValidCron('  0  9  *  *  *  ')).toBe(true) // padded whitespace
  })

  it('rejects malformed expressions', () => {
    expect(isValidCron('')).toBe(false)
    expect(isValidCron('   ')).toBe(false)
    expect(isValidCron('* * * *')).toBe(false) // four fields
    expect(isValidCron('* * * * * *')).toBe(false) // six fields
    expect(isValidCron('60 * * * *')).toBe(false) // minutes out of range
    expect(isValidCron('* 24 * * *')).toBe(false) // hours out of range
    expect(isValidCron('* * 0 * *')).toBe(false) // days out of range
    expect(isValidCron('* * * 13 *')).toBe(false) // months out of range
    expect(isValidCron('* * * * 8')).toBe(false) // weekdays out of range
    expect(isValidCron('a b c d e')).toBe(false)
    expect(isValidCron('* * * * */0')).toBe(false) // zero step
    expect(isValidCron('5-1 * * * *')).toBe(false) // inverted range
  })
})

describe('parseCron', () => {
  it('parses wildcard fields into full sets', () => {
    const schedule = parseCron('* * * * *')!
    expect(schedule.minutes.size).toBe(60)
    expect(schedule.hours.size).toBe(24)
    expect(schedule.days.size).toBe(31)
    expect(schedule.months.size).toBe(12)
    expect(schedule.weekdays.size).toBe(7)
  })

  it('parses steps, ranges, and lists', () => {
    const stepped = parseCron('*/15 * * * *')!
    expect([...stepped.minutes]).toEqual([0, 15, 30, 45])
    const ranged = parseCron('* 1-5 * * *')!
    expect([...ranged.hours]).toEqual([1, 2, 3, 4, 5])
    const listed = parseCron('1,15,30 * * * *')!
    expect([...listed.minutes]).toEqual([1, 15, 30])
    const mixed = parseCron('1,30-45/5 * * * *')!
    expect([...mixed.minutes]).toEqual([1, 30, 35, 40, 45])
  })

  it('normalizes weekday 7 to 0 (Sunday)', () => {
    expect([...(parseCron('* * * * 7')!.weekdays)]).toEqual([0])
    expect([...(parseCron('* * * * 0')!.weekdays)]).toEqual([0])
    const both = parseCron('* * * * 0,7')!
    expect([...both.weekdays]).toEqual([0])
  })

  it('returns null for invalid input', () => {
    expect(parseCron('')).toBeNull()
    expect(parseCron('* * * *')).toBeNull()
    expect(parseCron('61 * * * *')).toBeNull()
  })
})

describe('nextRunAtMs', () => {
  it('fires every minute, strictly after the from instant', () => {
    expect(nextRunAtMs('* * * * *', at(2026, 1, 1, 10, 0, 30))).toBe(at(2026, 1, 1, 10, 1, 0))
    // Already exactly on a minute boundary → the next minute.
    expect(nextRunAtMs('* * * * *', at(2026, 1, 1, 10, 0, 0))).toBe(at(2026, 1, 1, 10, 1, 0))
  })

  it('advances legacy local schedules through the repeated autumn hour', () => {
    // Start a separate runtime so the test never changes the host process time zone.
    const module = new URL('../src/core/schedule.ts', import.meta.url).href
    const script = `import { nextRunAtMs } from ${JSON.stringify(module)};
      const repeated = Date.UTC(2026, 10, 1, 6, 10);
      console.log(JSON.stringify([
        nextRunAtMs('* * * * *', repeated),
        nextRunAtMs('30 1 * * *', Date.UTC(2026, 10, 1, 5, 30)),
      ]))`
    const output = execFileSync(process.execPath, ['--input-type=module', '-e', script], {
      env: { ...process.env, TZ: 'America/New_York' }, encoding: 'utf8', windowsHide: true,
    })
    expect(JSON.parse(output)).toEqual([Date.UTC(2026, 10, 1, 6, 11), Date.UTC(2026, 10, 1, 6, 30)])
  })

  it('honours step expressions', () => {
    expect(nextRunAtMs('*/5 * * * *', at(2026, 1, 1, 10, 0, 30))).toBe(at(2026, 1, 1, 10, 5, 0))
    expect(nextRunAtMs('*/5 * * * *', at(2026, 1, 1, 10, 3, 0))).toBe(at(2026, 1, 1, 10, 5, 0))
  })

  it('crosses day boundaries for a fixed time', () => {
    expect(nextRunAtMs('0 9 * * *', at(2026, 1, 1, 8, 59))).toBe(at(2026, 1, 1, 9, 0))
    expect(nextRunAtMs('0 9 * * *', at(2026, 1, 1, 9, 1))).toBe(at(2026, 1, 2, 9, 0))
  })

  it('crosses month boundaries', () => {
    expect(nextRunAtMs('0 0 1 * *', at(2026, 1, 15, 0, 0))).toBe(at(2026, 2, 1, 0, 0))
    expect(nextRunAtMs('0 0 1 12 *', at(2026, 6, 1, 0, 0))).toBe(at(2026, 12, 1, 0, 0))
  })

  it('matches weekdays (0 and 7 both Sunday)', () => {
    // 2026-01-01 is a Thursday.
    expect(nextRunAtMs('0 9 * * 1', at(2026, 1, 1, 0, 0))).toBe(at(2026, 1, 5, 9, 0))
    expect(nextRunAtMs('0 9 * * 0', at(2026, 1, 1, 0, 0))).toBe(at(2026, 1, 4, 9, 0))
    expect(nextRunAtMs('0 9 * * 7', at(2026, 1, 1, 0, 0))).toBe(at(2026, 1, 4, 9, 0))
  })

  it('combines restricted day and weekday fields with OR semantics', () => {
    // Monday 2026-01-05: the weekday matches even though the day (15) does not.
    expect(nextRunAtMs('0 9 15 * 1', at(2026, 1, 5, 0, 0))).toBe(at(2026, 1, 5, 9, 0))
    // Friday 2026-01-16 with only day 15 → next month's 15th.
    expect(nextRunAtMs('0 9 15 * *', at(2026, 1, 16, 0, 0))).toBe(at(2026, 2, 15, 9, 0))
  })

  it('treats an explicit day range as restricted, not the * wildcard', () => {
    // "1-31" enumerates every day but is NOT the * wildcard: combined with a
    // restricted weekday (Monday) the OR semantics fire every day, so the very
    // first 9:00 (Thursday 2026-01-01) matches. Treating 1-31 as * would
    // incorrectly defer to the next Monday (2026-01-05).
    expect(nextRunAtMs('0 9 1-31 * 1', at(2026, 1, 1, 0, 0))).toBe(at(2026, 1, 1, 9, 0))
  })

  it('does not collapse a numeric day into the * wildcard', () => {
    // Day 31 only: the 31st, never every day.
    expect(nextRunAtMs('0 9 31 * *', at(2026, 1, 1, 0, 0))).toBe(at(2026, 1, 31, 9, 0))
  })

  it('keeps a leap-day schedule armed across the non-leap century', () => {
    expect(nextRunAtMs('0 9 29 2 *', at(2096, 2, 29, 9, 0))).toBe(at(2104, 2, 29, 9, 0))
  })

  it('returns undefined for impossible dates (Feb 30)', () => {
    expect(nextRunAtMs('0 0 30 2 *', at(2026, 1, 1, 0, 0))).toBeUndefined()
  })

  it('returns undefined for invalid expressions', () => {
    expect(nextRunAtMs('not a cron', at(2026, 1, 1, 0, 0))).toBeUndefined()
  })
})

describe('nextRunAtMsInTimeZone', () => {
  it('uses an explicit IANA zone instead of the browser or host local clock', () => {
    const from = Date.UTC(2026, 0, 1, 0, 30, 0)
    // 09:00 Asia/Shanghai is 01:00 UTC on this date.
    expect(nextRunAtMsInTimeZone('0 9 * * *', from, 'Asia/Shanghai')).toBe(Date.UTC(2026, 0, 1, 1, 0, 0))
  })

  it('finds the next leap-day reminder in its saved zone after a restart in a non-leap year', () => {
    const now = Date.UTC(2025, 5, 1)
    expect(nextRunAtMsInTimeZone('0 0 29 2 *', now, 'Pacific/Kiritimati')).toBe(Date.UTC(2028, 1, 28, 10))
    expect(nextRunAtMsInTimeZone('0 23 29 2 *', now, 'America/Los_Angeles')).toBe(Date.UTC(2028, 2, 1, 7))
  })

  it('validates zones and rejects a malformed durable-zone rule safely', () => {
    expect(isValidTimeZone('UTC')).toBe(true)
    expect(isValidTimeZone('not/a-timezone')).toBe(false)
    expect(nextRunAtMsInTimeZone('* * * * *', at(2026, 1, 1, 0, 0), 'not/a-timezone')).toBeUndefined()
  })

  it('skips a spring-forward wall-clock gap and keeps the two fall-back minutes distinct', () => {
    // 02:30 never occurs in New York on 2026-03-08, so the next matching
    // local occurrence is 2026-03-09 02:30 EDT (06:30 UTC).
    expect(nextRunAtMsInTimeZone('30 2 * * *', Date.UTC(2026, 2, 8, 6, 50), 'America/New_York'))
      .toBe(Date.UTC(2026, 2, 9, 6, 30))

    // On the fall-back day 01:30 occurs twice. Absolute-minute scanning
    // returns the first one, then the second one after the first has passed;
    // their different epoch values yield different deterministic run keys.
    expect(nextRunAtMsInTimeZone('30 1 * * *', Date.UTC(2026, 10, 1, 4, 0), 'America/New_York'))
      .toBe(Date.UTC(2026, 10, 1, 5, 30))
    expect(nextRunAtMsInTimeZone('30 1 * * *', Date.UTC(2026, 10, 1, 5, 30), 'America/New_York'))
      .toBe(Date.UTC(2026, 10, 1, 6, 30))
  })
})
