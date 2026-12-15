import { expect, it } from 'vitest'
import { newRecord } from '../src/core/island.ts'
import { Journey, islandPulse, sceneRequest, suggestedTarget } from '../src/client/whale-island/work-state.ts'
import { ReturnPath } from '../src/client/whale-island/return-path.ts'

const task = { id: 'test-only', title: 'Private sample', status: 'running', updatedAt: 23 }

it('accepts preview intents, never opaque board ids or actions from the scene', () => {
  expect(sceneRequest({ action: 'focus', taskId: 'do-not-forward' })).toEqual({ action: 'focus' })
  expect(sceneRequest({ action: 'sessions', key: 'other-chat' })).toEqual({ action: 'sessions' })
  expect(sceneRequest({ action: 'task', text: ' hello ', schedule: 'now' })).toEqual({ action: 'task', text: 'hello' })
  expect(sceneRequest({ action: 'skill', species: 5 })).toEqual({ action: 'skill', species: 5 })
  for (const request of [null, { action: 'run' }, { action: 'task', text: 'a'.repeat(2049) },
    { action: 'accept' }, { action: 'skill', species: 6 }, { action: 'skill', species: 1.5 }]) {
    expect(sceneRequest(request)).toBeUndefined()
  }
})

it('suggests only common island species and links one explicit discovery, without altering the task', () => {
  expect(['Notes', '排期', 'Fix a warning', '打磨界面', '自动化'].map(suggestedTarget)).toEqual([0,1,2,3,4])
  const route = new Journey()
  route.start('only', task, 5)
  expect(route.getSnapshot().trip).toBeUndefined()
  route.start('only', task, 1)
  const first = newRecord()
  route.caught(first, { ...first, counts: [1,0,0,0,0,0] })
  expect(route.getSnapshot().trip?.ready).toBe(false)
  route.note('user-authored note')
  route.caught(first, { ...first, counts: [0,1,0,0,0,0] })
  expect(route.getSnapshot().trip?.ready).toBe(true)
  expect(task.status).toBe('running')
  const revised = { ...task, updatedAt: 24, status: 'done' }
  route.review({ ...revised, id: 'foreign' })
  expect(route.getSnapshot().trip?.task).toBe(task)
  route.review(revised)
  expect(route.getSnapshot().trip?.task).toBe(revised)
  expect(route.getSnapshot().trip?.note).toBe('user-authored note')
  route.dispose()
  expect(route.getSnapshot()).toEqual({})
})

it('sends a fixed anonymous summary while the real work remains in the parent', () => {
  const route = new Journey()
  route.start('workspace', task, 2)
  route.note('do not put this into a scene')
  const work = { state: 'waiting' as const, running: 2, waiting: 1, workspaceId: 'workspace',
    targets: [{ key: 'session', label: 'sensitive', state: 'waiting' as const, current: true }] }
  expect(islandPulse(work, true, route.getSnapshot().trip)).toEqual({
    state: 'waiting', running: 2, waiting: 1, board: true, focus: { state: 'active', species: 2 },
  })
  expect(islandPulse(work, false, route.getSnapshot().trip)).not.toHaveProperty('focus')
})

it('parks unfinished handoffs and station input separately for each workspace in this window', () => {
  const journey = new Journey()
  journey.start('first', task, 0)
  journey.note('unfinished handoff')
  journey.remember('first', 'game request', false)
  journey.select('second')
  expect(journey.getSnapshot().trip).toBeUndefined()
  expect(journey.station('second')).toBeUndefined()
  journey.start('second', { ...task, id: 'task-b' }, 1)
  journey.note('other handoff')
  journey.remember('second', 'another request', true)
  journey.select(undefined)
  expect(journey.getSnapshot().trip).toBeUndefined()
  expect(journey.station()).toBeUndefined()
  journey.select('first')
  expect(journey.getSnapshot().trip?.task).toBe(task)
  expect(journey.getSnapshot().trip?.note).toBe('unfinished handoff')
  journey.remember('first', 'x'.repeat(481), false)
  journey.remember('first', 'invalid', 0)
  expect(journey.station('first')).toEqual({ note: 'game request', includeReport: false })
  journey.end()
  journey.remember('first', '', true)
  journey.select('second')
  expect(journey.getSnapshot().trip?.note).toBe('other handoff')
  expect(journey.station('second')?.note).toBe('another request')
  journey.select('first')
  expect(journey.getSnapshot().trip).toBeUndefined()
  expect(journey.station('first')).toBeUndefined()
  journey.dispose()
  journey.select('second')
  expect(journey.station('second')).toBeUndefined()
  expect(journey.getSnapshot().trip).toBeUndefined()
})

it('offers one transient route to the requesting session and forgets it on disposal', () => {
  const path = new ReturnPath()
  const position = { x: 24, z: -23, yaw: -.47, facing: -.47, tilt: .27, zoom: 6.13 }
  path.set({ sessionId: 'first', location: position })
  expect(path.getSnapshot()?.location).toEqual(position)
  path.set({ sessionId: 'second' })
  expect(path.getSnapshot()).toEqual({ sessionId: 'second' })
  path.dispose()
  expect(path.getSnapshot()).toBeUndefined()
})
