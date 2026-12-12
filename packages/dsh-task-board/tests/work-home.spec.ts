import { expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { discoverWorkRhythms } from '../src/host/task-review-stats-sqlite.ts'
import { promptDay, renderRunDate } from '../src/core/work-rhythm.ts'
import { inferRhythm, parseRhythm, rhythmCron } from '../src/core/work-rhythm.ts'
import { portableDraft, readPortableDraft, searchJournal, searchJournalPage, selectContext } from '../src/core/work-context.ts'
import { InMemoryTaskStore, normalizeTaskRecord } from '../src/core/store.ts'
import { createTask, type TaskRecord } from '../src/core/tasks.ts'
import { BoardController } from '../src/core/controller.ts'
import type { ExecutionService } from '../src/core/execution.ts'

const when = (day: number, hour = 9, minute = 0) => new Date(2026, 10, day, hour, minute).getTime()

it('finds original handoff notes by title and text without bringing back a previous workspace', () => {
  const task: TaskRecord = { ...createTask({ title: 'Invoice', prompt: '', description: '', pinnedWorkspace: 'finance' }, 1, 'one'),
    journal: [
      { kind: 'next', text: 'Check Q2', workspaceId: 'other', at: 3 },
      { kind: 'decision', text: '保留 Ｑ２', workspaceId: 'finance', at: 2 },
      { kind: 'reference', text: 'Q2 workbook', workspaceId: 'finance', at: 1 },
    ] }
  expect(searchJournal([task], 'invoice q2').map(item => item.note.text)).toEqual(['保留 Ｑ２', 'Q2 workbook'])
  expect(searchJournal([task], 'invoice')).toEqual([])
  expect(searchJournal([task], '  ')).toEqual([])
  expect(searchJournal([{ ...task, journal: [] }], 'Q2')).toEqual([])
})

it('counts all journal hits but keeps a stable newest-first preview until expanded', () => {
  const task: TaskRecord = { ...createTask({ title: 'Invoice Q2', prompt: '', description: '' }, 1, 'one'),
    journal: [1, 3, 5, 5, 5, 5, 7].map((at, index) => ({ kind: 'next', text: 'Q2 ' + index, at })) }
  const tasks = [task, { ...task, id: 'other', personalRoutineOwner: 'other' }]
  const preview = searchJournalPage(tasks, 'invoice q2', true)
  expect(preview.total).toBe(7)
  expect(preview.matches.map(row => row.note.text)).toEqual(['Q2 6', 'Q2 2', 'Q2 3', 'Q2 4'])
  expect(searchJournal(tasks, 'invoice q2').slice(0, 4)).toEqual(preview.matches)
  expect(searchJournalPage(tasks, 'invoice pending', true).total).toBe(0)
})

it('rejects sparse dates, same-day bursts, unstable or stale patterns and accepts weekly recurrence', () => {
  const now = when(16, 12)
  expect(inferRhythm('a', [when(14), when(15), when(16)], NaN)).toBeUndefined()
  expect(inferRhythm('a', [when(14), when(15, 12), when(16)], now)).toBeUndefined()
  expect(inferRhythm('a', [when(16, 8), when(16), when(16, 10)], now)).toBeUndefined()
  expect(inferRhythm('a', [when(2), when(8), when(16)], now)).toBeUndefined()
  expect(inferRhythm('a', [when(2), when(3), when(4)], now)).toBeUndefined()
  const weekly = inferRhythm('a', [when(2, 8, 57), when(9), when(16, 9, 5)], now)!
  expect(rhythmCron(weekly)).toBe('0 9 * * 1')
  expect(parseRhythm(weekly)).toEqual(weekly)
  expect(parseRhythm({ ...weekly, minute: 61 })).toBeUndefined()
  expect(inferRhythm('a', [when(13,23,58), when(14,0,1), when(15,0,3)], now)?.cadence).toBe('daily')
})

function task(id: string, workspace: string, text: string): TaskRecord {
  return {
    ...createTask({ title: '预算审核', description: '预算', prompt: 'check invoices', pinnedWorkspace: workspace }, when(2), id),
    status: 'done',
    executions: [{ id: 'e-' + id, workspaceId: workspace, sessionId: 'session', startedAt: when(2), endedAt: when(2, 10),
      result: 'succeeded', error: undefined }],
    journal: [{ at: when(3), kind: 'decision', text, workspaceId: workspace }],
  }
}

it('keeps the current project, deduplicates context and drops notes bound to a previous workspace', () => {
  const own = task('a', 'one', '预算已定')
  const other = task('b', 'one', '待复核预算')
  const previous = task('c', 'two', 'other project')
  const tasks = [own, other, previous, task('d','one','预算已定'), { ...previous, pinnedWorkspace: 'one' }]
  expect(selectContext(own, tasks).map(entry => entry.note.text)).toEqual(['预算已定', '待复核预算'])
  expect(selectContext(own, tasks, 5)).toHaveLength(0)
  const mixed = { ...own, title: 'Ｑ４预算审核', description: '', prompt: '', journal: [] }
  const related = { ...other, title: '报表' }
  expect(selectContext(mixed, [mixed, related]).map(item => item.note.text)).toEqual(['待复核预算'])
  expect(selectContext({ ...mixed, title: '𠀀' }, [{ ...related, title: '𠀀' }])).toHaveLength(0)
  const busy = Array.from({ length: 5 }, (_, index) => {
    const row = task(String(index), 'one', '预算' + index)
    row.journal = Array.from({ length: 32 }, () => ({ ...row.journal![0]!, at: when(10) }))
    return row
  })
  expect(selectContext(own, [...busy, own])[0]?.note.text).toBe('预算已定')
  expect(selectContext(own, [{ ...other, personalRoutineOwner: 'private' }, own])).toHaveLength(1)
  expect(normalizeTaskRecord(own)).toEqual(own)
  expect(normalizeTaskRecord({ ...own, pinnedWorkspace: '' })).toBeUndefined()
  expect(normalizeTaskRecord({ ...own, journal: Array(33).fill(own.journal![0]) })).toBeUndefined()
})

it('portable workflows exclude workspace, notes, history and grants and reject malformed triggers', () => {
  const own = task('a','private','decision')
  const source = portableDraft({ ...own, schedule: { enabled: true, cron: '15 9 * * 2', nextRunAt: undefined, lastTriggeredAt: undefined } })
  expect(readPortableDraft(source)).toEqual({ title: own.title, prompt: own.prompt, cron: '15 9 * * 2' })
  expect(source).not.toMatch(/private|decision|session|enabled/u)
  for (const patch of [{ enabled: true }, { cron: 'abc' }, { prompt: 'x'.repeat(16384) }, { title: '' }, { workspaceId: 'other' }]) {
    expect(readPortableDraft(JSON.stringify({ ...JSON.parse(source), ...patch }))).toBeUndefined()
  }
})

it('recognizes dated daily work across tasks, then changes only scheduled input, never manual input or shared text', async () => {
  const entries = [2, 3, 4].map(day => {
    const row = task('day' + day, 'finance', '')
    const prompt = '汇总 2026-11-0' + day + ' 的销售额'
    const promptDigest = createHash('sha256').update(prompt).digest('hex')
    const startedAt = when(day)
    const execution = { ...row.executions[0]!, promptDigest, startedAt, endedAt: startedAt + 1 }
    const source = { taskId: row.id, executionId: execution.id, sessionId: 'session', workspaceId: 'finance',
      sourceVersion: 'version', promptDigest, startedAt, finishedAt: startedAt + 1 }
    return { tasks: [{ ...row, journal: [], prompt, executions: [execution] }],
      reviews: [{ source, sequence: day, decision: 'accepted' as const }] }
  })
  const rhythms = discoverWorkRhythms(entries, when(5))
  expect(rhythms).toMatchObject([{ taskId: 'day4', useRunDate: true, days: 3 }])
  expect(discoverWorkRhythms(entries.slice(1), when(5))).toEqual([])
  const store = new InMemoryTaskStore()
  store.save(entries[2]!.tasks)
  const sent: string[] = []
  const controller = new BoardController({
    store, now: () => when(5), uuid: () => 'attempt' + sent.length,
    exec: { run: async (row, execution, observe) => {
      sent.push(row.prompt)
      await observe({ kind: 'settled', taskId: row.id, executionId: execution.id, outcome: 'succeeded' })
    } } as ExecutionService,
    sessions: { list: { getSnapshot: () => ({ current: undefined }), subscribe: () => () => {} }, open() {} },
  })
  await controller.start()
  try {
    const current = controller.getSnapshot().tasks[0]!
    expect(controller.armRhythm(current, rhythmCron(rhythms[0]!), true)).toBe(true)
    await controller.waitForPersistence()
    expect(normalizeTaskRecord(store.load()[0])?.scheduleUsesRunDate).toBe(true)
    expect(await controller.runTask(current.id, () => true)).toBe(true)
    expect(await controller.runTask(current.id)).toBe(true)
    expect(sent).toEqual(['汇总 2026-11-05 的销售额', '汇总 2026-11-04 的销售额'])
    const exported = portableDraft(controller.getSnapshot().tasks[0]!)
    expect(readPortableDraft(exported)?.prompt).toBe(current.prompt)
    expect(exported).not.toContain('scheduleUsesRunDate')
    controller.updateTask(current.id, { prompt: 'changed' })
    expect(controller.getSnapshot().tasks[0]?.scheduleUsesRunDate).toBeUndefined()
  } finally { controller.dispose() }
  expect(renderRunDate(promptDay('整理2026年11月4日报表')!, when(5))).toBe('整理2026年11月5日报表')
  for (const value of ['汇总 2026-02-29', '汇总 2026-11-02 至 2026-11-04', 'read /foo/2026-11-04.txt']) {
    expect(promptDay(value)).toBeUndefined()
  }
})

it('claims a due slot in the original save and pauses an interrupted start after reopening', async () => {
  const store = new InMemoryTaskStore()
  const due = when(5)
  const row = task('a', 'one', 'confirm totals')
  store.save([{ ...row, schedule: { enabled: true, cron: '0 9 * * *', nextRunAt: due, lastTriggeredAt: undefined } }])
  const deps = { store, now: () => due + 300, uuid: () => 'interrupted',
    exec: { run: async () => {} } as unknown as ExecutionService,
    sessions: { list: { getSnapshot: () => ({ current: undefined }), subscribe: () => () => {} }, open() {} } }
  const controller = new BoardController(deps)
  await controller.start()
  try {
    expect(await controller.runTask('a', () => true)).toBe(true)
    const saved = normalizeTaskRecord(store.load()[0])!
    expect(saved.executions.at(-1)).toMatchObject({ browserScheduledAt: due, id: 'interrupted' })
    store.save([saved])
  } finally { controller.dispose() }
  const reopened = new BoardController({ ...deps, now: () => when(5, 9, 4) })
  await reopened.start()
  try {
    await reopened.waitForPersistence()
    expect(store.load()[0]).toMatchObject({ status: 'failed', schedule: { enabled: false } })
    expect(store.load()[0]!.executions.at(-1)?.error).toMatch(/interrupted/)
  } finally { reopened.dispose() }
})

it('binds schedules in one saved revision and pauses on failure or prompt changes', async () => {
  const store = new InMemoryTaskStore()
  store.save([task('a', 'one', 'confirm totals')])
  const controller = new BoardController({
    store, now: () => when(5), uuid: () => 'attempt',
    exec: { run: async (row, execution, observe) => {
      await observe({ kind: 'settled', taskId: row.id, executionId: execution.id, outcome: 'failed' })
    } } as ExecutionService,
    sessions: { list: { getSnapshot: () => ({ current: undefined }), subscribe: () => () => {} }, open() {} },
  })
  await controller.start()
  try {
    const row = controller.getSnapshot().tasks[0]!
    expect(controller.armRhythm({ ...row }, '0 9 * * 1')).toBe(false)
    expect(controller.armRhythm(row, '0 9 * * 1')).toBe(true)
    await controller.waitForPersistence()
    expect(store.load()[0]).toMatchObject({ pinnedWorkspace: 'one', schedule: { enabled: true, misfirePolicy: 'skip' } })
    controller.updateTask('a', { prompt: 'updated' })
    await controller.waitForPersistence()
    expect(store.load()[0]!.schedule?.enabled).toBe(false)
    controller.setSchedule('a', { enabled: true })
    await controller.waitForPersistence()
    expect(await controller.runTask('a')).toBe(true)
    await controller.waitForPersistence()
    expect(store.load()[0]).toMatchObject({ status: 'failed', schedule: { enabled: false } })
  } finally { controller.dispose() }
})
