import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { setImmediate as nextTurn, setTimeout as delay } from 'node:timers/promises'
import test from 'node:test'

import {
  DEFAULT_UPDATE_DOWNLOAD_ROUTE,
  DEFAULT_UPDATE_MIRRORS,
  UpdateDownloadRouter,
  assertUpdateDownloadRoute,
  detectChinaRegion,
  normalizeUpdateDownloadRoute,
  parseUpdateMirrors,
  probeUpdateSource,
  rankUpdateSources,
  rewriteGitHubReleaseUrl,
} from '../src/update-mirrors.mjs'

const OFFICIAL_ASSET = 'https://github.com/ningbainb/deepseek-harness-desktop/releases/download/v2.1.0/DeepSeek-Harness-Desktop-Setup-2.1.0-x64.exe'

test('mirror configuration includes default CDN route, stays HTTPS-only, and can be disabled', () => {
  assert.deepEqual(DEFAULT_UPDATE_MIRRORS, [{
    id: 'download.1521003.xyz',
    label: 'CDN 加速 download.1521003.xyz',
    prefix: 'https://download.1521003.xyz/releases/',
    mode: 'release-path',
  }])
  assert.deepEqual(parseUpdateMirrors(undefined), DEFAULT_UPDATE_MIRRORS)
  assert.deepEqual(parseUpdateMirrors(''), DEFAULT_UPDATE_MIRRORS)
  assert.deepEqual(parseUpdateMirrors('official'), [])
  assert.deepEqual(parseUpdateMirrors('off'), [])
  assert.deepEqual(parseUpdateMirrors('none'), [])
  assert.equal(
    rewriteGitHubReleaseUrl(
      'https://github.com/ningbainb/deepseek-harness-desktop/releases/download/desktop-v5.6.0/DeepSeek-Harness-Desktop-Setup-5.6.0-x64.exe',
      DEFAULT_UPDATE_MIRRORS[0],
    ).href,
    'https://download.1521003.xyz/releases/desktop-v5.6.0/DeepSeek-Harness-Desktop-Setup-5.6.0-x64.exe',
  )
  assert.deepEqual(
    parseUpdateMirrors('https://mirror.example/;http://unsafe.example/;https://user:secret@private.example/'),
    [{ id: 'mirror.example', label: '备用线路 mirror.example', prefix: 'https://mirror.example/' }],
  )
})

test('only public GitHub Release asset URLs are rewritten', () => {
  const mirror = { id: 'ghproxy', label: '国内镜像 ghproxy.net', prefix: 'https://ghproxy.net/' }
  assert.equal(
    rewriteGitHubReleaseUrl(OFFICIAL_ASSET, mirror).href,
    `https://ghproxy.net/${OFFICIAL_ASSET}`,
  )
  assert.equal(
    rewriteGitHubReleaseUrl('https://github.com/ningbainb/deepseek-harness-desktop/archive/main.zip', mirror).href,
    'https://github.com/ningbainb/deepseek-harness-desktop/archive/main.zip',
  )
  assert.equal(
    rewriteGitHubReleaseUrl('https://example.com/releases/download/v2.1.0/app.exe', mirror).href,
    'https://example.com/releases/download/v2.1.0/app.exe',
  )
})

test('the built-in release mirror is scoped to Desktop releases and the official URL is tried once', async () => {
  const otherProduct = 'https://github.com/example/another-app/releases/download/desktop-v6.0.0/another-setup.exe'
  const mirror = DEFAULT_UPDATE_MIRRORS[0]
  assert.equal(rewriteGitHubReleaseUrl(otherProduct, mirror).href, otherProduct)
  const requests = []
  const ranked = await rankUpdateSources({
    officialUrl: otherProduct, mirrors: [mirror], route: 'cdn',
    probe: async url => { requests.push(url); return { ok: true, elapsedMs: 10 } },
  })
  assert.deepEqual(ranked.map(source => source.id), ['github'])
  assert.deepEqual(requests, [otherProduct])
  const [custom] = parseUpdateMirrors('https://cdn.example/releases/')
  assert.equal(rewriteGitHubReleaseUrl(otherProduct, custom).href, 'https://cdn.example/releases/desktop-v6.0.0/another-setup.exe')
})

