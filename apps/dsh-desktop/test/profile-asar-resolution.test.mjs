import assert from 'node:assert/strict'
import { mkdtemp, mkdir, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import { resolveOfficialRuntimeClosure, resolvePackageRoot, resolveStartupClosure, resolveStartupPackages, resolveRuntimePackages } from '../src/profile.mjs'

test('Packaged resolution starts at the physical SDK tree rather than a virtual ASAR identity', async () => {
  const home = await realpath(await mkdtemp(join(tmpdir(), 'dsh-profile-asar-resolution-')))
  try {
    const root = join(home, 'resources', 'app.asar.unpacked', 'node_modules', 'desktop-test-package')
    await mkdir(root, { recursive: true })
    await writeFile(join(root, 'package.json'), JSON.stringify({ name: 'desktop-test-package', version: '1.0.0' }))
    const anchor = join(home, 'resources', 'app.asar', 'src', 'profile.mjs')
    assert.equal(resolvePackageRoot('desktop-test-package', [pathToFileURL(anchor)]), root)
    assert.equal(resolvePackageRoot('desktop-test-package', [anchor]), root)
    assert.equal(resolvePackageRoot('missing-test-package', [anchor]), undefined)
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

test('CLI closure preserves nested packages, physical junctions, outer fallbacks and conditional exports', async () => {
  const home = await realpath(await mkdtemp(join(tmpdir(), 'dsh-official-closure-')))
  const anchor = join(home, 'app.asar', 'src', 'profile.mjs')
  const scope = join(home, 'app.asar.unpacked', 'node_modules', '@deepseek-ai')
  const cli = join(scope, 'dsh')
  const nested = join(cli, 'node_modules', '@deepseek-ai')
  const manifest = async (root, name, dependencies = {}, target = './package.json') => {
    await mkdir(root, { recursive: true })
    await writeFile(join(root, 'package.json'), JSON.stringify({ name, dependencies, exports: { './package.json': target } }))
  }
  try {
    await manifest(cli, '@deepseek-ai/dsh', {
      '@deepseek-ai/linked': '1', '@deepseek-ai/outer': '1', '@deepseek-ai/conditional': '1',
    })
    await manifest(join(scope, 'linked'), '@deepseek-ai/linked')
    await manifest(join(scope, 'outer'), '@deepseek-ai/outer')
    await manifest(join(nested, 'conditional'), '@deepseek-ai/conditional', {}, { require: './node/package.json' })
    await manifest(join(nested, 'conditional', 'node'), '@deepseek-ai/conditional')
    const physical = join(home, 'store', 'linked')
    await manifest(physical, '@deepseek-ai/linked', { '@deepseek-ai/dsh': '1' })
    await symlink(physical, join(nested, 'linked'), process.platform === 'win32' ? 'junction' : 'dir')
    assert.deepEqual([...await resolveStartupClosure(anchor)], [...resolveOfficialRuntimeClosure(anchor)])
    assert.deepEqual([...resolveOfficialRuntimeClosure(anchor)], [
      ['@deepseek-ai/dsh', cli],
      ['@deepseek-ai/linked', physical],
      ['@deepseek-ai/outer', join(scope, 'outer')],
      ['@deepseek-ai/conditional', join(nested, 'conditional', 'node')],
    ])
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

test('startup and offline tools select identical installed roots in the same order', async () => {
  assert.deepEqual([...await resolveStartupPackages()], [...resolveRuntimePackages()])
})
