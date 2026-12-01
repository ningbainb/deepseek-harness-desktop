import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { BUILTIN_SKIN_IDS } from '../src/profile-bundle-catalog.mjs'
import {
  assertRegressionSkinCatalog, selectSkinRegression, skinAssetsChangedInWorktree, skinRegressionBaseRef,
  skinRegressionSuiteArgs, waitForStableSkinGeometry,
} from '../scripts/skin-regression-fixture.mjs'

test('catalog preflight awaits one refresh, checks all builtins, and reports the first missing skin', async () => {
  const calls = []
  let missing
  const runtime = {
    async refreshCatalog() {
      await Promise.resolve()
      calls.push('refresh')
    },
    find(id) {
      calls.push(id)
      return id !== missing
    },
  }
  const page = {
    evaluate(fn, ids) {
      return runInNewContext(`(${fn})(ids)`, { window: { __skinRuntime: runtime }, ids })
    },
  }
  await assertRegressionSkinCatalog(page)
  assert.deepEqual(calls, ['refresh', ...BUILTIN_SKIN_IDS])

  calls.length = 0
  missing = BUILTIN_SKIN_IDS[1]
  await assert.rejects(assertRegressionSkinCatalog(page), { message: `Missing preserved skin: ${missing}` })
  assert.deepEqual(calls, ['refresh', ...BUILTIN_SKIN_IDS.slice(0, 2)])
})

test('core uses the canary skins and two scales, with complete coverage for release and asset work', () => {
  const daily = selectSkinRegression(['--core'])
  assert.equal(daily.mode, 'daily')
  assert.deepEqual(daily.skins, [null, 'blue-fantasy', 'xp', 'miku'])
  assert.deepEqual(daily.scales, [1, 1.5])
  assert.equal(daily.saveSnapshots, false)

  for (const args of [['--full'], ['--release'], ['--daily-skins', '--full'], ['--daily-skins', '--skin-assets-changed']]) {
    const full = selectSkinRegression(args)
    assert.equal(full.mode, 'full')
    assert.equal(BUILTIN_SKIN_IDS.length, 15)
    assert.deepEqual(full.skins, [null, ...BUILTIN_SKIN_IDS])
    assert.deepEqual(full.scales, [1, 1.25, 1.5, 1.25, 1])
  }
  assert.equal(selectSkinRegression([]).mode, 'daily')
  assert.equal(selectSkinRegression(['--source']).mode, 'daily')
  assert.equal(selectSkinRegression(['--save-snapshots']).saveSnapshots, true)
})

test('only skin verifiers receive the requested matrix and snapshot flags', () => {
  const options = selectSkinRegression(['--daily-skins', '--save-snapshots'])
  for (const name of ['skin-caption', 'sidebar-footer', 'skin-center', 'privacy-surface']) {
    assert.deepEqual(skinRegressionSuiteArgs(`scripts/verify-${name}.mjs`, options), ['--daily-skins', '--save-snapshots'])
  }
  assert.deepEqual(skinRegressionSuiteArgs('scripts/verify-account-skin-chrome.mjs', options), ['--save-snapshots'])
  assert.deepEqual(skinRegressionSuiteArgs('scripts/verify-runtime-provider.mjs', options), [])
  assert.deepEqual(skinRegressionSuiteArgs('scripts/verify-skin-center.mjs', selectSkinRegression(['--full'])), ['--full'])
  assert.deepEqual(skinRegressionSuiteArgs('scripts/verify-privacy-surface.mjs', selectSkinRegression(['--full'])), ['--full'])
})

test('untracked and staged bundled skin edits trigger the full matrix', async () => {
  const worktree = await mkdtemp(join(tmpdir(), 'dsh-skin-matrix-test-'))
  try {
    const git = (...args) => execFileSync('git', args, { cwd: worktree, stdio: 'ignore', windowsHide: true })
    git('init')
    await writeFile(join(worktree, 'outside.txt'), '')
    assert.equal(skinAssetsChangedInWorktree(worktree), false)
    assert.equal(selectSkinRegression(['--daily-skins'], { worktree }).mode, 'daily')
    const assets = join(worktree, 'apps', 'dsh-desktop', 'build', 'skin-center-v2-assets')
    await mkdir(assets, { recursive: true })
    await writeFile(join(assets, 'skin.css'), '')
    assert.equal(skinAssetsChangedInWorktree(worktree), true)
    assert.equal(selectSkinRegression(['--daily-skins'], { worktree }).mode, 'full')
    git('add', 'apps')
    assert.equal(skinAssetsChangedInWorktree(worktree), true)
    git('rm', '--cached', '-r', 'apps')
    await unlink(join(assets, 'skin.css'))
    const packageDirectory = join(worktree, 'packages', 'skins', 'xp')
    await mkdir(packageDirectory, { recursive: true })
    await writeFile(join(packageDirectory, 'skin.css'), '')
    assert.equal(selectSkinRegression(['--daily-skins'], { worktree }).mode, 'full')
  } finally {
    await rm(worktree, { recursive: true, force: true, maxRetries: 3 })
  }
})

test('committed skin asset edits after the CI merge base select the full matrix', async t => {
  const worktree = await mkdtemp(join(tmpdir(), 'dsh-skin-matrix-base-'))
  t.after(() => rm(worktree, { recursive: true, force: true, maxRetries: 3 }))
  const git = (...args) => execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', ...args], {
    cwd: worktree, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'],
  }).toString().trim()
  git('init')
  git('commit', '--allow-empty', '-m', 'Base')
  const baseRef = git('rev-parse', 'HEAD')
  const eventPath = join(worktree, 'pull-request.json')
  await writeFile(eventPath, JSON.stringify({ pull_request: { base: { sha: baseRef } } }))
  const environment = { GITHUB_EVENT_PATH: eventPath, GITHUB_BASE_REF: 'main' }
  const ciBase = skinRegressionBaseRef(environment)
  assert.equal(ciBase, baseRef)
  assert.equal(selectSkinRegression(['--core'], { worktree, baseRef: ciBase }).mode, 'daily')
  const root = join(worktree, 'apps', 'dsh-desktop', 'build', 'skin-center-v2-assets', 'xp')
  await mkdir(root, { recursive: true })
  await writeFile(join(root, 'skin.css'), ':root { color: navy; }')
  git('add', 'apps')
  git('commit', '-m', 'Update skin')
  assert.equal(skinAssetsChangedInWorktree(worktree), false, 'working directory is clean')
  assert.equal(selectSkinRegression(['--core'], { worktree, baseRef: ciBase }).mode, 'full')
})

test('geometry must repeat after layout motion ends and short-lived matches reset it', async () => {
  const results = [1, 1, 1, 2, 2, 2, 2]
  let index = 0
  const inspect = () => ({ width: results[index++] })
  const page = {
    async evaluate(callback, argument) {
      if (callback === inspect) return callback(argument)
      return index < 3
    },
  }
  const result = await waitForStableSkinGeometry(page, inspect, { samples: 3 })
  assert.deepEqual(result, { stable: true, geometry: { width: 2 } })
  assert.equal(index, 6)
})