test('source probe reads only a bounded range and rejects HTML responses', async () => {
  const requests = []
  let cancelled = false
  const fetchFn = async (url, options) => {
    requests.push({ url, options })
    return {
      ok: true,
      status: 206,
      headers: { get: (name) => name === 'content-type' ? 'application/octet-stream' : null },
      body: {
        getReader: () => ({
          read: async () => ({ done: false, value: new Uint8Array(64 * 1024) }),
          cancel: async () => { cancelled = true },
        }),
      },
    }
  }
  const result = await probeUpdateSource(OFFICIAL_ASSET, { fetchFn, timeoutMs: 500 })
  assert.equal(result.ok, true)
  assert.equal(requests[0].options.headers.Range, 'bytes=0-65535')
  assert.equal(cancelled, true)

  const html = await probeUpdateSource(OFFICIAL_ASSET, {
    fetchFn: async () => ({
      ok: true,
      status: 200,
      headers: { get: () => 'text/html; charset=utf-8' },
      body: null,
    }),
  })
  assert.equal(html.ok, false)
})

test('an empty successful response does not put the CDN ahead of a readable GitHub asset', async () => {
  const [mirror] = parseUpdateMirrors('https://cdn.example/releases/')
  const ranked = await rankUpdateSources({
    officialUrl: OFFICIAL_ASSET,
    mirrors: [mirror],
    route: 'cdn',
    probe: async (url, source) => probeUpdateSource(url, {
      fetchFn: async () => new Response(
        source.id === 'github' ? new Uint8Array([1, 2, 3]) : new Uint8Array(),
        { status: 206 },
      ),
    }),
  })
  assert.deepEqual(ranked.map(source => [source.id, source.probe.ok]), [['github', true], ['cdn.example', false]])
})

test('the probe cancels a rejected response stream without trying to read its body', async () => {
  let cancels = 0
  let reads = 0
  const result = await probeUpdateSource(OFFICIAL_ASSET, {
    fetchFn: async () => ({
      ok: false, status: 429,
      body: { getReader: () => ({
        read: async () => { reads += 1; return { done: true } },
        cancel: async () => { cancels += 1 },
      }) },
    }),
  })
  assert.equal(result.ok, false)
  assert.match(result.error, /429/u)
  assert.equal(cancels, 1)
  assert.equal(reads, 0)
})

test('pending stream cancellation cannot hold up an already rejected probe', async () => {
  const cancellation = Promise.withResolvers()
  let outcome
  const probe = probeUpdateSource(OFFICIAL_ASSET, {
    fetchFn: async () => new Response(new ReadableStream({ cancel: () => cancellation.promise }), { status: 429 }),
  }).then(result => { outcome = result })
  try {
    await nextTurn()
    assert.equal(outcome?.ok, false)
    assert.match(outcome.error, /429/u)
  } finally {
    cancellation.resolve()
    await probe
  }
})

test('the probe deadline bounds a stalled sample read and requests stream cleanup', async t => {
  const fixtureTimer = new AbortController()
  t.after(() => fixtureTimer.abort())
  const sample = Promise.withResolvers()
  t.after(() => sample.resolve({ done: true }))
  let signal
  let cancellations = 0
  const probe = probeUpdateSource(OFFICIAL_ASSET, {
    timeoutMs: 10,
    fetchFn: async (_url, options) => {
      signal = options.signal
      return { ok: true, status: 206, body: { getReader: () => ({
        read: () => sample.promise,
        cancel: async () => { cancellations += 1 },
      }) } }
    },
  })
  const result = await Promise.race([probe, delay(250, undefined, { signal: fixtureTimer.signal })])
  assert.equal(result?.ok, false)
  assert.match(result.error, /timed out/u)
  assert.equal(signal.aborted, true)
  assert.equal(cancellations, 1)
})

