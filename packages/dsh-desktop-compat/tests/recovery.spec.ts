import { describe, expect, it, vi } from 'vitest'
import {
  FRIENDLY_CANCELLED_MESSAGE,
  createQueueRecoveryScheduler,
  manageQueuedTurnsExplicitly,
  normalizeCancellationDecision,
  recoverQueuedTurns,
} from '../src/recovery.ts'

interface Message {
  id: string
  content: string
}

function fakeAgent(messages: Message[], status: 'idle' | 'running' = 'idle') {
  const nextTurn = [...messages]
  const followup = vi.fn((message: Message) => nextTurn.push(message))
  return {
    agent: {
      status,
      inbox: {
        get nextTurn() { return nextTurn },
        remove(id: string) {
          const index = nextTurn.findIndex((message) => message.id === id)
          if (index === -1) return false
          nextTurn.splice(index, 1)
          return true
        },
        append(_target: 'next-turn', message: Message) { nextTurn.push(message) },
      },
      followup,
    },
    followup,
    nextTurn,
  }
}

function queuedDriver(messages: Message[]) {
  const { agent, nextTurn, followup } = fakeAgent(messages)
  const events: { type: string; data?: unknown }[] = []
  const readEvents = vi.fn(async (start = 0, end = events.length) => events.slice(start, end))
  const session = { get seq() { return events.length }, readEvents }
  const wake = vi.fn()
  const driver = { ...agent, session, wake, inbox: { ...agent.inbox, nextStep: [] as Message[] } }
  const errors = vi.fn()
  const tasks: (() => void)[] = []
  const notify = createQueueRecoveryScheduler(task => tasks.push(task), errors)
  const idle = () => notify(driver as never, 'idle')
  const running = () => notify(driver as never, 'running')
  async function flush() {
    for (let i = 0; i < 10 && tasks.length; i++) await tasks.shift()!()
  }
  return { driver, nextTurn, followup, events, readEvents, wake, errors, idle, running, flush, tasks }
}

