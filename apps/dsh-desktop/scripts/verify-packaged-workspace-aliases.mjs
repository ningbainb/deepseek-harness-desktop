import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile, readdir } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join, relative } from 'node:path'
import { pathToFileURL } from 'node:url'
import { desktopPackageAliases } from '../src/desktop-package-identity.mjs'
import { installPackagedWorkspaceResolution } from '../src/packaged-workspace-resolution.mjs'
import { isWorkspaceNotice } from './packaged-workspace-aliases.mjs'

const require = createRequire(import.meta.url)
const asar = createRequire(require.resolve('electron-builder/package.json'))('@electron/asar')

/** Verify the archive header and material bytes before applying the same resolver as the real Host. */
export async function verifyPackagedWorkspaceAliases(resources) {
  const packed = join(resources, 'app.asar')
  const image = join(resources, 'app.asar.unpacked')
  const modules = join(image, 'node_modules')
  const resolve = createRequire(join(image, 'package.json')).resolve
  const paths = []
  async function checkOriginal(name, target, source) {
    const file = join(modules, name, target)
    const bytes = await readFile(file)
    const entry = asar.statFile(packed, relative(image, file))
    assert.equal(entry.unpacked, true, file)
    assert.equal(entry.size, bytes.length, file)
    assert.equal(entry.integrity.hash, createHash('sha256').update(bytes).digest('hex'), file)
    assert.deepEqual(bytes, source, file)
  }
  for (const [old, current] of Object.entries(desktopPackageAliases)) {
    const sourceRoot = dirname(require.resolve(current + '/package.json'))
    const manifest = JSON.parse(await readFile(join(modules, current, 'package.json'), 'utf8'))
    const sourceManifest = JSON.parse(await readFile(join(sourceRoot, 'package.json'), 'utf8'))
    assert.deepEqual(manifest.exports, sourceManifest.exports)
    assert.equal(manifest.main, sourceManifest.main)
    if (manifest.main) await checkOriginal(current, manifest.main, await readFile(join(sourceRoot, manifest.main)))
    for (const name of (await readdir(sourceRoot)).filter(isWorkspaceNotice)) {
      const source = await readFile(join(sourceRoot, name))
      for (const id of [old, current]) await checkOriginal(id, name, source)
    }
    const descriptors = Object.entries(manifest.exports).filter(([key]) => !key.includes('*'))
    for (const [key, exportEntry] of descriptors) {
      const suffix = key.slice(1)
      const target = typeof exportEntry === 'string' ? exportEntry : exportEntry.default
      await checkOriginal(current, target, await readFile(join(sourceRoot, target)))
      const file = resolve(old + suffix)
      const bytes = await readFile(file)
      const entry = asar.statFile(packed, relative(image, file))
      assert.equal(entry.unpacked, true, 'Alias must be material in ASAR: ' + old + suffix)
      assert.equal(entry.size, bytes.length, 'Alias size changed after archiving: ' + old + suffix)
      assert.equal(createHash('sha256').update(bytes).digest('hex'), entry.integrity.hash, 'Alias checksum: ' + old + suffix)
      if (suffix === '/client' || suffix === '/package.json') {
        assert.deepEqual(bytes, await readFile(resolve(current + suffix)), 'Raw resource differs: ' + old + suffix)
      } else if (/\.[cm]?js$/.test(target)) {
        assert.match(bytes.toString('utf8'), /^(export \* from|module\.exports = require\()/, 'Expected a Host forwarder: ' + old + suffix)
      }
      paths.push([old + suffix, current + suffix])
    }
    if (manifest.dsh?.bundle?.patch) {
      const patch = manifest.dsh.bundle.patch
      const file = join(modules, old, patch)
      const bytes = await readFile(file)
      const entry = asar.statFile(packed, relative(image, file))
      assert.equal(entry.integrity.hash, createHash('sha256').update(bytes).digest('hex'))
      assert.deepEqual(bytes, await readFile(join(modules, current, patch)))
    }
  }
  const hooks = installPackagedWorkspaceResolution(modules, desktopPackageAliases)
  try {
    for (const [old, current] of paths) {
      assert.equal(resolve(old), resolve(current), 'Packaged resolver mismatch: ' + old)
    }
    // Execute an actual public Host module from this artifact without starting an Agent or opening an app.
    const sample = '@ningbainb/dsh-desktop-compat/workspace-file-open-policy'
    const old = sample.replace('@ningbainb/', '@linxin666/')
    const oldUrl = pathToFileURL(join(dirname(resolve(sample)), '../../../@linxin666/dsh-desktop-compat/lib/workspace-file-open-policy.js'))
    assert.equal(await import(oldUrl.href), await import(pathToFileURL(resolve(sample)).href))
    assert.equal(createRequire(join(image, 'package.json'))(old), createRequire(join(image, 'package.json'))(sample))
  } finally { hooks.deregister() }
  return paths.length
}
