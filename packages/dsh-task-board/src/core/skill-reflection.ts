import { parseCalendarEvaluationEvents, type CalendarEvent } from './skill-calendar-evaluation.ts'
import {
  evaluationCallCount, evaluationTrial, isEvaluationDigest, isEvaluationKey, isEvaluationVersion,
  SKILL_EVALUATION_MAX_CASES, SKILL_EVALUATION_MAX_REPETITIONS, type SkillEvaluationReport,
  type SkillReflectionKind, type SkillReflectionSuggestion,
} from './skill-evaluation.ts'

export type { SkillReflectionKind, SkillReflectionSuggestion } from './skill-evaluation.ts'

const MINUTE_MS = 60_000
const DAY_MS = 24 * 60 * MINUTE_MS
const MAX_SKILL_BODY_LENGTH = 24 * 1024

const guidance: Record<SkillReflectionKind, Record<'zh' | 'en', string>> = {
  'calendar-utc-offset': {
    en: 'For timed calendar events, resolve the requested time zone before export. Convert each endpoint to UTC using the offset in effect at that time. Verify that the exported `DTSTART` and any `DTEND` represent those instants.',
    zh: '导出定时日历事件前，按用户指定的时区和每个端点适用的 UTC 偏移换算。核对导出文件中的 `DTSTART` 及已提供的 `DTEND` 是否对应换算后的 UTC 时刻。',
  },
  'calendar-exclusive-end': {
    en: 'For an all-day event with an inclusive date range, use the day after the last included date as the exclusive end date. Verify that `DTEND;VALUE=DATE` has that date.',
    zh: '全天事件使用含首尾日期的区间时，将最后一个包含日期的次日作为排他的结束日。核对导出文件中的 `DTEND;VALUE=DATE` 是否为该日期。',
  },
  'missing-verification': {
    en: 'Before finishing, run a targeted local verification step (re-read modified files, validate generated outputs, or run focused tests) and report the exact verified evidence.',
    zh: '在结束任务前，务必执行定向本地核验（复读修改片段、校验产物或运行定向测试），并在结论中列出可核对的验证结果。',
  },
  'tool-error-recovery': {
    en: 'When a tool call fails, inspect the exact error message and re-read affected paths or arguments before retrying; never repeat an identical failing call without changing inputs.',
    zh: '当工具调用报错时，先根据错误信息复核路径或参数再重试，避免使用相同参数重复触发同一种失败。',
  },
  'format-mismatch': {
    en: 'Explicitly check the requested output schema, units, headers, and field names against the user prompt before finalizing the result.',
    zh: '在输出最终结果前，逐项对照用户要求核对输出格式、字段名、表头与单位，确保结构完全一致。',
  },
}

function eventsByMetadata(events: readonly CalendarEvent[]): Map<string, CalendarEvent[]> {
  const groups = new Map<string, CalendarEvent[]>()
  for (const event of events) {
    const key = JSON.stringify([event.summary, event.description, event.location])
    const group = groups.get(key)
    if (group) group.push(event)
    else groups.set(key, [event])
  }
  return groups
}

function eventDates(events: readonly CalendarEvent[]): string {
  return events.map(({ start, end }) => `${start}/${end ?? ''}`).sort().join(',')
}

function timeFailure(actual: CalendarEvent, expected: CalendarEvent): { kind: SkillReflectionKind; shift: number } | undefined {
  if (actual.end === undefined || expected.end === undefined || actual.start.length !== expected.start.length) return undefined
  const endShift = Date.parse(actual.end) - Date.parse(expected.end)
  if (expected.start.length === 10 && actual.start === expected.start && endShift === -DAY_MS) {
    return { kind: 'calendar-exclusive-end', shift: endShift }
  }
  const startShift = Date.parse(actual.start) - Date.parse(expected.start)
  if (expected.start.length === 20 && startShift === endShift && startShift !== 0
    && Math.abs(startShift) < DAY_MS && startShift % MINUTE_MS === 0) {
    return { kind: 'calendar-utc-offset', shift: startShift }
  }
  return undefined
}

/** Compare only the normalized event projection and emit a fixed failure category. */
export function calendarReflectionFailure(actual: string, expected: string): SkillReflectionKind | undefined {
  if (actual === expected) return undefined
  const actualEvents = parseCalendarEvaluationEvents(`{"events":${actual}}`)
  const expectedEvents = parseCalendarEvaluationEvents(`{"events":${expected}}`)
  if (!actualEvents || !expectedEvents || actualEvents.length !== expectedEvents.length) return undefined

  const actualGroups = eventsByMetadata(actualEvents)
  let failure: ReturnType<typeof timeFailure>
  for (const [key, expectedGroup] of eventsByMetadata(expectedEvents)) {
    const actualGroup = actualGroups.get(key)
    if (!actualGroup || actualGroup.length !== expectedGroup.length) return undefined
    if (eventDates(actualGroup) === eventDates(expectedGroup)) continue
    // A shift can change sort order. Identical metadata alone cannot pair duplicate events.
    if (expectedGroup.length !== 1) return undefined
    const next = timeFailure(actualGroup[0]!, expectedGroup[0]!)
    if (!next || (failure && (failure.kind !== next.kind || failure.shift !== next.shift))) return undefined
    failure = next
  }
  return failure?.kind
}

