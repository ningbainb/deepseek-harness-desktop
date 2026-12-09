import { createHash } from 'node:crypto'
import { resolve } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { createDesktopSkillDistillationSource } from '../src/skill-distillation-source.ts'
import { Session, SessionId, SessionQueryEngine, type SessionEventInput } from './session-sdk-fixture.ts'

const prompt = 'Private task prompt\nwith exact whitespace '
const start = 100
const finish = 300
const path = resolve('skill-evidence-workspace')
const identity = {
  sessionId: 'source-session', workspaceId: 'private-workspace', requestId: 'execution-id',
  promptDigest: createHash('sha256').update(prompt).digest('hex'), afterSeq: -1, startedAt: start, finishedAt: finish,
}
const workspace = { id: identity.workspaceId, path, sessionIds: [identity.sessionId] }
const day = { summary: 'Private calendar item', start: '2026-12-07', end: '2026-12-08' }
const timed = { summary: 'Private meeting', start: '2026-12-07T09:00:00+08:00' }

type FixtureEvent = { seq: number; time: number; type: string; data: Record<string, any>; surfaceOp?: string; sourceEventSeqs?: number[] }

function fixture(afterSeq = -1) {
  const header = { id: identity.sessionId, cwd: path, createdAt: start - 20, version: 4, isSeeded: false }
  const log: FixtureEvent[] = []
  let turn = afterSeq < 0 ? 1 : 7
  let step = 1
  function append(type: string, data: FixtureEvent['data'], fields: Partial<FixtureEvent> = {}) {
    const event = { seq: afterSeq + 1 + log.length, time: start + log.length, type, data, ...fields }
    log.push(event)
    return event
  }
  function user(text = prompt, source = { kind: 'user', rpcId: identity.requestId }) {
    return append('user/message', { id: 'sdk-message', role: 'user', source, content: [{ type: 'text', text }] }, { surfaceOp: 'append' })
  }
  function openTurn() {
    append('turn/start', { turn })
    append('step/start', { turn, step })
    user()
  }
  function nextStep() {
    append('step/end', { turn, step })
    append('step/start', { turn, step: ++step })
  }
  function closeTurn() {
    append('step/end', { turn, step })
    return append('turn/end', { turn: turn++, reason: { kind: 'completed' } })
  }
  function utility(operation: 'ics' | 'epub' | 'zip', args: object,
    { fail = false, name = 'utility_kit', callId = `call-${log.length}` } = {}) {
    const call = append('tool/call', { turn, step, callId, name, arguments: JSON.stringify({ operation, ...args }) })
    const filename = `private.${operation}`
    const bytes = 123
    const artifact = { name: filename, bytes, attachmentId: `sha256:${'b'.repeat(64)}` }
    const content = fail ? [{ type: 'text', text: 'Error: Private failure details' }] : [
      { type: 'text', text: JSON.stringify({ operation, entryCount: 1, paths: [filename], files: [{ name: filename, bytes }] }) },
      { type: 'file', attachment: artifact },
    ]
    const result = append('tool/result', {
      turn, step, message: { id: 'sdk-result', role: 'tool', source: { kind: 'tool', callId }, toolCallId: callId, isError: fail, content },
      ...fail ? {} : { meta: { version: 1, proof: 'c'.repeat(64), files: [artifact] } },
    }, { surfaceOp: 'append', sourceEventSeqs: [call.seq] })
    return { call, result }
  }
  const readEvent = vi.fn(async ({ seq, after = 0 }: { seq: number; after?: number }, _signal?: AbortSignal) => {
    const first = seq - (afterSeq + 1)
    const events = structuredClone(log.slice(first, first + 1 + after))
    return { session: { ...header }, inheritedEventCount: 0, startSeq: seq, endSeq: seq + events.length - 1, target: events[0], events }
  })
  const list = vi.fn(() => [workspace])
  const get = vi.fn(() => undefined)
  const source = createDesktopSkillDistillationSource({ sessionQuery: { readEvent }, workspaceRegistry: { list }, sessions: { get } } as never)
  return { append, user, openTurn, nextStep, utility, closeTurn, log, list, get, header, readEvent,
    read: (changes: Partial<typeof identity> = {}, signal?: AbortSignal) => source.read({ ...identity, afterSeq, ...changes }, signal) }
}

