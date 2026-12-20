import test from 'node:test'
import assert from 'node:assert/strict'
import fs, { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { installStartupManifests } from '../src/runtime-startup-manifests.mjs'
import { writeStartupManifests } from '../scripts/desktop-startup-manifests.mjs'
import { sourceDigest } from '../src/runtime-startup-sources.mjs'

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

test('writeStartupManifests overwrites an existing archive atomically on repeat runs', async t => {
  const root = fs.mkdtempSync(join(tmpdir(), 'startup-manifest-write-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const appRoot = join(root, 'app.asar.unpacked')
  const nodeModules = join(appRoot, 'node_modules')
  const pkgDir = join(nodeModules, '@deepseek-ai', 'dsh')
  fs.mkdirSync(pkgDir, { recursive: true })
  fs.mkdirSync(join(appRoot, 'runtime-support'), { recursive: true })
  const manifestBytes = Buffer.from(JSON.stringify({ name: '@deepseek-ai/dsh', version: '0.3.0-rc.2' }))
  fs.writeFileSync(join(pkgDir, 'package.json'), manifestBytes)
  const headerJson = Buffer.from(JSON.stringify({
    files: {
      node_modules: {
        files: {
          '@deepseek-ai': {
            files: {
              dsh: {
                files: {
                  'package.json': {
                    unpacked: true,
                    size: manifestBytes.length,
                    integrity: { algorithm: 'SHA256', hash: sourceDigest(manifestBytes) },
                  },
                },
              },
            },
          },
        },
      },
    },
  }))
  const alignedSize = Math.ceil(headerJson.length / 4) * 4
  const headerBuf = Buffer.alloc(16 + alignedSize)
  headerBuf.writeUInt32LE(4, 0)
  headerBuf.writeUInt32LE(alignedSize + 8, 4)
  headerBuf.writeUInt32LE(alignedSize + 4, 8)
  headerBuf.writeUInt32LE(headerJson.length, 12)
  headerJson.copy(headerBuf, 16)
  fs.writeFileSync(join(root, 'app.asar'), headerBuf)
  const first = await writeStartupManifests(nodeModules)
  const second = await writeStartupManifests(nodeModules)
  assert.equal(first.manifests, 1)
  assert.deepEqual(first, second)
  const leftovers = fs.readdirSync(join(appRoot, 'runtime-support')).filter(name => name.includes('.gz.'))
  assert.deepEqual(leftovers, [])
})
