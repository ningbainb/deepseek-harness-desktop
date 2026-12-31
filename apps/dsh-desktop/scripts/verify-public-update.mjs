/** Run only on a fresh Windows runner. Keep multi-GB release downloads off the maintainer's network. */
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { copyFile, mkdir, mkdtemp, readFile, readdir, rename } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { promisify } from 'node:util'
import { _electron as electron } from 'playwright'
import { parse } from 'yaml'
import { targetVolumeUpdaterCache } from '../src/updater.mjs'
import { desktopDistributionLayout } from '../src/desktop-distribution-layout.mjs'
import { DESKTOP_GITHUB_ASSET_BASE, DESKTOP_RELEASE_MIRROR } from '../src/release-downloads.mjs'
import { readReleaseFileDigests } from '../src/release-file-digests.mjs'
import { closeIsolatedElectron } from './electron-cleanup-fixture.mjs'
import { waitForInstalledUpdate } from './installed-update-download-fixture.mjs'
import { assertDisposableInstallerRunner, previousInstallerVersion, verifyPreviousInstallerChecksum } from './verify-release-installer.mjs'

async function download(url, range) {
  const headers = { 'accept-encoding': 'identity' }
  if (range) headers.range = 'bytes=0-65535'
  const response = await fetch(url, { headers, signal: AbortSignal.timeout(600_000) })
  assert.equal(response.status, range ? 206 : 200, url + ' HTTP ' + response.status)
  return response
}

async function hashBody(response, asset) {
  const hash = createHash('sha256')
  let size = 0
  for await (const bytes of response.body) {
    size += bytes.length
    assert.ok(size <= asset.size, asset.name)
    hash.update(bytes)
  }
  assert.equal(size, asset.size)
  assert.equal('sha256:' + hash.digest('hex'), asset.digest, asset.name)
}

export async function checkPublicAssets(release, version, get = download) {
  const tag = 'desktop-v' + version
  assert.equal(release.tag_name, tag)
  assert.equal(release.draft, false)
  assert.equal(release.prerelease, false)
  const { win32, darwin, linux } = desktopDistributionLayout(version)
  const installers = [win32.installer, darwin.installer, darwin.updater, linux.installer]
  const names = [...installers, win32.blockmap, 'latest.yml', 'release-manifest.json',
    darwin.receipt, linux.receipt, 'SHA256SUMS.txt', 'SHA256SUMS-windows.txt', 'SHA256SUMS-macos.txt', 'SHA256SUMS-linux.txt']
  assert.deepEqual(release.assets.map(a => a.name).sort(), names.sort())
  const mirror = DESKTOP_RELEASE_MIRROR + tag + '/'
  const origin = DESKTOP_GITHUB_ASSET_BASE + tag + '/'
  const metadata = new Map()
  for (const asset of release.assets) {
    const { name, size, digest } = asset
    assert.ok(Number.isSafeInteger(size) && size > 0)
    assert.match(digest, /^sha256:[0-9a-f]{64}$/)
    const isText = /\.(?:yml|txt|json)$/.test(name)
    if (isText) assert.ok(size < 1_000_000)
    for (const base of [origin, mirror]) {
      const response = await get(base + name)
      if (isText && base === mirror) metadata.set(name, await response.clone().text())
      await hashBody(response, asset)
    }
    console.log('Verified origin and mirror', name, size, digest)
  }
  const feed = parse(metadata.get('latest.yml'))
  const manifest = JSON.parse(metadata.get('release-manifest.json'))
  assert.equal(manifest.version, version)
  assert.equal(manifest.channel, 'stable')
  assert.equal(feed.version, version)
  assert.equal(feed.path, win32.installer)
  const setup = feed.files.find(file => file.url === win32.installer)
  assert.equal(setup.sha512, feed.sha512)
  assert.equal(setup.size, release.assets.find(a => a.name === win32.installer).size)
  for (const filename of installers) {
    const digest = release.assets.find(a => a.name === filename).digest.slice(7)
    assert.ok(metadata.get('SHA256SUMS.txt').split(/\r?\n/).some(row => row.trim().split(/\s+\*?/).join(' ') === digest + ' ' + filename))
  }
  for (const file of manifest.files) {
    const asset = release.assets.find(a => a.name === file.file)
    assert.equal(asset.digest, 'sha256:' + file.sha256)
    assert.equal(asset.size, file.size)
  }
  const samples = []
  for (const base of [origin, mirror]) {
    const part = await get(base + setup.url, true)
    assert.equal(part.headers.get('content-range'), 'bytes 0-65535/' + setup.size)
    const bytes = Buffer.from(await part.arrayBuffer())
    assert.equal(bytes.length, 65536)
    samples.push(bytes)
  }
  assert.ok(samples[0].equals(samples[1]))
  return setup
}

