import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import electronPath from 'electron'
import { _electron as electron } from 'playwright'
import { parse } from 'yaml'
import { DESKTOP_DATA_LOCATION_FILE, encodeDesktopDataLocation, writeDesktopDataLocation } from '../src/desktop-data-location.mjs'
import { DesktopV41Migration } from '../src/desktop-v41-migration.mjs'
import { closeIsolatedElectron } from './electron-cleanup-fixture.mjs'
import { seedPrimaryRuntimePermissionForTest } from './primary-runtime-permission-fixture.mjs'

const root = await mkdtemp(join(tmpdir(), 'dsh-migration-restart-e2e-'))
const home = join(root, 'home')
const olderHome = join(root, 'older-home')
const osHome = join(root, 'os-home')
const userData = join(root, 'user-data')
const original = 'llm-deepseek:\n  baseURL: https://api.deepseek.com\n'
const appDir = join(import.meta.dirname, '..')
let app
try {
  await Promise.all([home, olderHome, osHome].map(path => mkdir(path)))
  await writeFile(join(home, 'settings.yaml'), original)
  await seedPrimaryRuntimePermissionForTest({ userData })
  await writeDesktopDataLocation(userData, home)
  const selectionPath = join(userData, DESKTOP_DATA_LOCATION_FILE)
  const selected = await readFile(selectionPath)
  const relocationId = randomUUID()
  const relocationJournal = join(userData, 'desktop-data-migration.json')
  const unrelatedStage = join(root, '.dsh-migration-' + relocationId)
  await mkdir(unrelatedStage)
  await writeFile(join(unrelatedStage, 'kept.txt'), 'user files at a reused staging path')
  await writeFile(relocationJournal, JSON.stringify({
    id: relocationId, phase: 'booting', source: olderHome, target: home, existed: true,
    previous: encodeDesktopDataLocation(olderHome).toString('base64'),
  }))
  const migration = new DesktopV41Migration({ dshHome: home })
  const marker = await migration.prepare()
  // Process exited after replacing settings but before it recorded PREPARED.
  await writeFile(migration.markerPath, JSON.stringify({ ...marker, state: 'PREPARING' }))
  const interruptedSettings = Buffer.alloc(32)
  await writeFile(join(home, 'settings.yaml'), interruptedSettings)
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
    !/^(?:DSH_|DEEPSEEK|OPENAI|ANTHROPIC|BAI_|ELECTRON_|NODE_OPTIONS$|NODE_PATH$)|(?:KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL|AUTH)(?:_|$)/iu.test(name)))
  app = await electron.launch({
    executablePath: electronPath, args: [join(appDir, 'src', 'main.mjs')], cwd: appDir, timeout: 180_000,
    env: { ...env, HOME: osHome, USERPROFILE: osHome, DSH_DESKTOP_USER_DATA: userData, DSH_AGENTS_HOME: join(root, 'agents'),
      DSH_DESKTOP_DISABLE_UPDATES: '1', DSH_DESKTOP_DISABLE_PROTOCOL_REGISTRATION: '1', DSH_TELEMETRY_DISABLED: '1' },
  })
  const page = await app.firstWindow({ timeout: 180_000 })
  await page.waitForURL(/^dsh-runtime:\/\/app\//u, { timeout: 180_000 })
  await page.locator('[data-dsh-frame]').waitFor({ timeout: 180_000 })
  const deadline = Date.now() + 30_000
  let committed
  do {
    committed = await migration.readMarker()
    if (committed?.state === 'COMMITTED') break
    await delay(100)
  } while (Date.now() < deadline)
  assert.equal(committed?.state, 'COMMITTED')
  assert.deepEqual(await readFile(selectionPath), selected, 'startup preserves the newer selection from the interrupted relocation')
  const relocation = JSON.parse(await readFile(relocationJournal, 'utf8'))
  assert.equal(relocation.phase, 'rolled-back')
  assert.equal(relocation.cleanupIncomplete, true)
  assert.equal(await readFile(join(unrelatedStage, 'kept.txt'), 'utf8'), 'user files at a reused staging path')
  assert.equal(committed.backupId, marker.backupId)
  assert.equal(await readFile(join(home, 'community', 'backups', marker.migration, marker.backupId, 'settings.yaml'), 'utf8'), original)
  const archived = (await readdir(home)).filter(name => /^settings\.yaml\.corrupt-\d+$/u.test(name))
  assert.equal(archived.length, 1, 'startup archives the exact file damaged by the interrupted write')
  assert.deepEqual(await readFile(join(home, archived[0])), interruptedSettings)
  assert.equal(parse(await readFile(join(home, 'settings.yaml'), 'utf8'))['llm-deepseek'].protocol, 'chat-completions')
  console.log('Source Desktop kept the newer Home and unrelated files after relocation recovery, then recovered damaged settings and completed the interrupted settings migration.')
} finally {
  if (app) await closeIsolatedElectron(app)
  await rm(root, { recursive: true, force: true, maxRetries: 3 })
}
