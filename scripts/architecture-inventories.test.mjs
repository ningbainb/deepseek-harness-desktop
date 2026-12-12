import assert from 'node:assert/strict'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { validateArchitectureInventories } from './verify-architecture-inventories.mjs'

test('4.0 architecture inventories are complete and point to executable evidence', () => {
  const result = validateArchitectureInventories()
  assert.equal(result.transports >= 13, true)
  assert.equal(result.dataDomains, 55)
  assert.equal(result.nativeDependencies >= 7, true)
})

function inventoryFixture(t, withSources = true) {
  const root = mkdtempSync(join(tmpdir(), 'architecture-inventory-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(join(root, 'docs'))
  cpSync(new URL('../docs/architecture/', import.meta.url), join(root, 'docs/architecture'), { recursive: true })
  if (withSources) {
    for (const dir of ['apps', 'packages']) {
      symlinkSync(fileURLToPath(new URL('../' + dir, import.meta.url)), join(root, dir), process.platform === 'win32' ? 'junction' : 'dir')
    }
    validateArchitectureInventories(root)
  }
  return root
}

test('a transport owner must point to existing local source', t => {
  const root = inventoryFixture(t, false)
  assert.throws(() => validateArchitectureInventories(root), /transport source is missing or invalid for release-plugin-adapter/)
})

for (const domain of [
  'workspace-checkpoints', 'nbfast-settings', 'windows-control-settings',
  'desktop-update-check-cadence', 'desktop-dock-nudge', 'desktop-legacy-full-user-trust', 'desktop-repair-incidents',
  'desktop-plugin-recovery', 'desktop-encrypted-sync', 'desktop-browser-component',
  'acp-workbench-state', 'document-parse-cache', 'model-provider-egress', 'desktop-market-skin-state',
  'personal-routines-and-folder-watch', 'webpage-watch-rules', 'file-organizer-journal', 'private-app-storage',
  'desktop-agent-wsl-policy', 'desktop-runtime-port-hint', 'office-connector-credentials', 'office-connector-configuration',
  'task-run-feedback', 'task-delivery-checklists', 'local-task-review', 'private-skill-candidate-versions',
  'private-skill-evaluation-receipts', 'private-skill-trial-versions',
]) {
  test('a count-preserving rename cannot erase ownership of ' + domain, t => {
    const root = inventoryFixture(t)
    const path = join(root, 'docs/architecture/data-ownership.json')
    const data = JSON.parse(readFileSync(path, 'utf8'))
    data.domains.find(row => row.domain === domain).domain = 'unknown-store'
    writeFileSync(path, JSON.stringify(data))
    assert.throws(() => validateArchitectureInventories(root), error =>
      error.message.includes('data ownership domain is missing: ' + domain))
  })
}

test('the paired gateway cannot stand in for local Host and aside routes', t => {
  const root = inventoryFixture(t)
  const path = join(root, 'docs/architecture/transport-inventory.json')
  const transport = JSON.parse(readFileSync(path, 'utf8'))
  const localControls = transport.records.filter(record => ['workbench-host-catalog', 'desktop-session-aside'].includes(record.pluginId))
  const gateway = transport.records.find(record => record.pluginId === 'remote-web-ui')
  gateway.sourcePath = [gateway.sourcePath, ...localControls.map(record => record.sourcePath)].join('; ')
  transport.records = transport.records.filter(record => !localControls.includes(record))
  writeFileSync(path, JSON.stringify(transport))
  assert.throws(() => validateArchitectureInventories(root), error =>
    error.message.includes('workbench-host-catalog must own /api/remote/dsh-hosts') &&
    error.message.includes('desktop-session-aside must own /api/remote/session-aside'))
})

test('IM callback trust boundaries survive a count-preserving collapse into the desktop admin row', t => {
  const root = inventoryFixture(t)
  const path = join(root, 'docs/architecture/transport-inventory.json')
  const transport = JSON.parse(readFileSync(path, 'utf8'))
  const generic = transport.records.find(row => row.pluginId === 'im-hub-webhook')
  assert.ok(generic, 'generic inbound IM callback needs its own transport')
  generic.pluginId = 'another-desktop-admin'
  writeFileSync(path, JSON.stringify(transport))
  assert.throws(() => validateArchitectureInventories(root), /im-hub-webhook must own .*webhook\/generic/)
})

test('an unlisted first-party route registration fails even when inventory counts are unchanged', t => {
  const root = inventoryFixture(t, false)
  for (const [name, source] of [
    ['dsh-new-route', 'export const mount = ctx => ctx.webServer.register({ path: "/api/example", handler })'],
    ['dsh-new-fetch', 'export const mount = ctx => ctx.connection.fetch.register(route)'],
    ['dsh-not-a-server', 'export const description = "ctx.webServer.register(route)"; // ctx.webServer.route("GET", "/path", handler)'],
  ]) {
    const src = join(root, 'packages', name, 'src')
    mkdirSync(src, { recursive: true })
    writeFileSync(join(src, 'index.ts'), source)
  }
  assert.throws(() => validateArchitectureInventories(root), error =>
    error.message.includes('transport inventory does not own packages/dsh-new-route/') &&
    error.message.includes('transport inventory does not own packages/dsh-new-fetch/') &&
    !error.message.includes('dsh-not-a-server'))
})

test('an extra operation in one authority is independent of the checker, but overlapping authorities fail', t => {
  const root = inventoryFixture(t)
  const path = join(root, 'docs/architecture/transport-inventory.json')
  const transport = JSON.parse(readFileSync(path, 'utf8'))
  const win = transport.records.find(row => row.pluginId === 'dsh-win-control')
  win.endpoint = win.endpoint.replace('}', ',new-operation}')
  writeFileSync(path, JSON.stringify(transport))
  assert.doesNotThrow(() => validateArchitectureInventories(root))

  const pair = transport.records.find(row => row.pluginId === 'pairing-management')
  pair.endpoint = '/api/pair/*'
  const im = transport.records.find(row => row.pluginId === 'im-hub-admin')
  im.endpoint = '/api/dsh-im-hub/*'
  writeFileSync(path, JSON.stringify(transport))
  assert.throws(() => validateArchitectureInventories(root), error =>
    error.message.includes('pairing-bootstrap must own /api/pair/accept') &&
    error.message.includes('remote-web-ui must own /api/pair/heartbeat') &&
    error.message.includes('im-hub-webhook must own /api/dsh-im-hub/webhook/generic') &&
    error.message.includes('im-hub-wecom must own /api/dsh-im-hub/webhook/wecom'))
})