/** Draw a suggestion only from repeated, disjoint calendar training evidence. */
export function identifySkillReflection(
  report: SkillEvaluationReport, excludedInputs: ReadonlySet<string>,
): SkillReflectionSuggestion | undefined {
  const { id, plan, observations, status } = report
  const { caseDigests, repetitions } = plan
  const controls = observations[0]?.controlsDigest
  if (status !== 'completed' || !isEvaluationKey(id) || plan.grader !== 'calendar-ics' || plan.holdout !== undefined
    || plan.automaticTrial !== undefined || !isEvaluationDigest(controls) || !isEvaluationVersion(repetitions)
    || repetitions > SKILL_EVALUATION_MAX_REPETITIONS || caseDigests.length < 2 || caseDigests.length > SKILL_EVALUATION_MAX_CASES
    || observations.length !== evaluationCallCount(caseDigests.length, repetitions)) return undefined

  const normalizedInputs = new Map<string, string>()
  const evidence = new Map<string, { expected: string; failure?: SkillReflectionKind }>()
  let kind: SkillReflectionKind | undefined
  let supportingCases = 0
  for (const [ordinal, sample] of observations.entries()) {
    const { caseIndex, repetition, variant } = evaluationTrial(plan, ordinal)
    const fixture = caseDigests[caseIndex]
    if (!fixture || fixture.grader !== 'calendar-ics' || !isEvaluationDigest(fixture.input) || !isEvaluationDigest(fixture.expected)
      || excludedInputs.has(fixture.input) || !sample || sample.caseIndex !== caseIndex || sample.repetition !== repetition
      || sample.variant !== variant || sample.controlsDigest !== controls || (sample.outcome !== 'stop' && sample.outcome !== 'truncated')
      || sample.matched !== (sample.outputDigest === fixture.expected)) return undefined

    const hasOutput = sample.outputDigest !== undefined || sample.artifactDigest !== undefined
    const hasCalendar = sample.outcome === 'stop' && isEvaluationDigest(sample.outputDigest) && isEvaluationDigest(sample.artifactDigest)
    if (hasOutput && !hasCalendar) return undefined
    if (variant === 'baseline') {
      if (sample.reflection !== undefined) return undefined
      continue
    }

    const { inputDigest, failure } = sample.reflection ?? {}
    if (!hasCalendar || !isEvaluationDigest(inputDigest) || excludedInputs.has(inputDigest)
      || (sample.matched ? failure !== undefined : failure !== 'calendar-utc-offset' && failure !== 'calendar-exclusive-end')) return undefined

    const previousInput = normalizedInputs.get(fixture.input)
    if (previousInput !== undefined && previousInput !== inputDigest) return undefined
    normalizedInputs.set(fixture.input, inputDigest)

    const previous = evidence.get(inputDigest)
    if (previous) {
      if (previous.expected !== fixture.expected || previous.failure !== failure) return undefined
      continue
    }
    evidence.set(inputDigest, { expected: fixture.expected, failure })
    if (failure === undefined) continue
    if (kind !== undefined && kind !== failure) return undefined
    kind = failure
    supportingCases += 1
  }
  return kind && supportingCases >= 2 ? { evaluationId: id, kind, supportingCases } : undefined
}

export function applySkillReflection(body: string, kind: SkillReflectionKind, locale: 'zh' | 'en'): string | undefined {
  const rule = guidance[kind]
  if (!rule || !body.trim() || body.includes(rule.zh) || body.includes(rule.en)) return undefined
  const separator = body.endsWith('\n\n') ? '' : body.endsWith('\n') ? '\n' : '\n\n'
  const revised = body + separator + rule[locale]
  return revised.length <= MAX_SKILL_BODY_LENGTH ? revised : undefined
}

export type GeneralSkillReflectionKind = 'missing-verification' | 'tool-error-recovery' | 'format-mismatch'

/** Summarize repeated non-calendar tool task failures into one concrete revision suggestion. */
export function suggestGeneralSkillReflection(
  evaluationId: string,
  failures: readonly { inputDigest: string; kind: GeneralSkillReflectionKind }[],
): SkillReflectionSuggestion | undefined {
  if (!isEvaluationKey(evaluationId) || failures.length < 2) return undefined
  const counts = new Map<GeneralSkillReflectionKind, Set<string>>()
  for (const item of failures) {
    if (!isEvaluationDigest(item.inputDigest)) continue
    let seen = counts.get(item.kind)
    if (!seen) {
      seen = new Set<string>()
      counts.set(item.kind, seen)
    }
    seen.add(item.inputDigest)
  }
  let best: { kind: GeneralSkillReflectionKind; count: number } | undefined
  for (const [kind, inputs] of counts) {
    if (inputs.size >= 2 && (!best || inputs.size > best.count)) best = { kind, count: inputs.size }
  }
  return best ? { evaluationId, kind: best.kind, supportingCases: best.count } : undefined
}
