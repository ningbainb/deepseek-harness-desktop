import assert from 'node:assert/strict'
import test from 'node:test'

import { DIRECT_STARTUP_REASONS, DIRECT_STARTUP_STATES, directStartupPresentation, projectDirectStartupState } from '../src/repair-state.mjs'
import { builtinsFallbackNotification } from '../src/notifications.mjs'

test('direct startup projection has no buttons, choices, or raw failures', () => {
  const state = projectDirectStartupState({
    state: 'repairing',
    error: 'OPENAI_API_KEY=secret C:\\Users\\alice\\plugin\\index.js',
    repairBudget: 'force',
    repairOutcome: 'execute-shell',
    actions: ['execute-shell'],
  })

  assert.deepEqual(state, {
    schemaVersion: 1,
    state: 'repairing',
    summary: '正在自动修复插件',
    interactive: false,
  })
  assert.deepEqual(DIRECT_STARTUP_STATES, [
    'preparing',
    'starting-full',
    'retrying-full',
    'repairing',
    'verifying',
    'ready-full',
    'ready-builtins',
    'installation-repair-required',
    'system-startup-failed',
  ])
  assert.equal(JSON.stringify(state).includes('secret'), false)
  assert.equal(Object.hasOwn(state, 'actions'), false)
})

test('direct startup projection rejects unknown states and invalid inputs', () => {
  assert.throws(() => projectDirectStartupState({ state: 'free-shell' }), /startup state/u)
  assert.throws(() => projectDirectStartupState(null), /must be an object/u)
})
test('direct startup projection carries only safe fallback reasons', () => {
  const state = projectDirectStartupState({ state: 'ready-builtins', reason: 'missing-credentials' })
  assert.equal(state.reason, 'missing-credentials')
  assert.ok(DIRECT_STARTUP_REASONS.includes('missing-credentials'))
  assert.ok(DIRECT_STARTUP_REASONS.includes('rollback-failed'))
  assert.equal(projectDirectStartupState({ state: 'ready-builtins', reason: 'settings-recovery-required' }).reason, 'settings-recovery-required')
  assert.ok(DIRECT_STARTUP_REASONS.includes('plugin-archive-blocked'))
  assert.throws(
    () => projectDirectStartupState({ state: 'ready-builtins', reason: 'raw-error' }),
    /startup reason/u,
  )
})

test('a total startup failure projects an honest terminal state without raw errors', () => {
  const state = projectDirectStartupState({ state: 'system-startup-failed' })
  assert.deepEqual(state, {
    schemaVersion: 1,
    state: 'system-startup-failed',
    summary: '启动未能完成',
    interactive: false,
  })
})

test('fallback reasons drive the startup window and notifications from the same contract', () => {
  for (const reason of DIRECT_STARTUP_REASONS) {
    const status = projectDirectStartupState({ state: 'ready-builtins', reason })
    const presentation = directStartupPresentation(status.state, status.reason)
    const notification = builtinsFallbackNotification(undefined, status.reason)
    assert.equal(notification.title, presentation.heading)
    assert.ok(notification.body)
    assert.ok(presentation.message)
    assert.ok(presentation.guidance)
    assert.equal(presentation.skipRepair, ['missing-credentials', 'no-model', 'unsupported-tools'].includes(reason))
    assert.equal(presentation.notifyInForeground, reason === 'settings-recovery-required')
  }
  const incomplete = directStartupPresentation('ready-builtins', 'rollback-failed')
  assert.equal(incomplete.heading, '插件回滚未完成')
  assert.match(incomplete.message, /部分插件文件未能完全复原/u)
  assert.doesNotMatch(incomplete.message, /已恢复原插件文件/u)
})

test('unknown presentation state and unknown fallback reason retain the surface defaults', () => {
  assert.equal(directStartupPresentation('unknown'), undefined)
  const presentation = directStartupPresentation('ready-builtins', 'unknown')
  assert.equal(presentation.heading, '正在载入内置插件')
  assert.equal(presentation.message, '原有数据保持不变')
  assert.equal(presentation.guidance, directStartupPresentation('ready-builtins', 'full-retry-failed').guidance)
  assert.deepEqual(builtinsFallbackNotification(undefined, 'unknown'), builtinsFallbackNotification())
})
