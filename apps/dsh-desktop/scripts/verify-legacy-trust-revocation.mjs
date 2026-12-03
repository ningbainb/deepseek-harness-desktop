import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import electronPath from 'electron'
import { _electron as electron } from 'playwright'
import { closeIsolatedElectron } from './electron-cleanup-fixture.mjs'
import { seedPrimaryRuntimePermissionForTest } from './primary-runtime-permission-fixture.mjs'

const appDir = resolve(import.meta.dirname, '..')
const packagedExecutable = process.env.DSH_DESKTOP_E2E_EXECUTABLE
const root = await mkdtemp(join(tmpdir(), 'dsh-legacy-trust-revoke-'))
const userData = join(root, 'user-data')
const grantsPath = join(userData, 'free-mode-permissions.json')
let app

try {
  await seedPrimaryRuntimePermissionForTest({ userData })
  app = await electron.launch({
    executablePath: packagedExecutable || electronPath,
    args: packagedExecutable ? [] : [join(appDir, 'src/main.mjs')],
    cwd: appDir,
    env: {
      ...process.env,
      DSH_HOME: join(root, 'home'),
      DSH_DESKTOP_USER_DATA: userData,
      DSH_DESKTOP_OPEN_EXTENSIONS: '1',
      DSH_DESKTOP_DISABLE_UPDATES: '1',
      DSH_DESKTOP_DISABLE_PROTOCOL_REGISTRATION: '1',
    },
  })
  const deadline = Date.now() + (Number(process.env.DSH_DESKTOP_E2E_TIMEOUT_MS) || 60_000)
  let dock
  while (Date.now() < deadline) {
    dock = app.windows().find(window => window.url().includes('/extensions.html'))
    if (dock) break
    await delay(100)
  }
  assert.ok(dock, 'Extension Dock did not open')
  assert.equal(await dock.evaluate(() => window.dshDesktop.revokeFullUserTrust()), true)
  const revoked = await readFile(grantsPath, 'utf8')
  const { grants } = JSON.parse(revoked)
  assert.equal(grants.length, 1)
  assert.equal(grants[0].state, 'revoked')
  assert.ok(Number.isFinite(Date.parse(grants[0].revokedAt)))
  assert.equal(await dock.evaluate(() => window.dshDesktop.revokeFullUserTrust()), true)
  assert.equal(await readFile(grantsPath, 'utf8'), revoked)
  console.log('Verified durable and idempotent legacy trust revocation through the Extension Dock.')
} finally {
  if (app) await closeIsolatedElectron(app)
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
}
