import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, posix } from 'node:path'
import test from 'node:test'
import { parse, stringify } from 'yaml'
import { desktopDistributionLayout } from '../src/desktop-distribution-layout.mjs'
import { verifyDistributionArtifacts } from '../scripts/verify-distribution-artifacts.mjs'
import { resolvePlatformDownloads } from '../../../website/release-stats.mjs'

const version = '5.3.0-rc.1'
const digest = (bytes, algorithm = 'sha512', encoding = 'base64') => createHash(algorithm).update(bytes).digest(encoding)

async function fixture(t, platform) {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-distribution-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const names = platform === 'linux'
    ? [`DeepSeek-Harness-Desktop-${version}-amd64.deb`]
    : [`DeepSeek-Harness-Desktop-${version}-arm64.dmg`, `DeepSeek-Harness-Desktop-${version}-arm64.zip`]
  const payloads = names.map(name => Buffer.from(`fixture ${name}`))
  for (const [index, name] of names.entries()) await writeFile(join(directory, name), payloads[index])
  const metadata = { version, files: names.map((url, index) => ({ url, size: payloads[index].length, sha512: digest(payloads[index]) })) }
  const update = platform === 'linux' ? names[0] : names[1]
  metadata.path = update
  metadata.sha512 = digest(payloads[names.indexOf(update)])
  const metadataFile = join(directory, `beta-${platform === 'linux' ? 'linux' : 'mac'}.yml`)
  await writeFile(metadataFile, stringify(metadata))
  if (platform === 'linux') {
    await mkdir(join(directory, 'linux-unpacked', 'resources'), { recursive: true })
    await writeFile(join(directory, 'linux-unpacked', 'resources', 'package-type'), 'deb')
  }
  return { directory, names, payloads, metadata, metadataFile, platform, version, channel: 'beta' }
}

test('Linux distribution has exactly one user deb and matching updater selection and bytes', async t => {
  const state = await fixture(t, 'linux')
  const result = await verifyDistributionArtifacts(state)
  assert.equal(result.platform, 'linux')
  assert.deepEqual(result.files.map(row => [row.file, row.role]), [[state.names[0], 'user-installer']])
  assert.equal(result.files[0].sha256, digest(state.payloads[0], 'sha256', 'hex'))
  assert.equal(result.updaterFile, state.names[0])
})

test('macOS exposes only DMG as installer while the verified ZIP is an internal updater payload', async t => {
  const state = await fixture(t, 'darwin')
  const result = await verifyDistributionArtifacts(state)
  assert.deepEqual(result.files.map(row => [row.file, row.role]), [[state.names[0], 'user-installer'], [state.names[1], 'internal-updater']])
  assert.equal(result.updaterFile, state.names[1])
})

test('native distribution accepts Stable and latest for the same updater file', async t => {
  const state = await fixture(t, 'linux')
  await writeFile(join(state.directory, 'latest-linux.yml'), stringify(state.metadata))
  const stable = await verifyDistributionArtifacts({ ...state, channel: 'stable' })
  const latest = await verifyDistributionArtifacts({ ...state, channel: 'latest' })
  assert.equal(stable.metadataFile, 'latest-linux.yml')
  assert.deepEqual(latest, stable)
})

for (const mutation of ['duplicate-user-installer', 'stale-archive', 'wrong-package-type', 'wrong-version', 'wrong-hash', 'duplicate-metadata', 'wrong-update-path']) {
  test(`distribution verification rejects ${mutation}`, async t => {
    const state = await fixture(t, 'linux')
    if (mutation === 'duplicate-user-installer') await writeFile(join(state.directory, `DeepSeek-Harness-Desktop-${version}-x86_64.AppImage`), 'obsolete archive')
    if (mutation === 'stale-archive') await writeFile(join(state.directory, 'DeepSeek-Harness-Desktop-5.2.0-amd64.deb'), 'older archive')
    if (mutation === 'wrong-package-type') await writeFile(join(state.directory, 'linux-unpacked', 'resources', 'package-type'), 'AppImage')
    if (mutation === 'wrong-version') state.metadata.version = '5.2.0'
    if (mutation === 'wrong-hash') await writeFile(join(state.directory, state.names[0]), 'tampered')
    if (mutation === 'duplicate-metadata') state.metadata.files.push(state.metadata.files[0])
    if (mutation === 'wrong-update-path') state.metadata.path = 'other.deb'
    await writeFile(state.metadataFile, stringify(state.metadata))
    await assert.rejects(verifyDistributionArtifacts(state), /installer|package-type|version|checksum|size|duplicate|update path/u)
  })
}

test('missing macOS updater ZIP does not pass as a complete single-installer distribution', async t => {
  const state = await fixture(t, 'darwin')
  await rm(join(state.directory, state.names[1]))
  await assert.rejects(verifyDistributionArtifacts(state), /missing|ENOENT|archive/u)
})

