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
  assert.equal(result.dataDomains, 16)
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

test('a count-preserving rename cannot erase checkpoint ownership', t => {
  const root = inventoryFixture(t)
  const path = join(root, 'docs/architecture/data-ownership.json')
  const data = JSON.parse(readFileSync(path, 'utf8'))
  data.domains.find(row => row.domain === 'workspace-checkpoints').domain = 'unknown-store'
  writeFileSync(path, JSON.stringify(data))
  assert.throws(() => validateArchitectureInventories(root), /data ownership domain is missing: workspace-checkpoints/)
})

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