describe('queued turn recovery', () => {
  it('holds only the restored claim after a failed model-switch summary until an explicit wake', async () => {
    const first = { id: 'restored', content: 'same text' }
    const second = { id: 'new', content: first.content }
    const { idle, events, nextTurn, flush, wake, driver, readEvents } = queuedDriver([first, second])
    const failed = { type: 'turn/end', data: { reason: { kind: 'error', error: { code: 'MODEL_SWITCH_COMPACTION_FAILED' } } } }
    events.push({ type: 'turn/start' },
      { type: 'agent/inbox/spliced', data: { target: 'next-turn', start: 0, removedCount: 1, inserted: [] } },
      { type: 'agent/inbox/spliced', data: { target: 'next-turn', start: 0, inserted: [first] } })
    readEvents.mockImplementationOnce(async () => {
      const snapshot = events.slice()
      events.push(failed)
      return snapshot
    })
    idle()
    await flush()
    idle()
    await flush()
    expect(readEvents).toHaveBeenCalledTimes(2)
    expect(wake).not.toHaveBeenCalled()
    expect(nextTurn).toEqual([first, second])
    expect(recoverQueuedTurns(driver as never)).toBe(true)
    expect(wake).toHaveBeenCalledOnce()
    nextTurn.shift()
    idle()
    await flush()
    expect(wake).toHaveBeenCalledTimes(2)
  })

  it('does not spin up another turn when pre-step returns the same claim on every idle transition', async () => {
    const message = { id: 'retained', content: 'same prompt' }
    const { driver, nextTurn, followup, events, readEvents, wake, idle, flush, tasks } = queuedDriver([message])
    function failBeforeStep() {
      const claimed = nextTurn.shift()!
      events.push({ type: 'turn/start' }, { type: 'agent/inbox/spliced', data: { removedCount: 1 } })
      nextTurn.unshift({ ...claimed })
      events.push({ type: 'agent/inbox/spliced', data: { inserted: nextTurn.slice() } },
        { type: 'turn/end', data: { reason: { kind: 'error' } } })
      idle()
    }
    wake.mockImplementation(failBeforeStep)
    followup.mockImplementation(message => { nextTurn.push(message); failBeforeStep(); return nextTurn.length })
    idle()
    await flush()
    expect(events.filter(event => event.type === 'turn/start')).toHaveLength(1)
    expect(tasks).toHaveLength(0)
    expect(readEvents).toHaveBeenCalledOnce()
    expect(nextTurn).toEqual([message])
    expect(followup).not.toHaveBeenCalled()
    expect(recoverQueuedTurns(driver as never)).toBe(true)
    await flush()
    expect(wake).toHaveBeenCalledTimes(2)
    expect(nextTurn).toEqual([message])
  })

  it('wakes different IDs with identical text independently and only rechecks new history for the remaining queue', async () => {
    const first = { id: 'first', content: 'same' }
    const second = { id: 'second', content: 'same' }
    const { idle, flush, events, readEvents, wake, nextTurn, followup } = queuedDriver([first, second])
    events.push({ type: 'user/message', data: { ...first, id: 'other' } })
    idle()
    await flush()
    expect(nextTurn).toEqual([first, second])
    expect(wake).toHaveBeenCalledOnce()
    expect(followup).not.toHaveBeenCalled()
    nextTurn.shift()
    events.push({ type: 'user/message', data: first })
    idle()
    await flush()
    expect(wake).toHaveBeenCalledTimes(2)
    expect(readEvents.mock.calls[1]?.[0]).toBe(1)
    expect(nextTurn).toEqual([second])
  })

  it.each(['head', 'tail', 'steering'])('never automatically replays a previously admitted %s after a very long session', async position => {
    const stale = { id: 'already-admitted', content: 'same' }
    const fresh = { ...stale, id: 'not-sent' }
    const { driver, nextTurn, events, idle, flush, readEvents, wake, followup } = queuedDriver([])
    events.push({ type: 'user/message', data: stale }, ...Array.from({ length: 15_000 }, () => ({ type: 'step/end' })))
    idle()
    await flush()
    expect(readEvents).not.toHaveBeenCalled()
    if (position === 'steering') driver.inbox.nextStep.push(stale)
    else nextTurn.push(stale)
    if (position === 'tail') nextTurn.unshift(fresh)
    else nextTurn.push(fresh)
    const original = [...nextTurn]
    idle()
    await flush()
    idle()
    await flush()
    expect(wake).not.toHaveBeenCalled()
    expect(followup).not.toHaveBeenCalled()
    expect(nextTurn).toEqual(original)
    expect(readEvents).toHaveBeenCalledOnce()
    driver.inbox.nextStep.length = 0
    nextTurn.splice(0, nextTurn.length, fresh)
    idle()
    await flush()
    expect(wake).toHaveBeenCalledOnce()
    expect(nextTurn).toEqual([fresh])
  })

  it.each(['user/message', 'title/set'])('checks only the new tail when %s arrives during validation', async type => {
    const head = { id: 'head', content: 'pending' }
    const { idle, flush, events, readEvents, wake, nextTurn } = queuedDriver([head])
    events.push({ type: 'step/end' })
    readEvents.mockImplementationOnce(async (start, end) => {
      const snapshot = events.slice(start, end)
      events.push({ type, data: head })
      return snapshot
    })
    idle()
    await flush()
    expect(readEvents).toHaveBeenCalledTimes(2)
    expect(readEvents.mock.calls[1]).toEqual([1, 2])
    expect(wake).toHaveBeenCalledTimes(type === 'user/message' ? 0 : 1)
    expect(nextTurn).toEqual([head])
  })

  it('invalidates an in-flight check across a new running and idle transition', async () => {
    const { idle, running, flush, tasks, readEvents, wake } = queuedDriver([{ id: 'head', content: 'pending' }])
    const deferred = Promise.withResolvers<[]>()
    readEvents.mockReturnValueOnce(deferred.promise)
    idle()
    const prior = tasks.shift()!()
    running()
    idle()
    await flush()
    expect(wake).toHaveBeenCalledOnce()
    deferred.resolve([])
    await prior
    expect(wake).toHaveBeenCalledOnce()
  })

  it('does not poll a moving log and allows a later stable idle notification', async () => {
    const { idle, flush, events, readEvents, wake, tasks } = queuedDriver([{ id: 'head', content: 'pending' }])
    const append = async (start?: number, end?: number) => {
      const snapshot = events.slice(start, end)
      events.push({ type: 'title/set' })
      return snapshot
    }
    readEvents.mockImplementationOnce(append).mockImplementationOnce(append)
    idle()
    await flush()
    expect(readEvents).toHaveBeenCalledTimes(2)
    expect(tasks).toHaveLength(0)
    expect(wake).not.toHaveBeenCalled()
    idle()
    await flush()
    expect(wake).toHaveBeenCalledOnce()
  })

  it('leaves the queue untouched if validation fails or ownership changes while awaiting history', async () => {
    const first = { id: 'queued', content: 'keep' }
    const { driver, idle, flush, readEvents, wake, nextTurn, followup, errors } = queuedDriver([first])
    readEvents.mockRejectedValueOnce(new Error('history unavailable'))
    idle()
    await flush()
    expect(errors).toHaveBeenCalledOnce()
    readEvents.mockImplementationOnce(async () => {
      manageQueuedTurnsExplicitly(driver as never)
      return []
    })
    idle()
    await flush()
    expect(wake).not.toHaveBeenCalled()
    expect(followup).not.toHaveBeenCalled()
    expect(nextTurn).toEqual([first])
  })

  it('re-arms an idle queue without changing FIFO order or duplicating messages', () => {
    const first = { id: 'first', content: 'first' }
    const second = { id: 'second', content: 'second' }
    const third = { id: 'third', content: 'third' }
    const { agent, followup, nextTurn } = fakeAgent([first, second, third])

    expect(recoverQueuedTurns(agent as never)).toBe(true)
    expect(followup).toHaveBeenCalledOnce()
    expect(followup).toHaveBeenCalledWith(third)
    expect(nextTurn).toEqual([first, second, third])
  })

  it('does nothing while the agent is running or when no ordinary turn is queued', () => {
    expect(recoverQueuedTurns(fakeAgent([], 'idle').agent as never)).toBe(false)
    expect(recoverQueuedTurns(fakeAgent([{ id: 'one', content: 'one' }], 'running').agent as never)).toBe(false)
  })

  it('coalesces repeated idle events and rechecks state before recovery', () => {
    const callbacks: Array<() => void> = []
    const schedule = createQueueRecoveryScheduler((callback) => callbacks.push(callback))
    const fixture = fakeAgent([{ id: 'one', content: 'one' }])

    schedule(fixture.agent as never, 'idle')
    schedule(fixture.agent as never, 'idle')
    expect(callbacks).toHaveLength(1)
    callbacks[0]?.()
    expect(fixture.followup).toHaveBeenCalledOnce()
  })

  it('leaves an already scheduled idle wake to the explicit owner', () => {
    const callbacks: Array<() => void> = []
    const schedule = createQueueRecoveryScheduler(callback => callbacks.push(callback))
    const { agent, followup } = fakeAgent([{ id: 'one', content: 'one' }])

    schedule(agent as never, 'idle')
    manageQueuedTurnsExplicitly(agent as never)
    callbacks[0]?.()
    schedule(agent as never, 'idle')
    expect(callbacks).toHaveLength(1)
    expect(followup).not.toHaveBeenCalled()
    expect(recoverQueuedTurns(agent as never)).toBe(true)
    expect(followup).toHaveBeenCalledOnce()
  })

  it('restores the final queued message if followup submission fails', () => {
    const fixture = fakeAgent([
      { id: 'first', content: 'first' },
      { id: 'second', content: 'second' },
    ])
    fixture.followup.mockImplementationOnce(() => { throw new Error('wake failed') })

    expect(() => recoverQueuedTurns(fixture.agent as never)).toThrow('wake failed')
    expect(fixture.nextTurn.map(({ id }) => id)).toEqual(['first', 'second'])
  })
})

