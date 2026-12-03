import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import fs, { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { promisify } from 'node:util'

import {
  FULL_USER_RUNTIME_OVERLAY,
  primaryFullUserOverlayPath,
  writePrimaryFullUserOverlay,
} from '../src/primary-full-user-overlay.mjs'

test('the primary full-user overlay has the fixed sandbox and approval rows', async () => {
  assert.match(FULL_USER_RUNTIME_OVERLAY, /id: sandbox-policy/u)
  assert.match(FULL_USER_RUNTIME_OVERLAY, /mode: danger-full-access/u)
  assert.match(FULL_USER_RUNTIME_OVERLAY, /id: approval/u)
  assert.match(FULL_USER_RUNTIME_OVERLAY, /policy: ask/u)
  const userData = await mkdtemp(join(tmpdir(), 'dsh-primary-overlay-'))
  try {
    const path = await writePrimaryFullUserOverlay({ userData })
    assert.equal(path, primaryFullUserOverlayPath({ userData }))
    assert.equal(await readFile(path, 'utf8'), FULL_USER_RUNTIME_OVERLAY)
    assert.match(path, /runtime-overlays[\\/]primary-full-user\.yml$/u)
  } finally {
    await rm(userData, { recursive: true, force: true })
  }
})

test('primary overlay paths reject renderer-shaped relative state directories', () => {
  assert.throws(() => primaryFullUserOverlayPath({ userData: 'relative' }), /absolute path/u)
})

test('an interruption on the first publication rename leaves a complete primary overlay', async t => {
  const userData = await mkdtemp(join(tmpdir(), 'dsh-primary-overlay-interruption-'))
  t.after(() => rm(userData, { recursive: true, force: true }))
  const path = primaryFullUserOverlayPath({ userData })
  await mkdir(dirname(path))
  const previous = '# Previous overlay\n' + FULL_USER_RUNTIME_OVERLAY
  await writeFile(path, previous)
  const program = `
    import fs from 'node:fs/promises'
    import { syncBuiltinESMExports } from 'node:module'
    import { writePrimaryFullUserOverlay, primaryFullUserOverlayPath } from ${JSON.stringify(new URL('../src/primary-full-user-overlay.mjs', import.meta.url).href)}
    const userData = process.argv[1]
    const path = primaryFullUserOverlayPath({ userData })
    const rename = fs.rename
    fs.rename = async (from, to) => {
      await rename(from, to)
      if (from === path || to === path) process.exit(73)
    }
    syncBuiltinESMExports()
    await writePrimaryFullUserOverlay({ userData })
  `
  await assert.rejects(promisify(execFile)(process.execPath, ['--input-type=module', '--eval', program, userData]), { code: 73 })
  assert.ok([previous, FULL_USER_RUNTIME_OVERLAY].includes(await readFile(path, 'utf8')))
  assert.equal(await writePrimaryFullUserOverlay({ userData }), path)
  assert.equal(await readFile(path, 'utf8'), FULL_USER_RUNTIME_OVERLAY)
})

test('a failed replacement leaves the published overlay intact and allows retry', async t => {
  const userData = await mkdtemp(join(tmpdir(), 'dsh-primary-overlay-retry-'))
  t.after(() => rm(userData, { recursive: true, force: true }))
  const path = primaryFullUserOverlayPath({ userData })
  await mkdir(dirname(path))
  const previous = '# Previous overlay\n' + FULL_USER_RUNTIME_OVERLAY
  await writeFile(path, previous)
  const rename = fs.rename
  const publication = t.mock.method(fs, 'rename', async (source, target) => {
    if (target === path) throw Object.assign(new Error('fixture replacement failed'), { code: 'EIO' })
    return rename(source, target)
  })
  syncBuiltinESMExports()
  try {
    await assert.rejects(writePrimaryFullUserOverlay({ userData }), { code: 'EIO' })
    assert.equal(await readFile(path, 'utf8'), previous)
    assert.deepEqual(await fs.readdir(dirname(path)), ['primary-full-user.yml'])
  } finally {
    publication.mock.restore()
    syncBuiltinESMExports()
  }
  assert.equal(await writePrimaryFullUserOverlay({ userData }), path)
  assert.equal(await readFile(path, 'utf8'), FULL_USER_RUNTIME_OVERLAY)
})

