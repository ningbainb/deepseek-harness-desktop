import fs from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, readdir, rm, rmdir } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import test from 'node:test'

import { ControlCenterStore } from '../src/control-center.mjs'
import { renderControlCenterPatch } from '../src/profile.mjs'

test('Smart Control defaults off and exposes no absolute browser paths', async context => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-control-center-'))
  context.after(() => rm(root, { recursive: true, force: true }))
  const store = new ControlCenterStore({
    path: join(root, 'settings.json'),
    platform: 'win32',
    browserCandidates: [{ id: 'edge', label: 'Microsoft Edge', path: process.execPath }],
  })
  const packages = new Map([
    ['@deepseek-ai/dsh-experimental-browser-use-playwright-mcp', 'browser'],
    ['@deepseek-ai/dsh-experimental-computer-use-cua-driver-native', 'computer'],
  ])
  const status = await store.status({ packageRoots: packages })
  assert.equal(status.browser.state, 'disabled')
  assert.equal(status.computer.state, 'disabled')
  assert.deepEqual(status.browser.browsers, [{ id: 'edge', label: 'Microsoft Edge' }])
  assert.doesNotMatch(JSON.stringify(status), /node\.exe/iu)
})

test('Smart Control persists an exact provider and renders a visible isolated browser', async context => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-control-center-'))
  context.after(() => rm(root, { recursive: true, force: true }))
  const path = join(root, 'settings.json')
  const store = new ControlCenterStore({
    path,
    platform: 'win32',
    browserCandidates: [{ id: 'edge', label: 'Microsoft Edge', path: process.execPath }],
  })
  await store.setFeature('browser', true, 'playwright')
  const configuration = await store.profileConfiguration()
  const patch = renderControlCenterPatch(configuration)
  assert.match(patch, /experimental-browser-use-playwright-mcp/u)
  assert.match(patch, /headless: false/u)
  assert.match(patch, /desktop-browser-provider[\s\S]*disabled: false/u)
  assert.equal(JSON.parse(await readFile(path, 'utf8')).browser.enabled, true)
})

test('Smart Control rejects unknown providers before writing configuration', async context => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-control-center-'))
  context.after(() => rm(root, { recursive: true, force: true }))
  const store = new ControlCenterStore({ path: join(root, 'settings.json') })
  await assert.rejects(store.setFeature('browser', true, 'arbitrary-shell'), /unknown control provider/u)
  await assert.rejects(store.setFeature(['computer'], true, 'cua-native'), /unknown control feature/u)
})

test('advanced providers use explicit environment references without persisting credentials', async context => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-control-center-'))
  context.after(() => rm(root, { recursive: true, force: true }))
  const store = new ControlCenterStore({
    path: join(root, 'settings.json'),
    platform: 'win32',
    environment: {
      DSH_STAGEHAND_MODEL: 'openai/gpt-5.4-mini',
      DSH_STAGEHAND_MODEL_API_KEY: 'not-written-to-profile',
      CUA_MCP_COMMAND: 'cua-driver',
    },
    browserCandidates: [{ id: 'edge', label: 'Microsoft Edge', path: process.execPath }],
  })
  await store.setFeature('browser', true, 'stagehand')
  await store.setFeature('computer', true, 'cua-mcp')
  const patch = renderControlCenterPatch(await store.profileConfiguration())
  assert.match(patch, /modelName: 'openai\/gpt-5\.4-mini'/u)
  assert.match(patch, /apiKey: !!js process\.env\.DSH_STAGEHAND_MODEL_API_KEY/u)
  assert.match(patch, /command: 'cua-driver'[\s\S]*args: \[mcp\]/u)
  assert.doesNotMatch(patch, /not-written-to-profile/u)
})

test('native computer provider is safely suspended after two consecutive failures', async context => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-control-center-'))
  context.after(() => rm(root, { recursive: true, force: true }))
  const store = new ControlCenterStore({ path: join(root, 'settings.json') })
  await store.setFeature('computer', true, 'cua-native')
  assert.equal((await store.recordComputerProviderFailure()).suspended, false)
  assert.equal((await store.recordComputerProviderFailure()).suspended, true)
  const configuration = await store.profileConfiguration()
  assert.equal(configuration.computer.enabled, false)
  const status = await store.status({
    packageRoots: new Map([['@deepseek-ai/dsh-experimental-computer-use-cua-driver-native', 'computer']]),
  })
  assert.equal(status.computer.state, 'failed')
  assert.equal(status.computer.enabled, true)
  await store.setFeature('computer', true, 'cua-native')
  assert.equal((await store.load()).computer.suspended, false)
})

