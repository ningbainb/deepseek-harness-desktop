import assert from 'node:assert/strict'
import test from 'node:test'

import { formatStartupActivity } from '../src/startup-activity.mjs'
import { progressForActivity, runtimeActivityPhase } from '../src/ui/startup-progress.mjs'
import { nextSignal } from '../src/ui/voyage/signal.mjs'

const timing = phase => formatStartupActivity('stdout', `[runtime-startup] ${phase}=25ms`)

test('DSH runtime milestones drive the sky and the progress meter from the same event', () => {
  for (const phase of ['runtime-resolve', 'runtime-spawn', 'runtime-ready']) {
    assert.equal(nextSignal('shell', { state: 'starting', phase }), 'runtime', phase)
  }
  for (const [phase, signal, percent] of [
    ['entry', 'runtime', 50], ['environment', 'runtime', 54], ['profile', 'workspace', 58],
    ['patches', 'plugins', 62], ['legacy-settings', 'plugins', 66], ['boot', 'workbench', 72],
    ['transport', 'workbench', 76], ['settings-commit', 'session', 80],
    ['sdk-startup', 'session', 84], ['hmr-settled', 'session', 88],
  ]) {
    const activity = timing(phase)
    assert.equal(runtimeActivityPhase(activity), phase)
    assert.equal(nextSignal('shell', { activity }), signal, phase)
    assert.equal(progressForActivity(activity, 8), percent, phase)
  }
})

test('workspace, plugin and session messages light the corresponding scene without inventing progress', () => {
  for (const [line, signal] of [
    ['[workspace] mount', 'workspace'], ['[plugins] compatibility', 'plugins'],
    ['applying @local/sample', 'plugins'], ['[session] check', 'session'],
  ]) {
    const activity = formatStartupActivity('stdout', line)
    assert.equal(nextSignal('runtime', { activity }), signal, line)
    assert.equal(progressForActivity(activity, 46), 46)
  }
})

test('late or repeated messages cannot rewind the scene or replace a terminal state', () => {
  assert.equal(nextSignal('workbench', { activity: timing('profile') }), 'workbench')
  assert.equal(nextSignal('session', { state: 'starting', phase: 'runtime-spawn' }), 'session')
  assert.equal(nextSignal('plugins', { activity: timing('patches') }), 'plugins')
  for (const current of ['recovery', 'ready']) {
    assert.equal(nextSignal(current, { activity: timing('sdk-startup') }), current)
  }
})

test('only a ready status or a successful direct launch completes the sky', () => {
  for (const event of [
    { state: 'starting', phase: 'ready' }, { progress: 100 },
    { activity: { category: 'runtime', raw: '[runtime-startup] ready=3ms' } },
    { activity: formatStartupActivity('stdout', 'dsh web: http://localhost/') },
  ]) assert.equal(nextSignal('session', event), 'session')
  assert.equal(nextSignal('session', { state: 'ready' }), 'ready')
  for (const directState of ['ready-full', 'ready-builtins']) {
    assert.equal(nextSignal('recovery', { directState }), 'ready')
  }
})

test('failures and retries enter recovery until a new launch or verified success', () => {
  for (const directState of ['retrying-full', 'repairing', 'verifying', 'installation-repair-required', 'system-startup-failed']) {
    assert.equal(nextSignal('plugins', { directState }), 'recovery', directState)
  }
  for (const phase of ['plugin-recovery', 'repair', 'failed']) {
    assert.equal(nextSignal('session', { state: 'starting', phase }), 'recovery', phase)
  }
  assert.equal(nextSignal('workbench', { state: 'crashed' }), 'recovery')
  assert.equal(nextSignal('recovery', { state: 'restarting', phase: 'runtime-spawn' }), 'runtime')
  assert.equal(nextSignal('ready', { directState: 'preparing' }), 'shell')
  assert.equal(nextSignal('recovery', { directState: 'starting-full' }), 'shell')
})

test('malformed timings, unrelated streams and unknown events leave the scene alone', () => {
  for (const raw of [null, 42, '[runtime-startup] boot=-1ms', '[runtime-startup] boot=1ms extra']) {
    const activity = { category: 'runtime', raw }
    assert.equal(runtimeActivityPhase(activity), undefined)
    assert.equal(nextSignal('runtime', { activity }), 'runtime')
    assert.equal(progressForActivity(activity, 46), 46)
  }
  for (const event of [
    {}, { directState: 'unknown' }, { state: 'starting', phase: 'unknown' },
    { activity: { category: 'general', raw: '[runtime-startup] boot=25ms' } },
    { activity: { category: 'runtime', raw: '[runtime-startup] unknown=25ms' } },
  ]) assert.equal(nextSignal('runtime', event), 'runtime')
})