test('a response that arrives after the deadline is cancelled without sampling it', async t => {
  const fixtureTimer = new AbortController()
  t.after(() => fixtureTimer.abort())
  const response = Promise.withResolvers()
  let reads = 0
  let cancellations = 0
  const probe = probeUpdateSource(OFFICIAL_ASSET, { timeoutMs: 10, fetchFn: () => response.promise })
  try {
    const result = await Promise.race([probe, delay(250, undefined, { signal: fixtureTimer.signal })])
    assert.equal(result?.ok, false)
    assert.match(result.error, /timed out/u)
  } finally {
    response.resolve({ ok: true, status: 206, body: { getReader: () => ({
      read: async () => { reads += 1; return { done: true } },
      cancel: async () => { cancellations += 1 },
    }) } })
  }
  await nextTurn()
  assert.equal(cancellations, 1)
  assert.equal(reads, 0)
})

test('disposing the download owner aborts every active probe without waiting for their deadlines', async t => {
  const owner = new AbortController()
  const stopped = new Error('Desktop update owner disposed')
  const pendingResponse = Promise.withResolvers()
  t.after(() => pendingResponse.resolve(undefined))
  const started = []
  const running = Promise.withResolvers()
  const provider = { resolveFiles: () => [{ url: new URL(OFFICIAL_ASSET) }] }
  const original = provider.resolveFiles
  let downloads = 0
  const router = new UpdateDownloadRouter({
    updater: { updateInfoAndProvider: { provider }, async downloadUpdate() { downloads++ } },
    mirrors: [{ id: 'fast', label: 'Fast mirror', prefix: 'https://fast.example/' }],
    probe: (url, _source, signal) => probeUpdateSource(url, {
      signal,
      timeoutMs: 5_000,
      fetchFn: (_url, options) => {
        started.push(options.signal)
        if (started.length === 2) running.resolve()
        return pendingResponse.promise
      },
    }),
  })

  const download = router.downloadUpdate({}, { signal: owner.signal })
  const outcome = download.catch(error => error)
  await running.promise
  owner.abort(stopped)
  try {
    assert.equal(started.every(signal => signal.aborted && signal.reason === stopped), true)
    assert.equal(await outcome, stopped)
    assert.equal(downloads, 0)
    assert.equal(provider.resolveFiles, original)
  } finally {
    pendingResponse.resolve(undefined)
    await outcome
  }
})

test('sample data after the elapsed deadline is unhealthy even before its timer callback runs', async () => {
  let clock = 0
  let cancellations = 0
  const result = await probeUpdateSource(OFFICIAL_ASSET, {
    timeoutMs: 10,
    now: () => clock,
    fetchFn: async () => ({ ok: true, status: 206, body: { getReader: () => ({
      read: async () => {
        clock = 11
        return { value: new Uint8Array(64 * 1024), done: false }
      },
      cancel: async () => { cancellations += 1 },
    }) } }),
  })
  assert.equal(result.ok, false)
  assert.equal(result.elapsedMs, 11)
  assert.match(result.error, /timed out/u)
  assert.equal(cancellations, 1)
})

test('GitHub official stays first while opt-in fallback sources are ranked by availability', async () => {
  const mirrors = [
    { id: 'slow', label: '国内镜像 slow.example', prefix: 'https://slow.example/' },
    { id: 'fast', label: '国内镜像 fast.example', prefix: 'https://fast.example/' },
  ]
  const ranked = await rankUpdateSources({
    officialUrl: OFFICIAL_ASSET,
    mirrors,
    probe: async (_url, source) => ({
      ok: source.id !== 'slow',
      elapsedMs: source.id === 'fast' ? 20 : source.id === 'github' ? 80 : 5,
    }),
  })
  assert.deepEqual(ranked.map((source) => source.id), ['github', 'fast', 'slow'])
})