test('concurrent provider failures and browser settings preserve all updates across stores', async t => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-control-center-concurrent-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const path = join(root, 'settings.json')
  const desktop = new ControlCenterStore({ path })
  const recovery = new ControlCenterStore({ path })
  await desktop.setFeature('computer', true, 'cua-native')

  const [first, second] = await Promise.all([
    desktop.recordComputerProviderFailure(),
    recovery.recordComputerProviderFailure(),
    desktop.setFeature('browser', true, 'chrome-devtools'),
  ])
  assert.deepEqual([first.suspended, second.suspended].sort(), [false, true])
  assert.ok(first.changed && second.changed)
  const state = await new ControlCenterStore({ path }).load()
  assert.deepEqual(state.browser, { enabled: true, provider: 'chrome-devtools' })
  assert.deepEqual(state.computer, { enabled: true, provider: 'cua-native', suspended: true, failureCount: 2 })
  assert.equal((await desktop.profileConfiguration()).computer.enabled, false)
})

test('Smart Control removes failed writes and keeps the store usable for retry', async t => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-control-center-retry-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const path = join(root, 'settings.json')
  const store = new ControlCenterStore({ path })
  await mkdir(path)

  await assert.rejects(store.save({ browser: { enabled: true, provider: 'playwright' } }))
  assert.deepEqual(await readdir(root), ['settings.json'])
  await rmdir(path)

  const saved = await store.setFeature('browser', true, 'playwright')
  assert.deepEqual(await store.load(), saved)
  assert.deepEqual(await readdir(root), ['settings.json'])
})

test('concurrent browser and computer settings from one store do not discard either choice', async t => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-control-center-choices-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const store = new ControlCenterStore({ path: join(root, 'settings.json') })
  await Promise.all([
    store.setFeature('browser', true, 'chrome-devtools'),
    store.setFeature('computer', true, 'cua-mcp'),
  ])
  const { browser, computer } = await store.load()
  assert.deepEqual(browser, { enabled: true, provider: 'chrome-devtools' })
  assert.deepEqual(computer, { enabled: true, provider: 'cua-mcp', suspended: false, failureCount: 0 })
})

test('a nested rollback restores ownership so an earlier failed setting can also roll back', async t => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-control-center-rollback-order-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const path = join(root, 'settings.json')
  const store = new ControlCenterStore({ path })
  const other = new ControlCenterStore({ path })
  const before = await store.load()

  const first = await store.beginFeatureChange('browser', true, 'playwright')
  const second = await other.beginFeatureChange('browser', true, 'chrome-devtools')
  assert.equal(await second.rollback(), true)
  assert.equal((await store.load()).browser.provider, 'playwright')
  assert.equal(await first.rollback(), true)
  assert.equal(await first.rollback(), false)
  assert.deepEqual(await store.load(), before)
})

test('a published control choice keeps its rollback receipt when file lock cleanup fails', async t => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-control-center-receipt-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const path = join(root, 'settings.json')
  const store = new ControlCenterStore({ path })
  const original = await store.load()
  const warnings = t.mock.method(process, 'emitWarning', () => {})
  const remove = fs.rm
  const cleanup = t.mock.method(fs, 'rm', async (target, options) => {
    await remove(target, options)
    if (target === path + '.lock') throw new Error('fixture lock cleanup failure')
  })
  syncBuiltinESMExports()
  let receipt
  try {
    receipt = await store.beginFeatureChange('browser', true, 'chrome-devtools')
    assert.equal((await store.load()).browser.enabled, true)
  } finally {
    cleanup.mock.restore()
    syncBuiltinESMExports()
  }
  assert.equal(warnings.mock.calls[0]?.arguments[1]?.code, 'DSH_CONTROL_CENTER_LOCK_CLEANUP')
  assert.equal(await receipt.rollback(), true)
  assert.deepEqual(await store.load(), original)
})
