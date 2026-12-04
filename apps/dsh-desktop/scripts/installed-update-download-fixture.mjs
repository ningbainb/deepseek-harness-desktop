import assert from 'node:assert/strict'
import { createReadStream } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import { createServer } from 'node:http'
import { basename, dirname } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { _electron as electron } from 'playwright'
import { parse } from 'yaml'
import { closeIsolatedElectron } from './electron-cleanup-fixture.mjs'

const releasesPath = '/ningbainb/deepseek-harness-desktop/releases'

export async function waitForInstalledUpdate(page, { timeoutMs = 240_000, pollingMs = 500 } = {}) {
  const deadline = performance.now() + timeoutMs
  while (true) {
    // The native status is an IPC promise. Keep the polling loop in Node so each read settles.
    const status = await page.evaluate(() => window.dshDesktop.getUpdateStatus())
    if (['ready', 'error', 'unavailable'].includes(status.phase)) return status
    const remainingMs = deadline - performance.now()
    assert.ok(remainingMs > 0, 'Installed updater did not finish, last phase: ' + status.phase)
    await delay(Math.min(pollingMs, remainingMs))
  }
}

export async function verifyInstalledUpdateDownload({ appPath, userData, dshHome, setupEnvironment,
  previousVersion, targetVersion, installer, metadataPath }) {
  const metadata = await readFile(metadataPath)
  const info = parse(metadata.toString('utf8'))
  const installerName = basename(installer)
  assert.equal(info.version, targetVersion)
  assert.ok(info.files.some(file => file.url === installerName && typeof file.sha512 === 'string'),
    'The real release metadata must describe the built installer')
  const size = (await stat(installer)).size
  const tag = 'desktop-v' + targetVersion
  const tagURL = 'https://github.com' + releasesPath + '/tag/' + tag
  const assetPath = releasesPath + '/download/' + tag + '/'
  const requests = { feed: 0, latest: 0, metadata: 0, installer: 0 }
  const server = createServer((request, response) => {
    if (request.url === releasesPath + '.atom') {
      requests.feed++
      response.setHeader('Content-Type', 'application/atom+xml')
      return response.end('<feed><entry><title>Desktop</title><link href="' + tagURL + '"/><content>Release QA</content></entry></feed>')
    }
    if (request.url === releasesPath + '/latest') {
      requests.latest++
      response.setHeader('Content-Type', 'application/json')
      return response.end(JSON.stringify({ tag_name: tag }))
    }
    if (request.url === assetPath + 'latest.yml') {
      requests.metadata++
      return response.end(metadata)
    }
    if (request.url === assetPath + installerName) {
      requests.installer++
      const range = /^bytes=(\d+)-(\d*)$/u.exec(request.headers.range ?? '')
      const start = Number(range?.[1] ?? 0)
      const end = Math.min(Number(range?.[2] || size - 1), size - 1)
      if (start > end) {
        response.writeHead(416, { 'Content-Range': 'bytes */' + size })
        return response.end()
      }
      if (range) response.setHeader('Content-Range', `bytes ${start}-${end}/${size}`)
      response.writeHead(range ? 206 : 200, {
        'Content-Length': end - start + 1, 'Content-Type': 'application/octet-stream',
      })
      if (request.method === 'HEAD') return response.end()
      const stream = createReadStream(installer, { start, end })
      stream.on('error', error => response.destroy(error))
      response.once('close', () => stream.destroy())
      return stream.pipe(response)
    }
    response.writeHead(404)
    response.end()
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  let application
  try {
    const env = { ...setupEnvironment, DSH_HOME: dshHome, DSH_DESKTOP_USER_DATA: userData,
      DSH_DESKTOP_DISABLE_UPDATES: '0', DSH_DESKTOP_DISABLE_PROTOCOL_REGISTRATION: '1',
      DSH_DESKTOP_UPDATE_MIRRORS: 'off', DSH_TELEMETRY_DISABLED: '1' }
    // An installed build can start its automatic check before the renderer is ready.
    // Block public update hosts from process start. The fixture redirects before DNS.
    const args = ['--no-proxy-server', '--host-resolver-rules=MAP github.com ~NOTFOUND, MAP *.github.com ~NOTFOUND, MAP *.githubusercontent.com ~NOTFOUND']
    application = await electron.launch({ executablePath: appPath, args, cwd: dirname(appPath), env, timeout: 120_000 })
    const page = await application.firstWindow({ timeout: 120_000 })
    await page.waitForURL(/^dsh-runtime:\/\/app\//u, { timeout: 120_000 })
    // The updater installs its own webRequest listener before it registers IPC.
    // Attach after that listener, once any early, blocked check has settled.
    await page.waitForFunction(async () => {
      try {
        const status = await window.dshDesktop?.getUpdateStatus()
        return Boolean(status && !['checking', 'downloading', 'installing'].includes(status.phase))
      } catch {
        return false
      }
    }, undefined, { timeout: 30_000 })
    const actualVersion = await application.evaluate(({ app, session }, { url, releasePrefix }) => {
      const filter = { urls: ['https://github.com/*'] }
      for (const partition of ['electron-updater', 'dsh-network-update-probe']) {
        session.fromPartition(partition, { cache: false }).webRequest.onBeforeRequest(filter, (details, reply) => {
          const target = new URL(details.url)
          if (!target.pathname.startsWith(releasePrefix)) return reply({ cancel: true })
          reply({ redirectURL: url + target.pathname })
        })
      }
      return app.getVersion()
    }, { url: 'http://127.0.0.1:' + server.address().port, releasePrefix: releasesPath })
    assert.equal(actualVersion, previousVersion)
    await page.evaluate(async () => {
      await window.dshDesktop.setUpdateDownloadRoute('github')
      await window.dshDesktop.checkForUpdates()
    })
    const status = await waitForInstalledUpdate(page)
    assert.equal(status.phase, 'ready', status.update ? JSON.stringify(status.update) : status.phase)
    assert.equal(status.version, targetVersion)
    assert.ok(requests.metadata > 0 && requests.installer > 0, 'The installed updater must fetch the candidate metadata and bytes')
    return { previousVersion, targetVersion, phase: status.phase, requests }
  } finally {
    try {
      if (application) await closeIsolatedElectron(application)
    } finally {
      server.closeAllConnections()
      await new Promise(resolve => server.close(resolve))
    }
  }
}