test('download router preserves checksums, tries GitHub before opt-in mirrors, and restores the provider', async () => {
  const info = {
    tag: 'v2.1.0',
    version: '2.1.0',
    files: [{ url: 'DeepSeek-Harness-Desktop-Setup-2.1.0-x64.exe', sha512: 'trusted-checksum' }],
  }
  const provider = {
    resolveFiles(updateInfo) {
      return [{ url: new URL(OFFICIAL_ASSET), info: updateInfo.files[0] }]
    },
  }
  const originalResolveFiles = provider.resolveFiles
  class RouterUpdater extends EventEmitter {
    updateInfoAndProvider = { info, provider }
    attempts = []

    async downloadUpdate() {
      const resolved = provider.resolveFiles(info)[0]
      this.attempts.push(resolved)
      if (resolved.url.hostname === 'github.com') {
        const error = new Error('GitHub unavailable')
        this.emit('error', error)
        throw error
      }
      return ['downloaded.exe']
    }
  }
  const updater = new RouterUpdater()
  const retryableErrors = []
  const sdkErrors = []
  const sources = []
  const router = new UpdateDownloadRouter({
    updater,
    mirrors: [{ id: 'fast', label: '国内镜像 fast.example', prefix: 'https://fast.example/' }],
    probe: async () => ({ ok: true, elapsedMs: 10 }),
  })
  updater.on('error', (error) => sdkErrors.push(error))

  const result = await router.downloadUpdate(info, {
    onSource: (source) => sources.push(source.id),
    onRetry: (error) => retryableErrors.push(error),
  })

  assert.deepEqual(result, ['downloaded.exe'])
  assert.deepEqual(sources, ['github', 'fast'])
  assert.equal(sdkErrors.length, 1)
  assert.deepEqual(retryableErrors, sdkErrors)
  assert.equal(updater.attempts[0].info.sha512, 'trusted-checksum')
  assert.equal(updater.attempts[0].url.href, OFFICIAL_ASSET)
  assert.equal(updater.attempts[1].url.hostname, 'fast.example')
  assert.equal(provider.resolveFiles, originalResolveFiles)
})

test('closing the download owner prevents fallback after the in-flight source fails', async () => {
  const sourceStarted = Promise.withResolvers()
  const sourceFinished = Promise.withResolvers()
  const owner = new AbortController()
  const reason = new Error('update controller disposed')
  const provider = { resolveFiles: () => [{ url: new URL(OFFICIAL_ASSET) }] }
  const originalResolveFiles = provider.resolveFiles
  const updater = { updateInfoAndProvider: { provider }, downloadUpdate() {
    sourceStarted.resolve()
    return sourceFinished.promise
  } }
  const router = new UpdateDownloadRouter({
    updater,
    mirrors: [{ id: 'fast', label: 'Fast mirror', prefix: 'https://fast.example/' }],
    probe: async () => ({ ok: true, elapsedMs: 1 }),
  })
  const sources = []
  const retries = []
  const task = router.downloadUpdate({}, {
    signal: owner.signal,
    onSource: source => sources.push(source.id),
    onRetry: error => retries.push(error),
  })
  await sourceStarted.promise
  owner.abort(reason)
  sourceFinished.reject(new Error('transport closed'))

  await assert.rejects(task, error => error === reason)
  assert.deepEqual(sources, ['github'])
  assert.deepEqual(retries, [])
  assert.equal(provider.resolveFiles, originalResolveFiles)
})