function calendarRun(afterSeq?: number) {
  const run = fixture(afterSeq)
  run.openTurn()
  const calls = run.utility('ics', { events: [day] })
  const end = run.closeTurn()
  return { ...run, ...calls, end }
}

class TestSessionQuery extends SessionQueryEngine {
  async searchSessions(): Promise<never> { throw new Error('Unexpected full-text search') }
  async searchEvents(): Promise<never> { throw new Error('Unexpected event search') }
}

describe('private task run evidence', () => {
  it('reads one bounded SDK window from seq 0 and returns only the witnessed operation', async () => {
    const run = calendarRun()
    const controller = new AbortController()
    await expect(run.read({}, controller.signal)).resolves.toEqual([{ kind: 'calendar-all-day', recovered: false }])
    expect(run.readEvent).toHaveBeenCalledExactlyOnceWith({ sessionId: identity.sessionId, seq: 0, after: 50 }, controller.signal)
    expect(run.list).toHaveBeenCalledTimes(2)
  })

  it('reads a nonblank execution only after its cursor and learns recovery from a later successful call', async () => {
    const run = fixture(320)
    run.openTurn()
    const contexts = [{ kind: 'runtime-context', form: 'snapshot', sections: [] },
      { kind: 'skill-catalog', form: 'catalog', entries: [] }, { kind: 'time-context', form: 'snapshot', sections: [] }]
    for (const source of contexts) {
      run.append('user/message', { id: source.kind, role: 'user', source,
        content: [{ type: 'text', text: 'Runtime metadata' }] }, { surfaceOp: 'append' })
    }
    run.utility('ics', { events: [{ ...timed, start: '2026-12-07T09:00:00' }] }, { fail: true, callId: 'same-id-per-step' })
    run.nextStep()
    run.utility('ics', { events: [day, timed] }, { callId: 'same-id-per-step' })
    run.nextStep()
    run.utility('zip', { paths: ['private/input.txt'] })
    run.utility('zip', { paths: ['private/other.txt'] })
    run.closeTurn()
    await expect(run.read()).resolves.toEqual([
      { kind: 'calendar-mixed', recovered: true }, { kind: 'zip', recovered: false }, { kind: 'zip', recovered: false },
    ])
    expect(run.readEvent).toHaveBeenCalledExactlyOnceWith({ sessionId: identity.sessionId, seq: 321, after: 50 }, undefined)
  })

  it('recognizes timed calendar and EPUB without retaining contents or filenames', async () => {
    const run = fixture()
    run.openTurn()
    run.utility('epub', { book: { title: 'Private book', chapters: [{ title: 'Chapter', body: 'Private text' }] } })
    run.utility('ics', { events: [timed] })
    run.closeTurn()
    await expect(run.read()).resolves.toEqual([{ kind: 'epub', recovered: false }, { kind: 'calendar-timed', recovered: false }])
  })

  it('preserves repeated operations and SDK call order when results settle out of order', async () => {
    const run = fixture()
    run.openTurn()
    const first = run.utility('ics', { events: [day] })
    const second = run.utility('zip', { paths: ['input.txt'] })
    const third = run.utility('ics', { events: [day] })
    run.closeTurn()
    const toolEvents = [first.call, second.call, second.result, first.result, third.call, third.result]
    const offset = first.call.seq
    run.log.splice(offset, toolEvents.length, ...toolEvents)
    for (const [index, event] of toolEvents.entries()) {
      event.seq = offset + index
      event.time = start + event.seq
    }
    for (const tool of [first, second, third]) tool.result.sourceEventSeqs = [tool.call.seq]
    await expect(run.read()).resolves.toEqual([
      { kind: 'calendar-all-day', recovered: false }, { kind: 'zip', recovered: false }, { kind: 'calendar-all-day', recovered: false },
    ])
  })

  it('uses the public SDK reader and matching live header for an actual session', async () => {
    const run = calendarRun()
    const id = SessionId(identity.sessionId)
    const ctx = new Context()
    const session = Session.create(id, undefined, { ...Session.create(id).header, cwd: path, createdAt: start - 20 })
    const clock = vi.spyOn(Date, 'now')
    try {
      for (const event of run.log) {
        clock.mockReturnValue(event.time)
        const surface = event.surfaceOp ? [{ surfaceOp: event.surfaceOp, sourceEventSeqs: event.sourceEventSeqs }] : []
        session.append(...[event.type, event.data, ...surface] as SessionEventInput)
      }
    } finally {
      clock.mockRestore()
    }
    const sessions = { get: () => session }
    ctx.provide('sessions', sessions as never)
    const sessionQuery = new TestSessionQuery(ctx)
    try {
      const source = createDesktopSkillDistillationSource({ sessionQuery, sessions, workspaceRegistry: { list: run.list } } as never)
      await expect(source.read(identity)).resolves.toEqual([{ kind: 'calendar-all-day', recovered: false }])
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it.each([
    ['unknown request', { requestId: 'other-execution' }],
    ['different prompt', { promptDigest: 'a'.repeat(64) }],
    ['turn ending after settlement', { finishedAt: start + 3 }],
    ['cursor inside turn', { afterSeq: 0 }],
  ] as const)('rejects %s', async (_case, changes) => {
    await expect(calendarRun().read(changes)).resolves.toBeUndefined()
  })

  it.each([
    ['another user input', (run: ReturnType<typeof calendarRun>) => { run.user('other prompt') }],
    ['another turn', (run: ReturnType<typeof calendarRun>) => { run.openTurn() }],
    ['foreign retry', (run: ReturnType<typeof calendarRun>) => {
      run.log.find(event => event.type === 'user/message')!.data.source = { kind: 'retry', rpcId: identity.requestId }
    }],
    ['navigator principal', (run: ReturnType<typeof calendarRun>) => {
      run.log.find(event => event.type === 'user/message')!.data.source.principal = { kind: 'peer' }
    }],
    ['unknown prompt source fields', (run: ReturnType<typeof calendarRun>) => {
      run.log.find(event => event.type === 'user/message')!.data.source.remotePrincipal = 'other-owner'
    }],
    ['multipart prompt', (run: ReturnType<typeof calendarRun>) => {
      run.log.find(event => event.type === 'user/message')!.data.content.push({ type: 'text', text: '' })
    }],
    ['other tool', (run: ReturnType<typeof calendarRun>) => { run.call.data.name = 'unknown_unapproved_tool' }],
    ['unapproved operation', (run: ReturnType<typeof calendarRun>) => { run.call.data.arguments = '{"operation":"unzip"}' }],
    ['destination selector', (run: ReturnType<typeof calendarRun>) => {
      run.call.data.arguments = JSON.stringify({ operation: 'ics', events: [day], destination: 'private-output' })
    }],
    ['malformed arguments', (run: ReturnType<typeof calendarRun>) => { run.call.data.arguments = '{' }],
    ['oversized arguments', (run: ReturnType<typeof calendarRun>) => { run.call.data.arguments += ' '.repeat(800_000) }],
    ['malformed event type', (run: ReturnType<typeof calendarRun>) => { run.append(null as never, {}) }],
    ['incorrect result step', (run: ReturnType<typeof calendarRun>) => { run.result.data.step = 2 }],
    ['incorrect result id', (run: ReturnType<typeof calendarRun>) => { run.result.data.message.toolCallId = 'other-call' }],
    ['missing SDK result link', (run: ReturnType<typeof calendarRun>) => { delete run.result.sourceEventSeqs }],
    ['unwitnessed artifact', (run: ReturnType<typeof calendarRun>) => { run.result.data.message.content.pop() }],
    ['unrelated result operation', (run: ReturnType<typeof calendarRun>) => {
      run.result.data.message.content[0].text = run.result.data.message.content[0].text.replace('"ics"', '"zip"')
    }],
    ['different artifact receipt', (run: ReturnType<typeof calendarRun>) => { run.result.data.meta.files = [] }],
    ['incomplete turn', (run: ReturnType<typeof calendarRun>) => { run.log.pop() }],
    ['out-of-window turn end', (run: ReturnType<typeof calendarRun>) => { run.end.time = start - 1 }],
    ['interrupted turn', (run: ReturnType<typeof calendarRun>) => { run.end.data.reason = { kind: 'interrupted' } }],
    ['forked session', (run: ReturnType<typeof calendarRun>) => { run.header.isSeeded = true }],
  ] as const)('rejects %s', async (_case, mutate) => {
    const run = calendarRun()
    mutate(run)
    await expect(run.read()).resolves.toBeUndefined()
  })

  it('allows subsequent history beyond the execution, even if it contains another user input', async () => {
    const run = calendarRun()
    run.user('Later prompt').time = finish + 1
    await expect(run.read()).resolves.toEqual([{ kind: 'calendar-all-day', recovered: false }])
  })

  it('accepts a witnessed local-only artifact without the optional download grant', async () => {
    const run = calendarRun()
    run.result.data.meta = null
    await expect(run.read()).resolves.toEqual([{ kind: 'calendar-all-day', recovered: false }])
  })

  it('counts repeated operations toward the four-step limit', async () => {
    const run = fixture()
    run.openTurn()
    run.utility('ics', { events: [day] })
    for (let index = 0; index < 4; index++) run.utility('ics', { events: [day] })
    run.closeTurn()
    await expect(run.read()).resolves.toBeUndefined()
  })

  it('rejects a failure with no later verified success for that operation', async () => {
    const run = fixture()
    run.openTurn()
    run.utility('ics', { events: [day] }, { fail: true })
    run.nextStep()
    run.utility('zip', { paths: ['private/input.txt'] })
    run.closeTurn()
    await expect(run.read()).resolves.toBeUndefined()
  })

  it('fails closed if the range ends before covering the execution', async () => {
    const run = calendarRun()
    for (let index = 0; index < 60; index++) run.append('session/title', { title: 'Private title' })
    await expect(run.read()).resolves.toBeUndefined()
    expect(run.readEvent).toHaveBeenCalledTimes(1)
  })

  it('rejects misplaced, ambiguous or changed workspace membership', async () => {
    const run = calendarRun()
    run.list.mockReturnValueOnce([workspace, { ...workspace, id: 'second-workspace' }])
    await expect(run.read()).resolves.toBeUndefined()
    expect(run.readEvent).not.toHaveBeenCalled()
    run.list.mockReturnValueOnce([workspace]).mockReturnValueOnce([])
    await expect(run.read()).resolves.toBeUndefined()
    run.header.cwd = resolve('different-workspace')
    await expect(run.read()).resolves.toBeUndefined()
  })

  it('passes cancellation to the SDK and discards results when the request is cancelled', async () => {
    const run = calendarRun()
    const controller = new AbortController()
    const readEvent = run.readEvent.getMockImplementation()!
    run.readEvent.mockImplementationOnce(async (...args) => {
      controller.abort()
      return readEvent(...args)
    })
    await expect(run.read({}, controller.signal)).resolves.toBeUndefined()
    expect(run.readEvent).toHaveBeenCalledExactlyOnceWith({ sessionId: identity.sessionId, seq: 0, after: 50 }, controller.signal)
  })
})
