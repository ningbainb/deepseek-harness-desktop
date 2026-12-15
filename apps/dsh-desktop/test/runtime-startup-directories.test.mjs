import test from 'node:test'
import assert from 'node:assert/strict'
import fs, { realpathSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { installStartupDirectoryResolver, startupDirectoryResolver } from '../src/runtime-startup-directories.mjs'

test('only exact installation paths and matching direct junctions use the native result', () => {
  const app = resolve('app.asar.unpacked')
  const profile = resolve('profile')
  const pkg = join('node_modules', '@deepseek-ai', 'dsh')
  const installed = join(app, pkg)
  const linked = join(profile, pkg)
  let physical = installed, link = installed
  const original = Object.assign((...args) => args, { native: () => physical })
  const lookup = startupDirectoryResolver(original, () => link, app, profile)
  assert.equal(lookup(installed), installed)
  assert.equal(lookup(linked), installed)
  assert.equal(lookup.native, original.native)
  physical = installed.toUpperCase()
  assert.deepEqual(lookup(installed), [installed])
  assert.deepEqual(lookup(linked), [linked])
  physical = installed
  link = resolve('alternative')
  assert.deepEqual(lookup(linked), [linked])
  for (const path of [join(installed, 'lib'), resolve('unrelated'), Buffer.from(installed)]) {
    assert.deepEqual(lookup(path), [path])
  }
  assert.deepEqual(lookup(installed, 'buffer'), [installed, 'buffer'])
  original.native = () => { throw new Error('missing') }
  assert.deepEqual(lookup(installed), [installed])
})

test('startup disposal restores both module systems', () => {
  const before = realpathSync
  const stop = installStartupDirectoryResolver(resolve('app'), resolve('profile'))
  try {
    assert.notEqual(realpathSync, before)
    assert.equal(fs.realpathSync, realpathSync)
  } finally { stop() }
  assert.equal(fs.realpathSync, before)
  assert.equal(realpathSync, before)
})