test('mirror fallback preserves source-independent failures and restores the original resolver', async () => {
  const codes = ['ENOSPC', 'EACCES', 'EBUSY', 'ABORT_ERR', 'ERR_UPDATER_INVALID_SIGNATURE', 'ERR_UPDATER_NO_CHECKSUM',
    'ERR_UPDATER_WEB_INSTALLER_DISABLED', 'ERR_UPDATER_ZIP_FILE_NOT_FOUND', 'ERR_UPDATER_OLD_FILE_NOT_FOUND']
  class CancellationError extends Error {}
  const failures = [
    ...codes.map(code => Object.assign(new Error('first download failed'), { code })),
    Object.assign(new Error('cache copy failed'), { code: 'EIO', syscall: 'copyfile', path: 'cache.blockmap' }),
    new CancellationError('cancelled'),
  ]
  for (const failure of failures) {
    const provider = { resolveFiles: () => [{ url: new URL(OFFICIAL_ASSET) }] }
    const originalResolveFiles = provider.resolveFiles
    const selected = []
    const retries = []
    const router = new UpdateDownloadRouter({
      updater: { updateInfoAndProvider: { provider }, async downloadUpdate() {
        if (provider.resolveFiles({})[0].url.hostname !== 'github.com') throw new Error('replacement error')
        throw failure
      } },
      mirrors: [{ id: 'fast', label: 'Fast mirror', prefix: 'https://fast.example/' }],
      probe: async () => ({ ok: true, elapsedMs: 1 }),
    })
    await assert.rejects(router.downloadUpdate({}, {
      onSource: source => selected.push(source.id),
      onRetry: error => retries.push(error),
    }), error => error === failure)
    assert.deepEqual(selected, ['github'])
    assert.deepEqual(retries, [])
    assert.equal(provider.resolveFiles, originalResolveFiles)
  }
})

test('source transport and checksum failures can fall back while retaining the checksum', async () => {
  const info = { sha512: 'trusted-checksum' }
  const provider = { resolveFiles: () => [{ url: new URL(OFFICIAL_ASSET), info }] }
  const failures = [
    Object.assign(new Error('bad checksum'), { code: 'ERR_CHECKSUM_MISMATCH' }),
    new Error('net::ERR_CERT_WEAK_SIGNATURE_ALGORITHM'),
    Object.assign(new Error('access denied at mirror'), { statusCode: 403 }),
    new Error('mirror response mentioned ERR_UPDATER_INVALID_SIGNATURE'),
  ]
  for (const failure of failures) {
    const downloaded = []
    const router = new UpdateDownloadRouter({
      updater: { updateInfoAndProvider: { provider }, async downloadUpdate() {
        const file = provider.resolveFiles({})[0]
        downloaded.push(file)
        if (downloaded.length === 1) throw failure
        return ['verified.exe']
      } },
      mirrors: [{ id: 'fast', label: 'Fast mirror', prefix: 'https://fast.example/' }],
      probe: async () => ({ ok: true, elapsedMs: 1 }),
    })

    assert.deepEqual(await router.downloadUpdate({}), ['verified.exe'])
    assert.deepEqual(downloaded.map(file => file.url.hostname), ['github.com', 'fast.example'])
    assert.deepEqual(downloaded.map(file => file.info), [info, info])
  }
})

test('one configured download source needs no probe or SDK resolver override', async () => {
  const provider = { resolveFiles: () => [{ url: new URL(OFFICIAL_ASSET) }] }
  const originalResolveFiles = provider.resolveFiles
  for (const options of [
    { getDownloadRoute: () => 'github' },
    { mirrors: [] },
  ]) {
    let probes = 0
    const selected = []
    const router = new UpdateDownloadRouter({
      updater: { updateInfoAndProvider: { provider }, async downloadUpdate() {
        assert.equal(provider.resolveFiles, originalResolveFiles)
        return ['downloaded.exe']
      } },
      probe: async () => { probes++; return { ok: true, elapsedMs: 1 } },
      ...options,
    })
    assert.deepEqual(await router.downloadUpdate({}, { onSource: source => selected.push(source) }), ['downloaded.exe'])
    assert.deepEqual(selected.map(({ id, attempt, total }) => [id, attempt, total]), [['github', 1, 1]])
    assert.equal(probes, 0)
  }
})

