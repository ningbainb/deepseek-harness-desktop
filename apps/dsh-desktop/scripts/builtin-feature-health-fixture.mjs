import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'

const statsName = '@ningbainb/dsh-live-stats'
const catalog = JSON.parse(await readFile(new URL('../../../packages/dsh-ningbainbdsh/catalog.json', import.meta.url), 'utf8'))
const features = catalog.members.filter(member => member.role === 'feature' && member.name.startsWith('@ningbainb/'))

async function runtimeRows(main) {
  return main.evaluate(async () => {
    const method = 'pluginManager/listPlugins'
    const rpcId = crypto.randomUUID()
    const response = await fetch('/api/' + method, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ type: 'client-request', method, rpcId, payload: { args: {} } }),
    })
    const message = await response.json()
    if (!response.ok || message.rpcId !== rpcId || !message.result?.ok || !Array.isArray(message.result.value)) {
      throw new Error('Failed to read the live Host plugin inventory')
    }
    return message.result.value
  })
}

function ownedRow(rows, member) {
  // Include wrappers can have the same patch ID as the direct module, or refer
  // to another driver. Its own module and an ID from the shipped catalog must agree.
  const matches = rows.filter(row => row.moduleName === member.name
    && member.desktopIds.includes(row.patchId ?? row.entryId?.split(':').at(-1)))
  assert.equal(matches.length, 1, 'Expected one authoritative Host row for ' + member.name)
  assert.ok(rows.filter(row => row.moduleName === member.name && row.fiberPhase === 'active').length <= 1,
    'An owned module must not be initialized twice: ' + member.name)
  const { entryId, moduleName, enabled, fiberPhase, readOnlyReason } = matches[0]
  return { entryId, moduleName, enabled, fiberPhase, readOnlyReason }
}

async function checkCapabilities(main, statsEnabled) {
  const probes = await main.evaluate(async () => {
    async function local(path, headers, method = 'GET') {
      const response = await fetch(path, { method, headers, cache: 'no-store' })
      return { status: response.status, value: response.ok ? await response.json() : undefined }
    }
    const [stats, tasks, nbfast, ssh, privacy, settings, inbox, winControl] = await Promise.all([
      local('/api/live-stats/stats'), local('/api/dsh-task-board/v3'),
      local('/api/nbfast/state', { 'x-nbfast': '1' }), local('/api/dsh-ssh/hosts'),
      local('/api/dsh-privacy-shield/state', { 'x-dsh-privacy-shield': '1' }),
      local('/api/dsh-web-ui-settings/describe', undefined, 'POST'),
      local('/api/dsh-agent-inbox/pending', { 'x-dsh-agent-inbox': '1' }),
      local('/api/dsh-win-control/state', { 'x-dsh-win-control': '1' }),
    ])
    return {
      stats: { status: stats.status, ok: stats.value?.ok, totalTurns: stats.value?.stats?.totalTurns },
      tasks: { status: tasks.status, version: tasks.value?.schemaVersion },
      nbfast: { status: nbfast.status, astCalls: nbfast.value?.counters?.astCalls },
      ssh: { status: ssh.status, hosts: ssh.value?.hosts?.length },
      privacy: { status: privacy.status, auditAvailable: Array.isArray(privacy.value?.recentAudit) },
      settings: { status: settings.status, includesStats: settings.value?.value?.namespaces?.some(entry => entry.ns === 'live-stats') },
      inbox: { status: inbox.status, pending: inbox.value?.length },
      winControl: { status: winControl.status, sessionGranted: winControl.value?.sessionGranted },
    }
  })
  assert.equal(probes.stats.status, statsEnabled ? 200 : 404, 'Live statistics Host route follows the actual switch')
  if (statsEnabled) {
    assert.equal(probes.stats.ok, true)
    assert.equal(probes.stats.totalTurns, 0, 'The new isolated ledger must start empty')
    assert.deepEqual(probes.settings, { status: 200, includesStats: true })
  }
  assert.deepEqual(probes.tasks, { status: 200, version: 3 })
  assert.equal(probes.nbfast.status, 200)
  assert.ok(Number.isSafeInteger(probes.nbfast.astCalls))
  assert.deepEqual(probes.ssh, { status: 200, hosts: 0 }, 'Inventory reads cannot create or connect a host')
  assert.deepEqual(probes.privacy, { status: 200, auditAvailable: true })
  assert.deepEqual(probes.inbox, { status: 200, pending: 0 })
  assert.deepEqual(probes.winControl, { status: 200, sessionGranted: false }, 'Mounting the integration does not grant computer control')
  return probes
}

