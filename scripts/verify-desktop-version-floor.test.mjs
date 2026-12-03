import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import test from 'node:test'
import { parseDesktopVersionCore } from '../website/desktop-release-version.mjs'

import {
  evaluateDesktopVersionFloor,
  latestStableDesktopVersion,
} from './verify-desktop-version-floor.mjs'

test('semantic version parsing keeps prerelease identity without string ordering', () => {
  assert.deepEqual(parseDesktopVersionCore('3.10.0'), { components: [3, 10, 0], prerelease: undefined })
  assert.deepEqual(parseDesktopVersionCore('3.9.0-beta.2'), { components: [3, 9, 0], prerelease: 'beta.2' })
  assert.equal(parseDesktopVersionCore('3.0'), undefined)
  assert.equal(parseDesktopVersionCore('desktop-v3.0.9'), undefined)
})

test('the release floor is the highest stable tag and never a prerelease', () => {
  assert.equal(latestStableDesktopVersion([
    'desktop-v3.0.9',
    'desktop-beta-v3.1.0-rc.1',
    'desktop-v3.10.0',
    'desktop-v2.7.0',
  ]), '3.10.0')
  assert.equal(latestStableDesktopVersion(['desktop-beta-v4.0.0-rc.1']), undefined)
  assert.equal(latestStableDesktopVersion([]), undefined)
  assert.equal(latestStableDesktopVersion(['desktop-v4.0.9', 'desktop-v4.0.9007199254740993']), '4.0.9')
})

test('a main desktop version below the latest release tag fails the floor', () => {
  const rejected = evaluateDesktopVersionFloor({ version: '3.0.1', tags: ['desktop-v3.0.9'] })
  assert.deepEqual(rejected, { current: '3.0.1', floor: '3.0.9', ok: false })

  const equal = evaluateDesktopVersionFloor({ version: '3.0.9', tags: ['desktop-v3.0.9'] })
  assert.deepEqual(equal, { current: '3.0.9', floor: '3.0.9', ok: true })

  const next = evaluateDesktopVersionFloor({ version: '3.1.0', tags: ['desktop-v3.0.9'] })
  assert.deepEqual(next, { current: '3.1.0', floor: '3.0.9', ok: true })

  const numericOrder = evaluateDesktopVersionFloor({ version: '3.9.0', tags: ['desktop-v3.10.0'] })
  assert.equal(numericOrder.ok, false)
})

test('prereleases and malformed tags never raise or break the floor', () => {
  const result = evaluateDesktopVersionFloor({
    version: '3.0.9',
    tags: ['desktop-beta-v4.0.0-rc.1', 'desktop-v04.0.0', 'weird-tag', 'desktop-v'],
  })
  assert.deepEqual(result, { current: '3.0.9', floor: undefined, ok: true })
})

test('a shallow checkout checks remote release tags despite having an older local tag', async t => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-release-floor-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const origin = join(root, 'origin')
  const checkout = join(root, 'checkout')
  const full = join(root, 'full')
  const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' }).trim()
  git(root, 'init', '--quiet', '--initial-branch=main', origin)
  const commit = message => git(origin, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
    '-c', 'commit.gpgsign=false', 'commit', '--allow-empty', '-m', message)
  commit('released')
  git(origin, 'tag', 'desktop-v90.1.0')
  git(origin, 'tag', 'desktop-v91.0.0\u00a0')
  commit('current')
  git(root, 'clone', '--quiet', '--depth=1', '--no-tags', pathToFileURL(origin).href, checkout)
  assert.equal(git(checkout, 'rev-parse', '--is-shallow-repository'), 'true')
  const run = cwd => spawnSync(process.execPath, [join(import.meta.dirname, 'verify-desktop-version-floor.mjs')], {
    cwd, encoding: 'utf8', windowsHide: true,
  })
  for (const localTag of [undefined, 'desktop-v1.0.0']) {
    if (localTag) git(checkout, 'tag', localTag)
    const result = run(checkout)
    assert.equal(result.status, 1, result.stdout + result.stderr)
    assert.match(result.stderr, /older than the latest release tag desktop-v90\.1\.0/u)
  }
  const missingOrigin = pathToFileURL(join(root, 'missing-origin')).href
  git(checkout, 'remote', 'set-url', 'origin', missingOrigin)
  const unavailable = run(checkout)
  assert.equal(unavailable.status, 1, unavailable.stdout + unavailable.stderr)
  assert.match(unavailable.stderr, /Unable to verify Desktop release tags from origin/u)

  git(root, 'clone', '--quiet', '--no-tags', pathToFileURL(origin).href, full)
  git(full, 'remote', 'set-url', 'origin', missingOrigin)
  const empty = run(full)
  assert.equal(empty.status, 0, empty.stdout + empty.stderr)
  assert.match(empty.stdout, /no released desktop-vX\.Y\.Z tag found/u)
  git(full, 'tag', 'desktop-v91.0.0\u00a0')
  const malformed = run(full)
  assert.equal(malformed.status, 0, malformed.stdout + malformed.stderr)
  assert.match(malformed.stdout, /no released desktop-vX\.Y\.Z tag found/u)
})
