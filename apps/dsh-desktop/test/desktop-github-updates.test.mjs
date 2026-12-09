import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import electronUpdater from 'electron-updater'
import { updaterMetadataFileFor } from '../src/release-channel-contract.mjs'
import { DESKTOP_UPDATE_PROVIDER } from '../src/release-downloads.mjs'

const stableTag = 'desktop-v6.0.1'
const betaTag = 'desktop-beta-v6.2.0-preview.2'
const olderBetaTag = 'desktop-beta-v6.1.0-rc.1'
const atomPath = '/ningbainb/deepseek-harness-desktop/releases.atom'
const latestPath = '/ningbainb/deepseek-harness-desktop/releases/latest'
const setupFor = version => `DeepSeek-Harness-Desktop-Setup-${version}-x64.exe`
const feed = `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom">
  ${[stableTag, olderBetaTag, 'v99.0.0', betaTag].map(tag => `<entry>
    <title>${tag}</title><link href="https://github.com/ningbainb/deepseek-harness-desktop/releases/tag/${tag}"/>
    <content>Release notes for ${tag}</content>
  </entry>`).join('')}
</feed>`

function metadata(version) {
  return JSON.stringify({ version, files: [{ url: setupFor(version), sha512: 'fixture-checksum' }] })
}

function metadataPath(tag, channel) {
  return `/ningbainb/deepseek-harness-desktop/releases/download/${tag}/${updaterMetadataFileFor(channel, process.platform)}`
}

async function fixture(context, extraResponses = {}) {
  const { configureDesktopReleaseProvider } = await import('../src/desktop-github-updates.mjs')
  const root = await mkdtemp(join(tmpdir(), 'dsh-beta-provider-'))
  context.after(() => rm(root, { recursive: true, force: true }))
  const updater = new electronUpdater.NsisUpdater(undefined, {
    version: '6.0.0', name: 'Fixture', userDataPath: root, whenReady: async () => {},
  })
  updater.logger = null
  const requests = []
  const cancellations = new Map()
  const responses = {
    '/ningbainb/deepseek-harness-desktop/releases.atom': feed,
    '/ningbainb/deepseek-harness-desktop/releases/latest': JSON.stringify({ tag_name: stableTag }),
    [metadataPath(stableTag, 'stable')]: metadata('6.0.1'),
    [metadataPath(betaTag, 'beta')]: metadata('6.2.0-preview.2'),
    ...extraResponses,
  }
  updater.httpExecutor = { async request(options, cancellation) {
    requests.push(options.path)
    cancellations.set(options.path, cancellation)
    assert.equal(options.hostname, 'github.com')
    assert.ok(Object.hasOwn(responses, options.path), `unexpected request ${options.path}`)
    const body = responses[options.path]
    if (body instanceof Error) throw body
    return body
  } }
  configureDesktopReleaseProvider(updater, DESKTOP_UPDATE_PROVIDER)
  return { updater, requests, cancellations }
}

test('an opted-in updater discovers the highest project Beta version and resolves its original tag assets', async t => {
  const { updater, requests } = await fixture(t)
  updater.channel = 'beta'
  updater.allowPrerelease = true
  const { info, provider } = await updater.getUpdateInfoAndProvider()
  assert.equal(info.version, '6.2.0-preview.2')
  assert.equal(info.tag, betaTag)
  assert.equal(info.releaseName, betaTag)
  assert.equal(info.releaseNotes, `Release notes for ${betaTag}`)
  assert.deepEqual(requests, ['/ningbainb/deepseek-harness-desktop/releases.atom',
    '/ningbainb/deepseek-harness-desktop/releases/latest', metadataPath(betaTag, 'beta')])
  const [installer] = provider.resolveFiles(info)
  assert.equal(installer.url.href, `https://github.com/ningbainb/deepseek-harness-desktop/releases/download/${betaTag}/${setupFor(info.version)}`)
  assert.equal(installer.info.sha512, 'fixture-checksum')
})

test('a missing Beta asset falls back to canonical latest even with an older Stable tag in Atom', async t => {
  const missing = Object.assign(new Error('fixture platform metadata missing'), { statusCode: 404 })
  const latestTag = 'desktop-v6.1.1'
  const { updater, requests } = await fixture(t, {
    [metadataPath(betaTag, 'beta')]: missing,
    '/ningbainb/deepseek-harness-desktop/releases/latest': JSON.stringify({ tag_name: latestTag }),
    [metadataPath(latestTag, 'stable')]: metadata('6.1.1'),
  })
  updater.channel = 'beta'
  updater.allowPrerelease = true
  assert.equal((await updater.getUpdateInfoAndProvider()).info.tag, latestTag)
  assert.deepEqual(requests, ['/ningbainb/deepseek-harness-desktop/releases.atom',
    '/ningbainb/deepseek-harness-desktop/releases/latest', metadataPath(betaTag, 'beta'), metadataPath(latestTag, 'stable')])
  requests.length = 0
  updater.channel = 'latest'
  updater.allowPrerelease = false
  assert.equal((await updater.getUpdateInfoAndProvider()).info.tag, latestTag)
  assert.deepEqual(requests, ['/ningbainb/deepseek-harness-desktop/releases.atom',
    '/ningbainb/deepseek-harness-desktop/releases/latest', metadataPath(latestTag, 'stable')])
})

test('Beta discovery rejects metadata whose version differs from the selected release tag', async t => {
  const { updater } = await fixture(t, { [metadataPath(betaTag, 'beta')]: metadata('6.8.0-beta.1') })
  updater.channel = 'beta'
  updater.allowPrerelease = true
  await assert.rejects(updater.getUpdateInfoAndProvider(), { code: 'ERR_UPDATER_INVALID_UPDATE_INFO' })
})