export async function openInstalledFeatures(dock, main) {
  await dock.locator('#plugins-hub-tab').click()
  await dock.locator('#plugins-home [data-open-dock-tab="plugins-tab"]:not([data-native-destination])').click()
  const installed = main.locator('[data-plugin-panel]')
  await installed.locator('[data-plugin-package="' + statsName + '"]').waitFor({ timeout: 90_000 })
  return installed
}

export async function verifyBuiltinFeatures(main, installed, statsEnabled) {
  const rows = await runtimeRows(main)
  const cards = await installed.locator('[data-plugin-package]').evaluateAll(nodes => nodes.map(node => {
    const toggle = node.querySelector('[role="switch"]')
    return [node.dataset.pluginPackage, { checked: toggle?.getAttribute('aria-checked'), locked: toggle?.matches(':disabled, [aria-disabled="true"]') }]
  }))
  const switches = new Map(cards)
  const members = features.map(member => {
    const row = ownedRow(rows, member)
    const enabled = member.name !== statsName || statsEnabled
    assert.equal(row.enabled, enabled, member.name + ' Host enablement')
    assert.equal(row.fiberPhase, enabled ? 'active' : null, member.name + ' Cordis lifecycle')
    const card = switches.get(member.name)
    assert.equal(card?.checked, String(enabled), member.name + ' visible Installed switch must agree with the Host')
    if (row.readOnlyReason) assert.equal(card.locked, true, member.name + ' must preserve the Host read-only restriction')
    return { ...row, ...card }
  })
  return { members, capabilities: await checkCapabilities(main, statsEnabled) }
}

export async function setBuiltinFeatureEnabled(main, installed, name, enabled) {
  const card = installed.locator('[data-plugin-package="' + name + '"]')
  const toggle = card.getByRole('switch')
  assert.equal(await toggle.getAttribute('aria-checked'), String(!enabled))
  assert.equal(await toggle.isEnabled(), true)
  await toggle.click()
  // The official switch may restart the Host. A transient unavailable transport
  // is not evidence of success: wait for the requested fiber phase and UI.
  const deadline = Date.now() + 120_000
  const member = features.find(row => row.name === name)
  do {
    const rows = await runtimeRows(main).catch(() => undefined)
    if (rows?.some(row => row.moduleName === name)) {
      const row = ownedRow(rows, member)
      if (row.enabled === enabled && row.fiberPhase === (enabled ? 'active' : null)
        && await toggle.getAttribute('aria-checked', { timeout: 1_000 }).catch(() => null) === String(enabled)) {
        // RC1 publishes the checked value before its inventory refresh releases
        // the busy state. A completed toggle must also be usable again.
        await card.getByRole('switch', { checked: enabled, disabled: false }).waitFor({
          state: 'visible', timeout: Math.max(1, deadline - Date.now()),
        })
        assert.equal(await toggle.getAttribute('aria-checked'), String(enabled))
        assert.equal(await toggle.isEnabled(), true, 'Host and native switch must both be ready for the next action')
        return row
      }
    }
    await delay(250)
  } while (Date.now() < deadline)
  throw new Error('Installed switch failed to apply enabled=' + enabled + ' for ' + name)
}