describe('cancellation presentation', () => {
  it('replaces only the recognized run_code object-string abort failure', () => {
    const decision = normalizeCancellationDecision(
      { name: 'run_code' } as never,
      {
        isError: true,
        error: {
          message: 'code run failed (abort): [object Object]',
          info: { code: 'CODE_RUN_FAILED' },
        },
        content: [{ type: 'text', text: 'Error: code run failed (abort): [object Object]' }],
      } as never,
      { kind: 'accept' },
    )

    expect(decision).toEqual({
      kind: 'accept',
      content: [{ type: 'text', text: FRIENDLY_CANCELLED_MESSAGE }],
    })
  })

  it('preserves unrelated errors and downstream blocking decisions', () => {
    const unrelated = { kind: 'accept' } as const
    expect(normalizeCancellationDecision(
      { name: 'run_code' } as never,
      { isError: true, error: { message: 'permission denied' }, content: [] } as never,
      unrelated,
    )).toBe(unrelated)

    const blocked = { kind: 'block', feedback: [{ type: 'text', text: 'blocked' }] } as const
    expect(normalizeCancellationDecision(
      { name: 'run_code' } as never,
      {
        isError: true,
        error: { message: 'code run failed (abort): [object Object]', info: { code: 'CODE_RUN_FAILED' } },
        content: [],
      } as never,
      blocked as never,
    )).toBe(blocked)
  })
})
