import assert from 'node:assert/strict'
import fsPromises from 'node:fs/promises'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import test from 'node:test'

import { persistRuntimePort, selectPreferredRuntimePort } from '../src/runtime-port.mjs'

test('preferred runtime port is reused only while it remains available', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-runtime-port-'))
  const path = join(root, 'profile', '.dsh-desktop-runtime.json')
  try {
    await persistRuntimePort(path, 43_125)
    assert.equal(await selectPreferredRuntimePort(path, {
      checkAvailable: async (port) => port === 43_125,
    }), 43_125)
    assert.equal(await selectPreferredRuntimePort(path, {
      checkAvailable: async () => false,
    }), 0)
    assert.deepEqual(JSON.parse(await readFile(path, 'utf8')), { version: 1, port: 43_125 })
    await persistRuntimePort(path, 43_126)
    assert.deepEqual(JSON.parse(await readFile(path, 'utf8')), { version: 1, port: 43_126 })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('missing or malformed runtime port state falls back to automatic allocation', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-runtime-port-invalid-'))
  const path = join(root, 'runtime.json')
  try {
    assert.equal(await selectPreferredRuntimePort(path), 0)
    await writeFile(path, '{invalid')
    assert.equal(await selectPreferredRuntimePort(path), 0)
    await writeFile(path, JSON.stringify({ version: 1, port: 70_000 }))
    assert.equal(await selectPreferredRuntimePort(path), 0)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('runtime port readers keep the committed hint while overlapping saves publish in request order', async t => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-runtime-port-overlap-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const path = join(root, 'runtime.json')
  await persistRuntimePort(path, 43_125)
  const entered = Promise.withResolvers()
  const release = Promise.withResolvers()
  const realRename = fsPromises.rename
  const replace = t.mock.method(fsPromises, 'rename', async (from, to) => {
    if (to === path && JSON.parse(await readFile(from, 'utf8')).port === 43_126) {
      entered.resolve()
      await release.promise
    }
    return realRename(from, to)
  })
  syncBuiltinESMExports()
  const pending = [persistRuntimePort(path, 43_126)]
  try {
    await Promise.race([entered.promise, pending[0].then(() => { throw new Error('port save skipped the rename barrier') })])
    pending.push(persistRuntimePort(relative(process.cwd(), path), 43_127))
    assert.equal(await selectPreferredRuntimePort(path, { checkAvailable: async () => true }), 43_125)
    release.resolve()
    await Promise.all(pending)
    assert.equal(await readFile(path, 'utf8'), '{\n  "version": 1,\n  "port": 43127\n}\n')
  } finally {
    release.resolve()
    await Promise.allSettled(pending)
    replace.mock.restore()
    syncBuiltinESMExports()
  }
})
