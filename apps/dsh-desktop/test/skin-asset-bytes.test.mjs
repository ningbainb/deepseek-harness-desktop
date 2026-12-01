import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import afterPack from '../scripts/after-pack.cjs'
import { canonicalizeSourceSkinAssets } from '../scripts/prepare-source-skins.mjs'

const packageManifest = JSON.stringify({ version: '0.4.4', files: ['lib'] })

async function fixture(context, entries) {
  const root = await mkdtemp(join(tmpdir(), 'dsh-skin-bytes-'))
  context.after(() => rm(root, { recursive: true, force: true }))
  const assetsRoot = join(root, 'assets')
  const manifestPath = join(root, 'manifest.json')
  const packageRoot = join(root, '@linxin666', 'dsh-client-ui-skin-center')
  await mkdir(packageRoot, { recursive: true })
  await writeFile(join(packageRoot, 'package.json'), packageManifest)
  const files = []
  await mkdir(assetsRoot)
  for (const entry of entries) {
    const skin = entry.skin ?? 'fixture'
    await mkdir(join(assetsRoot, skin), { recursive: true })
    files.push({ path: `${skin}/${entry.name}`, sha256: createHash('sha256').update(entry.expected).digest('hex') })
    await writeFile(join(assetsRoot, skin, entry.name), entry.actual)
  }
  await writeFile(manifestPath, JSON.stringify({ files }))
  return { root, assetsRoot, manifestPath, packageRoot }
}

test('source skin preparation restores only the exact pinned newline bytes', async context => {
  const options = await fixture(context, [
    { name: 'skin.css', expected: 'first\nsecond', actual: 'first\r\nsecond\n' },
    { name: 'icon.png', expected: Buffer.from([0, 255, 24]), actual: Buffer.from([0, 255, 24]) },
  ])
  assert.equal(await canonicalizeSourceSkinAssets(options), 1)
  assert.equal(await readFile(join(options.assetsRoot, 'fixture/skin.css'), 'utf8'), 'first\nsecond')
  assert.deepEqual(await readFile(join(options.assetsRoot, 'fixture/icon.png')), Buffer.from([0, 255, 24]))
  assert.equal(await canonicalizeSourceSkinAssets(options), 0)
})

test('source skin preparation rejects real content drift without changing other assets', async context => {
  const options = await fixture(context, [
    { name: 'skin.css', expected: 'first\nsecond', actual: 'first\r\nsecond' },
    { name: 'hooks.mjs', expected: 'original', actual: 'tampered' },
  ])
  await assert.rejects(canonicalizeSourceSkinAssets(options), /hash mismatch: fixture\/hooks.mjs/u)
  assert.equal(await readFile(join(options.assetsRoot, 'fixture/skin.css'), 'utf8'), 'first\r\nsecond')
  assert.equal(await readFile(join(options.assetsRoot, 'fixture/hooks.mjs'), 'utf8'), 'tampered')
})

test('source preparation and packaged restore reject manifest path traversal', async context => {
  const options = await fixture(context, [])
  await writeFile(options.manifestPath, JSON.stringify({ files: [{ path: 'fixture/../../escape', sha256: 'irrelevant' }] }))
  await assert.rejects(canonicalizeSourceSkinAssets(options), /asset path is invalid/u)
  await assert.rejects(afterPack.restoreBundledSkinAssets(options.root, options), /asset path is invalid/u)
})

test('packaged restore checks every pinned digest before copying the first skin', async context => {
  const options = await fixture(context, [
    { skin: 'alpha', name: 'skin.css', expected: 'alpha', actual: 'alpha' },
    { name: 'skin.css', expected: 'one\ntwo', actual: 'one\r\ntwo\r\n' },
  ])
  const { packageRoot } = options
  await assert.rejects(afterPack.restoreBundledSkinAssets(options.root, options), /hash mismatch: fixture\/skin\.css/u)
  assert.deepEqual(await readdir(packageRoot), ['package.json'])
  assert.equal(await readFile(join(packageRoot, 'package.json'), 'utf8'), packageManifest)
  assert.equal(await readFile(join(options.assetsRoot, 'fixture', 'skin.css'), 'utf8'), 'one\r\ntwo\r\n')

  assert.equal(await canonicalizeSourceSkinAssets(options), 1)
  assert.deepEqual(await afterPack.restoreBundledSkinAssets(options.root, options), ['alpha', 'fixture'])
  assert.equal(await readFile(join(packageRoot, 'skins', 'fixture', 'skin.css'), 'utf8'), 'one\ntwo')
})

test('packaged restore preflights refresh history and the complete source inventory', async context => {
  const options = await fixture(context, [{ name: 'skin.css', expected: 'pinned', actual: 'pinned' }])
  const manifest = JSON.parse(await readFile(options.manifestPath, 'utf8'))
  manifest.files[0].previousSha256 = manifest.files[0].sha256
  await writeFile(options.manifestPath, JSON.stringify(manifest))
  await assert.rejects(afterPack.restoreBundledSkinAssets(options.root, options), /refresh audit is invalid/u)
  assert.deepEqual(await readdir(options.packageRoot), ['package.json'])

  delete manifest.files[0].previousSha256
  await writeFile(options.manifestPath, JSON.stringify(manifest))
  await writeFile(join(options.assetsRoot, 'fixture', 'unlisted.css'), 'unlisted')
  await assert.rejects(afterPack.restoreBundledSkinAssets(options.root, options), /inventory differs/u)
  assert.deepEqual(await readdir(options.packageRoot), ['package.json'])
  assert.equal(await readFile(join(options.packageRoot, 'package.json'), 'utf8'), packageManifest)
})
