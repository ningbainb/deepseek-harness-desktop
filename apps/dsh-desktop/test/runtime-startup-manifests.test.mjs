import test from 'node:test'
import assert from 'node:assert/strict'
import fs, { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { installStartupManifests } from '../src/runtime-startup-manifests.mjs'

test('startup manifest strings obey changes, options, missing files and teardown', t => {
  const root = fs.mkdtempSync(join(tmpdir(), 'startup-manifest-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const dir = join(root, 'node_modules', '@deepseek-ai', 'dsh')
  fs.mkdirSync(dir, { recursive: true })
  const file = join(dir, 'package.json')
  const other = join(root, 'package.json')
  fs.writeFileSync(file, '{}')
  fs.writeFileSync(other, '{}')
  const original = readFileSync
  const stop = installStartupManifests(root)
  const retained = readFileSync
  let hits
  try {
    assert.equal(readFileSync(file, 'utf8'), '{}')
    assert.equal(fs.readFileSync(file, 'utf8'), '{}')
    assert.ok(Buffer.isBuffer(readFileSync(file)))
    assert.equal(readFileSync(file, { encoding: 'utf8' }), '{}')
    assert.equal(readFileSync(other, 'utf8'), '{}')
    assert.equal(readFileSync(other, 'utf8'), '{}')
    fs.writeFileSync(file, '[]')
    const future = new Date(Date.now() + 5000)
    fs.utimesSync(file, future, future)
    assert.equal(readFileSync(file, 'utf8'), '[]')
    fs.unlinkSync(file)
    assert.throws(() => readFileSync(file, 'utf8'), { code: 'ENOENT' })
    fs.writeFileSync(file, 'null')
    assert.equal(readFileSync(file, 'utf8'), 'null')
  } finally {
    hits = stop()
  }
  assert.equal(hits, 1)
  assert.equal(readFileSync, original)
  assert.equal(fs.readFileSync, original)
  fs.writeFileSync(file, 'true')
  assert.equal(retained(file, 'utf8'), 'true')
})