test('the release layout matches native artifact names and exposes only user installers to the website', async () => {
  const config = parse(await readFile(new URL('../electron-builder.yml', import.meta.url), 'utf8'))
  const layout = desktopDistributionLayout('6.0.0')
  const expand = (template, arch, ext) => template.replaceAll('${version}', '6.0.0').replaceAll('${arch}', arch).replaceAll('${ext}', ext)
  assert.equal(layout.win32.installer, expand(config.nsis.artifactName, 'x64', 'exe'))
  assert.equal(layout.darwin.installer, expand(config.dmg.artifactName, 'arm64', 'dmg'))
  assert.equal(layout.darwin.updater, expand(config.mac.artifactName, 'arm64', 'zip'))
  assert.equal(layout.linux.installer, expand(config.deb.artifactName, 'x64', 'deb'))
  assert.equal(layout.linux.legacyInstaller, expand(config.appImage.artifactName, 'x64', 'AppImage'))
  assert.equal(layout.win32.updater, layout.win32.installer)
  assert.ok(posix.matchesGlob(desktopDistributionLayout('5.3.5').win32.installer, layout.win32.diagnosticInstallerGlob))
  assert.equal(layout.linux.updater, layout.linux.installer)
  const href = name => 'https://example.test/' + name
  const assets = [layout.win32.installer, layout.darwin.updater, layout.darwin.installer,
    layout.linux.legacyInstaller, layout.linux.installer].map(name => ({ name, browser_download_url: href(name) }))
  const release = { tag_name: 'desktop-v6.0.0', html_url: 'https://example.test/release', assets }
  assert.deepEqual(resolvePlatformDownloads(release), {
    'windows-x64': href(layout.win32.installer), 'macos-arm64': href(layout.darwin.installer), 'linux-x64': href(layout.linux.installer),
  })
  assert.equal(resolvePlatformDownloads({ ...release, assets: assets.filter(asset => asset.name !== layout.linux.installer) })['linux-x64'],
    href(layout.linux.legacyInstaller))
})

test('each native upload includes the configured public assets and their receipts', async () => {
  const { jobs } = parse(await readFile(new URL('../../../.github/workflows/desktop-three-platform-release.yml', import.meta.url), 'utf8'))
  assert.equal(jobs.metadata.outputs.assets, '${{ steps.meta.outputs.assets }}')
  const layout = desktopDistributionLayout('6.0.0')
  const { win32, darwin, linux } = layout
  const filesByJob = {
    windows: [win32.installer, win32.blockmap, 'latest.yml', 'SHA256SUMS.txt', 'release-manifest.json'],
    macos: [darwin.installer, darwin.updater, darwin.receipt, 'SHA256SUMS-macos.txt'],
    linux: [linux.installer, linux.receipt, 'SHA256SUMS-linux.txt'],
  }
  for (const [job, files] of Object.entries(filesByJob)) {
    const upload = jobs[job].steps.find(step => step.uses === 'actions/upload-artifact@v4')
    assert.ok(upload, `${job} must upload native artifacts`)
    const expectedPlatform = { windows: 'win32', macos: 'darwin', linux: 'linux' }[job]
    assert.ok([jobs[job].needs].flat().includes('metadata'))
    const published = upload.with.path.trim().split(/\r?\n/u).map(path => {
      const basename = posix.basename(path)
      if (!basename.startsWith('${{')) return basename
      const match = /^\$\{\{ fromJSON\(needs\.metadata\.outputs\.assets\)\.(win32|darwin|linux)\.(installer|blockmap|updater|receipt) \}\}$/u.exec(basename)
      assert.ok(match, 'Upload uses canonical release metadata: ' + path)
      assert.equal(match[1], expectedPlatform)
      return layout[match[1]][match[2]]
    })
    assert.deepEqual(published.sort(), files.sort(), `${job} must upload exactly the intended files`)
  }
})

test('Preview build and acceptance share the emitted native asset names', async () => {
  const read = async name => parse(await readFile(new URL('../../../.github/workflows/' + name, import.meta.url), 'utf8'))
  for (const [name, pack, checksumName] of [
    ['macos-preview.yml', 'mac', 'Write macOS checksums'],
    ['linux-preview.yml', 'linux', 'Validate Linux archives and write checksums'],
  ]) {
    const { jobs } = await read(name)
    const { steps } = jobs.build
    const metadata = steps.findIndex(step => step.id === 'assets')
    const packaging = steps.findIndex(step => step.run?.endsWith('pack:' + pack))
    assert.ok(metadata >= 0 && metadata < packaging)
    assert.equal(steps[metadata].run, 'node scripts/desktop-release-metadata.mjs --assets')
    const checksums = steps.find(step => step.name === checksumName)
    const uploads = steps.filter(step => step.uses === 'actions/upload-artifact@v4').map(step => step.with.path)
    const paths = uploads.join('\n').trim().split(/\r?\n/u).map(path => posix.basename(path))
    if (pack === 'mac') {
      const dmg = '${{ fromJSON(steps.assets.outputs.assets).darwin.installer }}'
      const zip = '${{ fromJSON(steps.assets.outputs.assets).darwin.updater }}'
      assert.deepEqual(checksums.env, { DSH_MACOS_DMG: dmg, DSH_MACOS_ZIP: zip })
      assert.equal(uploads[0].trim(), 'apps/dsh-desktop/dist/' + dmg)
      assert.ok(paths.includes(zip))
      assert.ok(paths.includes('${{ fromJSON(steps.assets.outputs.assets).darwin.receipt }}'))
    } else {
      const deb = '${{ fromJSON(steps.assets.outputs.assets).linux.installer }}'
      assert.equal(checksums.env.DSH_LINUX_DEB, deb)
      assert.ok(paths.includes(deb))
      assert.ok(paths.includes('${{ fromJSON(steps.assets.outputs.assets).linux.receipt }}'))
      assert.equal(jobs.build.outputs.assets, '${{ steps.assets.outputs.assets }}')
      const installed = jobs['validate-ubuntu24']
      assert.equal(installed.needs, 'build')
      assert.equal(installed.env.DSH_LINUX_DEB, '${{ fromJSON(needs.build.outputs.assets).linux.installer }}')
      assert.equal(installed.env.DSH_LINUX_RECEIPT, '${{ fromJSON(needs.build.outputs.assets).linux.receipt }}')
    }
    assert.ok(paths.every(path => !path.includes('*')), 'Preview uploads must use exact filenames')
  }
})