test('supports Cloudflare R2 direct /releases/ URLs and region-aware CDN vs GitHub ordering', async () => {
  const r2Mirrors = parseUpdateMirrors('https://cdn.example.com/releases/')
  assert.deepEqual(r2Mirrors, [{
    id: 'cdn.example.com',
    label: 'CDN 加速 cdn.example.com',
    prefix: 'https://cdn.example.com/releases/',
    mode: 'release-path',
  }])
  assert.equal(
    rewriteGitHubReleaseUrl(OFFICIAL_ASSET, r2Mirrors[0]).href,
    'https://cdn.example.com/releases/v2.1.0/DeepSeek-Harness-Desktop-Setup-2.1.0-x64.exe',
  )

  assert.equal(DEFAULT_UPDATE_DOWNLOAD_ROUTE, 'auto')
  assert.equal(normalizeUpdateDownloadRoute('CDN'), 'cdn')
  assert.equal(normalizeUpdateDownloadRoute('invalid'), 'auto')
  assert.equal(assertUpdateDownloadRoute(' github '), 'github')
  assert.throws(() => assertUpdateDownloadRoute('mirror'), /download route/u)
  assert.equal(detectChinaRegion({ timeZone: 'Asia/Shanghai', locale: 'en-US' }), true)
  assert.equal(detectChinaRegion({ timeZone: 'America/New_York', locale: 'zh-CN' }), true)
  assert.equal(detectChinaRegion({ timeZone: 'America/New_York', locale: 'en-US' }), false)

  // In China region (`preferCdn: true`) when CDN probe is faster than GitHub, CDN ranks first.
  const cnRanked = await rankUpdateSources({
    officialUrl: OFFICIAL_ASSET,
    mirrors: r2Mirrors,
    route: 'auto',
    preferCdn: true,
    probe: async (_url, source) => ({ ok: true, elapsedMs: source.id === 'github' ? 320 : 45 }),
  })
  assert.deepEqual(cnRanked.map(s => s.id), ['cdn.example.com', 'github'])

  // Forced `github` ignores CDN mirrors cleanly.
  const ghOnly = await rankUpdateSources({
    officialUrl: OFFICIAL_ASSET,
    mirrors: r2Mirrors,
    route: 'github',
    preferCdn: true,
    probe: async () => ({ ok: true, elapsedMs: 25 }),
  })
  assert.deepEqual(ghOnly.map(s => s.id), ['github'])

  // End-to-end UpdateDownloadRouter picks faster R2 CDN directly when preferCdn is true.
  const selected = []
  const provider = {
    resolveFiles(updateInfo) {
      return [{ url: new URL(OFFICIAL_ASSET), info: updateInfo.files[0] }]
    },
  }
  const router = new UpdateDownloadRouter({
    updater: {
      updateInfoAndProvider: { info: { tag: 'v2.1.0', version: '2.1.0', files: [{ sha512: 'abc' }] }, provider },
      async downloadUpdate() {
        return [provider.resolveFiles({ files: [{ sha512: 'abc' }] })[0].url.href]
      },
    },
    mirrors: r2Mirrors,
    preferCdn: () => true,
    probe: async (_url, source) => ({ ok: true, elapsedMs: source.id === 'github' ? 400 : 30 }),
  })
  const downloaded = await router.downloadUpdate(
    { tag: 'v2.1.0', version: '2.1.0', files: [{ sha512: 'abc' }] },
    { onSource: (s) => selected.push(s.id) },
  )
  assert.deepEqual(selected, ['cdn.example.com'])
  assert.deepEqual(downloaded, ['https://cdn.example.com/releases/v2.1.0/DeepSeek-Harness-Desktop-Setup-2.1.0-x64.exe'])
})