for (const allowPrerelease of [false, true]) {
  test(`an unavailable Atom feed cannot block Stable discovery (allowPrerelease=${allowPrerelease})`, async t => {
    const { updater, requests } = await fixture(t, {
      [atomPath]: Object.assign(new Error('fixture Atom rate limit'), { statusCode: 429 }),
    })
    updater.channel = allowPrerelease ? 'beta' : 'latest'
    updater.allowPrerelease = allowPrerelease
    assert.equal((await updater.getUpdateInfoAndProvider()).info.tag, stableTag)
    assert.ok(requests.includes(latestPath))
    assert.ok(requests.includes(metadataPath(stableTag, 'stable')))
  })
}

test('a stalled Atom request is cancelled while the canonical Stable release remains usable', async t => {
  const { updater, cancellations } = await fixture(t, { [atomPath]: new Promise(() => {}) })
  updater.channel = 'latest'
  updater.allowPrerelease = false
  const fixtureTimer = new AbortController()
  t.after(() => fixtureTimer.abort())
  const result = await Promise.race([updater.getUpdateInfoAndProvider(), delay(5_000, undefined, { signal: fixtureTimer.signal })])
  assert.equal(result?.info.tag, stableTag)
  assert.equal(cancellations.get(atomPath)?.cancelled, true)
})

test('Stable discovery ignores a canonical non-Desktop release and uses the published Desktop tag', async t => {
  const { updater, requests } = await fixture(t, { [latestPath]: JSON.stringify({ tag_name: 'v99.0.0' }) })
  updater.channel = 'latest'
  updater.allowPrerelease = false
  assert.equal((await updater.getUpdateInfoAndProvider()).info.tag, stableTag)
  assert.deepEqual(requests.filter(path => path.includes('/download/')), [metadataPath(stableTag, 'stable')])
})

test('Stable discovery loads the canonical v7.0.0 assets', async t => {
  const tag = 'v7.0.0'
  const { updater, requests } = await fixture(t, {
    [latestPath]: JSON.stringify({ tag_name: tag }),
    [metadataPath(tag, 'stable')]: metadata('7.0.0'),
  })
  updater.channel = 'latest'
  updater.allowPrerelease = false
  const { info, provider } = await updater.getUpdateInfoAndProvider()
  assert.equal(info.tag, tag)
  assert.equal(info.version, '7.0.0')
  assert.equal(provider.resolveFiles(info)[0].url.pathname, metadataPath(tag, 'stable').replace(/[^/]+$/u, setupFor('7.0.0')))
  assert.deepEqual(requests.filter(path => path.includes('/download/')), [metadataPath(tag, 'stable')])
})

test('Stable discovery rejects metadata whose version differs from the selected release tag', async t => {
  const { updater } = await fixture(t, { [metadataPath(stableTag, 'stable')]: metadata('6.8.0') })
  updater.channel = 'latest'
  updater.allowPrerelease = false
  await assert.rejects(updater.getUpdateInfoAndProvider(), { code: 'ERR_UPDATER_INVALID_UPDATE_INFO' })
})

test('an opted-in updater can find Stable when recent Atom entries are only plugin tags', async t => {
  const { updater, requests } = await fixture(t, {
    '/ningbainb/deepseek-harness-desktop/releases.atom':
      '<feed><entry><link href="https://github.com/ningbainb/deepseek-harness-desktop/releases/tag/v99.0.0"/></entry></feed>',
  })
  updater.channel = 'beta'
  updater.allowPrerelease = true
  assert.equal((await updater.getUpdateInfoAndProvider()).info.tag, stableTag)
  assert.deepEqual(requests, ['/ningbainb/deepseek-harness-desktop/releases.atom',
    '/ningbainb/deepseek-harness-desktop/releases/latest', metadataPath(stableTag, 'stable')])
})

test('a failed supplemental Stable lookup does not hide an available Beta release', async t => {
  const { updater, requests } = await fixture(t, {
    '/ningbainb/deepseek-harness-desktop/releases.atom':
      `<feed><entry><link href="https://github.com/ningbainb/deepseek-harness-desktop/releases/tag/${betaTag}"/></entry></feed>`,
    '/ningbainb/deepseek-harness-desktop/releases/latest': Object.assign(new Error('fixture rate limit'), { statusCode: 429 }),
  })
  updater.channel = 'beta'
  updater.allowPrerelease = true
  assert.equal((await updater.getUpdateInfoAndProvider()).info.tag, betaTag)
  assert.deepEqual(requests, ['/ningbainb/deepseek-harness-desktop/releases.atom',
    '/ningbainb/deepseek-harness-desktop/releases/latest', metadataPath(betaTag, 'beta')])
})

test('a stalled supplemental Stable lookup times out while Beta remains available', async t => {
  const latestPath = '/ningbainb/deepseek-harness-desktop/releases/latest'
  const { updater, cancellations } = await fixture(t, { [latestPath]: new Promise(() => {}) })
  updater.channel = 'beta'
  updater.allowPrerelease = true
  const fixtureTimer = new AbortController()
  t.after(() => fixtureTimer.abort())
  const result = await Promise.race([updater.getUpdateInfoAndProvider(), delay(5_000, undefined, { signal: fixtureTimer.signal })])
  assert.equal(result?.info.tag, betaTag)
  assert.equal(cancellations.get(latestPath)?.cancelled, true)
})
