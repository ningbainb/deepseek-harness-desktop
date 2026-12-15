import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { mkdtemp, mkdir, realpath, rename, rm, symlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { gzipSync } from 'node:zlib'
import { writeStartupSources } from '../scripts/desktop-startup-sources.mjs'
import { installStartupSources, sourceDigest, STARTUP_ARCHIVE } from '../src/runtime-startup-sources.mjs'

async function fixture(t, additions = []) {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'desktop-source-test-')))
  t.after(() => rm(base, { recursive: true, force: true }))
  const root = join(base, 'app.asar.unpacked')
  const modules = join(root, 'node_modules')
  const support = join(root, 'runtime-support')
  await mkdir(support, { recursive: true })
  const header = { files: { node_modules: { files: {} } } }
  const esm = 'export const identity = import.meta.url'
  const cjs = 'module.exports = __filename'
  for (const [name, source] of [
    ['yaml/dist/entry.mjs', esm], ['other/node_modules/yaml/dist/entry.mjs', esm],
    ['semver/index.js', cjs], ['semver/edit.js', cjs], ['local/index.js', cjs],
    ...additions,
  ]) {
    const filename = join(modules, name)
    await mkdir(dirname(filename), { recursive: true })
    await writeFile(filename, source)
    let entry = header.files.node_modules
    const parts = name.split('/')
    for (const part of parts.slice(0, -1)) entry = entry.files[part] ??= { files: {} }
    entry.files[parts.at(-1)] = {
      unpacked: true, size: Buffer.byteLength(source),
      integrity: { algorithm: 'SHA256', hash: sourceDigest(source) },
    }
  }
  const data = Buffer.from(JSON.stringify(header))
  const prefix = Buffer.alloc(16)
  prefix.writeUInt32LE(4, 0)
  prefix.writeUInt32LE(data.length + 8, 4)
  prefix.writeUInt32LE(data.length + 4, 8)
  prefix.writeUInt32LE(data.length, 12)
  await writeFile(join(base, 'app.asar'), Buffer.concat([prefix, data]))
  return { root, modules, archive: join(support, STARTUP_ARCHIVE) }
}

test('startup transport deduplicates content without merging URL identities or overriding edited and unlisted files', async t => {
  const { root, modules } = await fixture(t)
  const built = await writeStartupSources(modules)
  assert.equal(built.sources, 2)
  const changed = join(modules, 'semver/edit.js')
  await writeFile(changed, 'module.exports = "modified"')
  const future = new Date(Date.now() + 60_000)
  await utimes(changed, future, future)
  const release = installStartupSources(root)
  assert.equal(typeof release, 'function')
  let usage
  try {
    for (const path of ['yaml/dist/entry.mjs', 'other/node_modules/yaml/dist/entry.mjs', 'yaml/dist/entry.mjs?reload']) {
      const [filename, query] = path.split('?')
      const url = pathToFileURL(join(modules, filename)).href + (query ? '?' + query : '')
      assert.equal((await import(url)).identity, url)
    }
    const require = createRequire(join(root, 'test.cjs'))
    assert.equal(require('semver'), join(modules, 'semver/index.js'))
    assert.equal(require('local'), join(modules, 'local/index.js'))
    assert.equal(require(changed), 'modified')
  } finally {
    usage = release()
  }
  assert.equal(usage.hits, 3)
})

test('missing, malformed, duplicate and unrelated archive contents never supply replacement code', async t => {
  const { root, modules, archive } = await fixture(t)
  assert.equal(installStartupSources(root), undefined)
  await writeFile(archive, 'not gzip')
  assert.equal(installStartupSources(root), undefined)
  const source = Buffer.from('module.exports = "replaced"')
  const length = Buffer.alloc(4)
  length.writeUInt32LE(source.length)
  await writeFile(archive, gzipSync(Buffer.concat([length, source, length, source])))
  assert.equal(installStartupSources(root), undefined)
  await writeFile(archive, gzipSync(Buffer.concat([length, source])))
  const release = installStartupSources(root)
  try {
    assert.equal(createRequire(join(root, 'test.cjs'))('semver'), join(modules, 'semver/index.js'))
  } finally {
    assert.equal(release().hits, 0)
  }
})

