import assert from 'node:assert/strict'
import test from 'node:test'
import { strToU8, zipSync } from 'fflate'
import { inspectManagedGitZip } from '../src/managed-git.mjs'
import { inspectPresetZip } from '../src/presets/preset-archive.mjs'

test('managed releases accept explicit directory records while presets require file records', () => {
  const archive = zipSync({
    'docs/': [new Uint8Array(), { attrs: 0x10, level: 0 }],
    'docs/readme.txt': strToU8('Read me.'),
  })
  assert.deepEqual(inspectManagedGitZip(archive).map(({ name, directory }) => ({ name, directory })), [
    { name: 'docs/', directory: true },
    { name: 'docs/readme.txt', directory: false },
  ])
  assert.throws(() => inspectPresetZip(archive), { name: 'TypeError', message: 'preset archive path traversal is not allowed: docs/' })
})

test('an incomplete archive reports the error of the selected reader', () => {
  const shortInput = Buffer.from('incomplete')
  assert.throws(() => inspectManagedGitZip(shortInput), { name: 'TypeError', message: 'managed Git ZIP is missing a central directory' })
  assert.throws(() => inspectPresetZip(shortInput), { name: 'TypeError', message: 'preset archive is missing a ZIP central directory' })
})