async function exerciseClient({ executablePath, env, cache, previous, version, setup, scenario }) {
  const application = await electron.launch({ executablePath, env, cwd: dirname(executablePath), timeout: 150_000 })
  try {
    const actual = await application.evaluate(async ({ app, session }, { scenario, file }) => {
      await app.whenReady()
      const test = globalThis.publicUpdateTest = { interrupted: 0, mirrorResponses: 0, transfers: 0 }
      const partition = session.fromPartition('electron-updater', { cache: false })
      // Leave feed, metadata, probing and the built-in URL router untouched.
      // Make only the official installer unavailable in this isolated client.
      partition.webRequest.onBeforeSendHeaders({ urls: ['https://github.com/*', 'https://download.1521003.xyz/*'] }, (details, done) => {
        if (new URL(details.url).pathname.endsWith('/' + file)) test.transfers++
        done({ requestHeaders: details.requestHeaders })
      })
      if (scenario === 'cold') partition.webRequest.onHeadersReceived({ urls: ['https://github.com/*'] }, (details, done) => {
        if (!new URL(details.url).pathname.endsWith('/' + file)) return done({})
        test.interrupted++
        done({ statusLine: 'HTTP/1.1 503 Service Unavailable', responseHeaders: { 'Content-Length': ['0'] } })
      })
      partition.webRequest.onCompleted({ urls: ['https://download.1521003.xyz/*'] }, details => {
        if (new URL(details.url).pathname.endsWith('/' + file) && [200, 206].includes(details.statusCode)) test.mirrorResponses++
      })
      return app.getVersion()
    }, { scenario, file: setup.url })
    assert.equal(actual, previous)
    const page = await application.firstWindow({ timeout: 120_000 })
    await page.waitForURL(/^dsh-runtime:\/\/app\//u, { timeout: 150_000 })
    const preferences = await page.evaluate(async () => ({
      channel: (await window.dshDesktop.getUpdateChannel()).channel,
      route: (await window.dshDesktop.getUpdateDownloadRoute()).route,
    }))
    assert.deepEqual(preferences, { channel: 'stable', route: 'auto' })
    await page.evaluate(async () => {
      const status = await window.dshDesktop.getUpdateStatus()
      if (!['checking', 'downloading', 'ready'].includes(status.phase)) await window.dshDesktop.checkForUpdates()
    })
    const state = await waitForInstalledUpdate(page, { timeoutMs: 480_000 })
    const observed = await application.evaluate(() => globalThis.publicUpdateTest)
    console.log('Installed update', JSON.stringify({ previous, scenario, ...preferences, ...observed,
      phase: state.phase, version: state.version, source: state.source }))
    assert.equal(state.phase, 'ready', state.message)
    assert.equal(state.version, version)
    if (scenario === 'cached') assert.equal(observed.transfers, 0)
    else assert.ok(observed.transfers > 0)
    if (scenario === 'cold') {
      assert.ok(observed.interrupted > 0 && observed.mirrorResponses > 0)
      assert.match(state.source, /download\.1521003\.xyz/)
    }
    const files = (await readdir(cache)).filter(name => name.endsWith('.exe'))
    assert.equal(files.length, 1)
    const digest = await readReleaseFileDigests(join(cache, files[0]), { includeSha512: true })
    assert.equal(digest.sha512, setup.sha512)
    console.log('Verified downloaded Setup SHA-512', digest.sha512)
    return join(cache, files[0])
  } finally {
    await closeIsolatedElectron(application)
  }
}

async function main() {
  assertDisposableInstallerRunner(process.platform, process.env)
  assert.equal(process.env.RUNNER_ENVIRONMENT, 'github-hosted')
  const temp = process.env.RUNNER_TEMP
  const previous = previousInstallerVersion(process.env)
  const { version } = JSON.parse(await readFile(new URL('../package.json', import.meta.url)))
  const release = JSON.parse(await readFile(join(temp, 'latest-release.json'), 'utf8'))
  const setup = await checkPublicAssets(release, version)
  const root = await mkdtemp(join(temp, 'pu-'))
  const folder = join(root, 'app')
  const previousBase = DESKTOP_GITHUB_ASSET_BASE + 'desktop-v' + previous + '/'
  const old = join(root, desktopDistributionLayout(previous).win32.installer)
  await pipeline((await download(previousBase + basename(old))).body, createWriteStream(old, { flags: 'wx' }))
  await verifyPreviousInstallerChecksum(old, await (await download(previousBase + 'SHA256SUMS.txt')).text())
  const env = { ...process.env, TEMP: root, TMP: root, DSH_DESKTOP_DISABLE_PROTOCOL_REGISTRATION: '1',
    DSH_HOME: join(root, 'home'), DSH_DESKTOP_USER_DATA: join(root, 'user-data'),
    DSH_DESKTOP_DISABLE_UPDATES: '0', DSH_TELEMETRY_DISABLED: '1' }
  await mkdir(env.DSH_DESKTOP_USER_DATA, { recursive: true })
  const install = setupPath => promisify(execFile)(setupPath, ['/S', '/D=' + folder],
    { env, windowsHide: true, timeout: 600_000 })
  await install(old)
  const config = parse(await readFile(join(folder, 'resources', 'app-update.yml'), 'utf8'))
  assert.equal(config.updaterCacheDirName, '@ningbainbdsh-desktop-updater')
  const base = await targetVolumeUpdaterCache(folder) ?? env.LOCALAPPDATA
  const cacheDir = join(base, config.updaterCacheDirName)
  const cache = join(cacheDir, 'pending')
  const cached = await readdir(cache).catch(error => {
    if (error.code !== 'ENOENT') throw error
    return []
  })
  assert.equal(cached.length, 0)
  const executablePath = join(folder, 'DeepSeek Harness Desktop.exe')
  const exercise = scenario => exerciseClient({ executablePath, env, cache, previous, version, setup, scenario })
  await mkdir(cacheDir, { recursive: true })
  const stash = await mkdtemp(join(cacheDir, 'qa-'))
  // A real Setup can seed a differential base next to the install directory.
  const seed = join(cacheDir, 'installer.exe')
  const existing = await readdir(cacheDir)
  if (existing.includes('installer.exe')) await rename(seed, join(stash, 'seed.exe'))
  if (existing.includes('current.blockmap')) await rename(join(cacheDir, 'current.blockmap'), join(stash, 'seed.blockmap'))
  await exercise('cold')
  await rename(cache, join(stash, 'cold'))
  await copyFile(old, seed)
  await exercise('warm')
  const verified = await exercise('cached')
  await install(verified)
  const upgraded = await electron.launch({
    executablePath, cwd: folder, env: { ...env, DSH_DESKTOP_DISABLE_UPDATES: '1' }, timeout: 150_000,
  })
  try {
    assert.equal(await upgraded.evaluate(({ app }) => app.getVersion()), version)
    const page = await upgraded.firstWindow({ timeout: 120_000 })
    await page.waitForURL(/^dsh-runtime:\/\/app\//u, { timeout: 150_000 })
    console.log('Installed and launched downloaded update', previous, version)
  } finally {
    await closeIsolatedElectron(upgraded)
  }
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) await main()
