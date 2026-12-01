import type { SessionEventLikeEntry } from '@deepseek-ai/dsh-api-session-controller/client'
import { expect, it, vi } from 'vitest'
import { watchSuccessfulTurns } from '../src/client/successful-conversations.ts'
import { MutableSessionEventSource } from './settings-sdk-adapter.ts'

it('counts only live completed turns with both direct user input and an assistant reply', () => {
  const events = new MutableSessionEventSource()
  let seq = 0
  function entry(type: string, data: object) {
    return { type: 'event', event: { seq: seq++, type, data } } as SessionEventLikeEntry
  }
  const history = [
    entry('turn/start', { turn: 0 }),
    entry('user/message', { source: { kind: 'user' } }),
    entry('assistant/message', {}),
    entry('turn/end', { turn: 0, reason: { kind: 'completed' } }),
  ]
  events.replace(history, false)
  const counted = vi.fn()
  const stop = watchSuccessfulTurns(events, counted)
  events.replace(history, false)
  expect(counted).not.toHaveBeenCalled()

  for (const turn of [1, 2, 3, 4]) {
    events.append(entry('turn/start', { turn }))
    events.append(entry('user/message', { source: { kind: turn === 2 ? 'job' : 'user' } }))
    if (turn !== 3) events.append(entry('assistant/message', {}))
    events.append(entry('turn/end', { turn, reason: { kind: turn === 1 ? 'error' : 'completed' } }))
  }
  expect(counted.mock.calls).toEqual([[4]])
  for (const [turn, isError] of [[5, false], [6, true]] as const) {
    events.append(entry('turn/start', { turn }))
    events.append(entry('user/message', { source: { kind: 'user' } }))
    events.append(entry('tool/call', { turn, callId: 'artifact-fixture-' + turn, name: 'create_docx' }))
    events.append(entry('tool/result', { turn, message: { source: { callId: 'artifact-fixture-' + turn }, isError } }))
    events.append(entry('turn/end', { turn, reason: { kind: 'completed' } }))
  }
  expect(counted.mock.calls).toEqual([[4], [5]])
  stop()
})
