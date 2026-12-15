import assert from 'node:assert/strict'
import test from 'node:test'

import { formatStartupActivity } from '../src/startup-activity.mjs'
import { RUNTIME_STARTUP_PHASES } from '../src/runtime-startup-timing.mjs'
import {
  advanceStartupProgress,
  clampProgress,
  createStartupStatusGate,
  initialProgressForState,
  phaseIndexForProgress,
  progressForActivity,
  progressForDirectState,
} from '../src/ui/startup-progress.mjs'

test('startup progress clamps invalid and out-of-range values', () => {
  assert.equal(clampProgress(Number.NaN), 0)
  assert.equal(clampProgress(-4), 0)
  assert.equal(clampProgress(104), 100)
})

test('starting progress begins visibly and advances without reaching completion', () => {
  let progress = initialProgressForState('starting')
  assert.equal(progress, 18)
  for (let index = 0; index < 2_000; index += 1) progress = advanceStartupProgress('starting', progress)
  assert.equal(progress, 88)
})

test('restart progress preserves a later visible position', () => {
  assert.equal(initialProgressForState('restarting', 64), 64)
  assert.ok(advanceStartupProgress('restarting', 64) > 64)
})

test('ready progress completes while failure retains diagnostic context', () => {
  assert.equal(initialProgressForState('ready', 42), 100)
  assert.equal(initialProgressForState('crashed', 79), 79)
  assert.equal(initialProgressForState('crashed', 12), 58)
})

test('real startup phases advance the meter even when the runtime state stays starting', () => {
  const preparing = progressForDirectState('preparing')
  assert.equal(preparing, 8)
  let progress = progressForDirectState('starting-full', preparing)
  assert.equal(progress, 24)
  for (const phase of ['runtime-resolve', 'runtime-spawn', 'runtime-ready']) {
    const next = initialProgressForState('starting', progress, phase)
    assert.ok(next > progress && next < 72, phase)
    progress = next
  }
  assert.equal(phaseIndexForProgress(progress), 1)
  for (const phase of RUNTIME_STARTUP_PHASES) {
    const activity = formatStartupActivity('stdout', '[runtime-startup] ' + phase + '=24ms')
    const next = progressForActivity(activity, progress)
    if (phase === 'ready') assert.equal(next, progress)
    else assert.ok(next > progress && next <= 88, phase)
    if (phase === 'boot') assert.equal(phaseIndexForProgress(next), 2)
    progress = next
  }
  assert.equal(initialProgressForState('starting', progress, 'ready'), 88)
  assert.equal(initialProgressForState('ready', progress), 100)
})

test('late events and recovery do not rewind progress or celebrate a failed startup', () => {
  const current = 81
  assert.equal(initialProgressForState('starting', current, 'runtime-resolve'), current)
  assert.equal(initialProgressForState('stopped', current), current)
  assert.equal(progressForDirectState('retrying-full', current), current)
  assert.equal(progressForDirectState('system-startup-failed', current), current)
  assert.equal(progressForDirectState('ready-builtins', current), 100)
  assert.equal(progressForDirectState('ready-full', current), 100)
  assert.equal(advanceStartupProgress('starting', 90), 90)
  assert.ok(initialProgressForState('restarting', 100) <= 90)
  assert.ok(progressForDirectState('system-startup-failed', 100) < 100)
})

test('unrelated, malformed or stale activity messages cannot drive a milestone', () => {
  for (const activity of [
    { category: 'plugins', raw: '[runtime-startup] boot=1ms' },
    { category: 'runtime', raw: '[runtime-startup] boot=1ms loading unknown' },
    { category: 'runtime', raw: '[runtime-startup] ready=1ms' },
    { category: 'runtime', raw: '[runtime-startup] entry=1ms' },
    undefined,
  ]) assert.equal(progressForActivity(activity, 61), 61)
})

test('progress maps to the three visible launch phases', () => {
  assert.equal(phaseIndexForProgress(8), 0)
  assert.equal(phaseIndexForProgress(34), 1)
  assert.equal(phaseIndexForProgress(72), 2)
})

test('live startup status wins over a stale initial snapshot', () => {
  const rendered = []
  const gate = createStartupStatusGate((status) => rendered.push(status.state))

  gate.live({ state: 'starting' })
  assert.equal(gate.initial({ state: 'stopped' }), false)
  gate.live({ state: 'crashed' })

  assert.deepEqual(rendered, ['starting', 'crashed'])
})

test('initial startup status renders when no live event arrived', () => {
  const rendered = []
  const gate = createStartupStatusGate((status) => rendered.push(status.state))

  assert.equal(gate.initial({ state: 'starting' }), true)
  gate.live({ state: 'ready' })

  assert.deepEqual(rendered, ['starting', 'ready'])
})
