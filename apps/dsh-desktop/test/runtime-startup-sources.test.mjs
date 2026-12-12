import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdtemp, mkdir, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { gzipSync } from 'node:zlib'
import { writeStartupSources } from '../scripts/desktop-startup-sources.mjs'
import { installStartupSources, sourceDigest, STARTUP_ARCHIVE } from '../src/runtime-startup-sources.mjs'

async function fixture(t) {
  const base = await mkdtemp(join(tmpdir(), 'desktop-source-test-'))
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