test('startup graph includes verified nested locale JS and host entries while preserving client, fixture and live reload paths', async t => {
  const included = [
    'plugin/node_modules/zod/v4/locales/zh-CN.js',
    'diff/libesm/patch/apply.js',
    '@deepseek-ai/dsh-llm/lib/types/message.js',
    '@ningbainb/dsh-example/lib/index.js',
  ]
  const excluded = [
    '@ningbainb/dsh-example/lib/client.js',
    'zod/v4/locales/en.cjs',
    'yaml/dist/locales/zh.js',
    'fixtures/node_modules/zod/v4/locales/en.js',
    'local/not-a-host.js',
  ]
  const { root, modules } = await fixture(t, [...included, ...excluded].map((name, i) => [name, 'module.exports = ' + i]))
  const built = await writeStartupSources(modules)
  assert.equal(built.sources, included.length + 2)
  const release = installStartupSources(root)
  assert.equal(typeof release, 'function')
  const require = createRequire(join(root, 'probe.cjs'))
  try {
    for (const [i, name] of [...included, ...excluded].entries()) {
      assert.equal(require(join(modules, name)), i)
    }
  } finally {
    assert.equal(release().hits, included.length)
  }
  const changed = join(modules, included[0])
  delete require.cache[require.resolve(changed)]
  await writeFile(changed, 'module.exports = 42')
  assert.equal(require(changed), 42)
})
test('the Windows preload and ESM launcher share one hook across static imports and boot', async t => {
  const { root, modules } = await fixture(t)
  await writeStartupSources(modules)
  const require = createRequire(import.meta.url)
  const { primeStartupSources } = require('../src/runtime-startup-sources.mjs')
  const { claimStartupSources } = await import('../src/runtime-startup-sources.mjs')
  primeStartupSources(root)
  let release
  try {
    await import(pathToFileURL(join(modules, 'yaml/dist/entry.mjs')))
    release = claimStartupSources(root)
    require(join(modules, 'semver/index.js'))
  } finally {
    claimStartupSources()
    assert.equal(release().hits, 2)
  }
})

test('manifest transport serves only unchanged direct packages and ignores replaced parents or corrupt data', async t => {
  const { writeStartupManifests } = await import('../scripts/desktop-startup-manifests.mjs')
  const { installStartupManifests, MANIFEST_ARCHIVE } = await import('../src/runtime-startup-manifests.mjs')
  const { primeStartupSources, claimStartupSources } = await import('../src/runtime-startup-sources.mjs')
  const entries = [
    ['@deepseek-ai/one/package.json', '{"n":1}'],
    ['two/package.json', '{"n":2}'],
    ['three/package.json', '{"n":3}'],
    ['four/package.json', '{"n":4}'],
    ['four/node_modules/nested/package.json', '{"n":5}'],
    ['stale/package.json', '{"n":6}'],
  ]
  const { root, modules } = await fixture(t, entries)
  const [first, second, third, fourth, nested, stale] = entries.map(([path]) => join(modules, path))
  await writeFile(stale, '{"n":7}')
  await writeStartupSources(modules)
  assert.equal((await writeStartupManifests(modules)).manifests, 4)
  await writeFile(third, '{"n":8}')
  const past = new Date('2000-01-01')
  await utimes(third, past, past)
  const outside = join(root, 'override')
  await rename(dirname(fourth), outside)
  await symlink(outside, dirname(fourth), process.platform === 'win32' ? 'junction' : 'dir')
  const archive = join(root, 'runtime-support', MANIFEST_ARCHIVE)
  primeStartupSources(root)
  const stop = installStartupManifests(root)
  try {
    assert.equal(readFileSync(first, 'utf8'), '{"n":1}')
    assert.equal(readFileSync(second, 'utf8'), '{"n":2}')
    assert.equal(stop.archived, 2)
    assert.equal(readFileSync(third, 'utf8'), '{"n":8}')
    assert.equal(readFileSync(fourth, 'utf8'), '{"n":4}')
    assert.equal(readFileSync(nested, 'utf8'), '{"n":5}')
    assert.equal(readFileSync(stale, 'utf8'), '{"n":7}')
    assert.equal(stop.archived, 2)
    await writeFile(first, '{"n":9}')
    await utimes(first, past, past)
    assert.equal(readFileSync(first, 'utf8'), '{"n":9}')
    assert.equal(readFileSync(first, 'utf8'), '{"n":9}')
  } finally {
    stop()
    claimStartupSources()
  }
  for (const invalid of [Buffer.from('not gzip'), gzipSync(Buffer.alloc(12)), gzipSync(Buffer.alloc(4 * 1024 * 1024 + 1))]) {
    await writeFile(archive, invalid)
    const restore = installStartupManifests(root)
    try {
      assert.equal(readFileSync(second, 'utf8'), '{"n":2}')
      assert.equal(restore.archived, 0)
    } finally {
      restore()
    }
  }
})
