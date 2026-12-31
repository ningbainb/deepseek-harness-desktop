import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { createDesktopProfileManifest, isAgentTeamProfileEnabled, AGENT_TEAM_PROFILE_BUNDLE, BUILTIN_BUNDLES, mergeDesktopPatch } from '../src/profile.mjs'
import { parse } from 'yaml'
import { getReleaseGuide } from '../src/release-guide.mjs'

const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url)))
const rootManifest = JSON.parse(readFileSync(new URL('../../../package.json', import.meta.url)))

test('Desktop 9.1.0 pins the official 0.4.0 RC2 core', () => {
  assert.equal(manifest.version, '9.1.0')
  assert.equal(rootManifest.version, manifest.version)
  assert.equal(manifest.dependencies['@deepseek-ai/dsh'], '0.4.0-rc.2')
  assert.equal(manifest.dependencies['@deepseek-ai/dsh-web-app'], '0.4.0-rc.2')
  assert.equal(manifest.dependencies['@deepseek-ai/cordis'], '4.3.0')
})

test('the 6.0 upgrade guide pairs its topics by locale and retains the 5.7 privacy guide', () => {
  const topics = ['workbench-and-modes', 'automation-and-nbfast', 'collab-knowledge-recovery', 'privacy-ssh-performance']
  for (const locale of ['zh', 'en']) {
    assert.deepEqual(getReleaseGuide('6.0.0')[locale].items.map(item => item.id), topics)
    assert.deepEqual(getReleaseGuide('6.1.0')[locale].items.map(item => item.id), topics)
    assert.ok(getReleaseGuide('5.7.0')[locale].items.some(item => item.id === 'privacy-audit'))
  }
})

test('Desktop 6.2.0 presents the current fixes and retains the cumulative feature guide', () => {
  const current = getReleaseGuide('6.2.0')
  const previous = getReleaseGuide('6.1.0')
  const topics = ['model-preferences', 'extension-recovery', 'desktop-updates', 'privacy-defaults']
  for (const locale of ['zh', 'en']) {
    assert.deepEqual(current[locale].items.map(item => item.id), topics)
    const [releaseUpdates, ...historicalGroups] = current[locale].groups
    assert.deepEqual(releaseUpdates.entries.map(entry => entry.id), topics)
    assert.deepEqual(historicalGroups, previous[locale].groups)
  }
})

test('Desktop 6.2.1 presents its fixes with the complete previous guides', () => {
  const current = getReleaseGuide('6.2.1')
  const previous = getReleaseGuide('6.2.0')
  const topics = ['market-skin-preferences', 'profile-recovery', 'windows-update-verification']
  for (const locale of ['zh', 'en']) {
    assert.deepEqual(current[locale].items.map(item => item.id), topics)
    const [releaseUpdates, ...historicalGroups] = current[locale].groups
    assert.equal(releaseUpdates.id, 'desktop-6-2-1')
    assert.deepEqual(releaseUpdates.entries.map(entry => entry.id), topics)
    assert.deepEqual(historicalGroups, previous[locale].groups)
  }
})

test('Desktop 6.2.2 preserves prior guides and presents its recovery fixes in both languages', () => {
  const current = getReleaseGuide('6.2.2')
  const previous = getReleaseGuide('6.2.1')
  const topics = ['market-skin-interruption', 'market-skin-retry', 'profile-name-validation']
  for (const locale of ['zh', 'en']) {
    assert.deepEqual(current[locale].items.map(item => item.id), topics)
    const [releaseUpdates, ...historicalGroups] = current[locale].groups
    assert.equal(releaseUpdates.id, 'desktop-6-2-2')
    assert.deepEqual(current[locale].items.flatMap(item => item.actionKind ?? []), ['dock', 'models'])
    assert.deepEqual(releaseUpdates.entries.map(entry => entry.id), topics)
    assert.deepEqual(historicalGroups, previous[locale].groups)
  }
})

test('Desktop 6.2.3 adds bilingual maintenance highlights and preserves the feature catalog', () => {
  const current = getReleaseGuide('6.2.3')
  const previous = getReleaseGuide('6.2.2')
  const topics = ['managed-profile-paths', 'startup-repair', 'memory-runtime-build']
  for (const locale of ['zh', 'en']) {
    assert.deepEqual(current[locale].items.map(item => item.id), topics)
    assert.deepEqual(current[locale].items.filter(item => item.actionKind).map(item => item.actionKind), ['dock', 'models'])
    const [latest, ...history] = current[locale].groups
    assert.equal(latest.id, 'desktop-6-2-3')
    assert.deepEqual(latest.entries.map(item => item.id), topics)
    assert.deepEqual(history, previous[locale].groups)
  }
})

test('Desktop 7.0.0 adds bilingual 7.0 highlights and preserves the feature catalog', () => {
  const current = getReleaseGuide('7.0.0')
  const previous = getReleaseGuide('6.2.3')
  const topics = ['evolution-growth', 'efficiency-and-value', 'pilot-workflows-and-packs', 'pet-and-native-ui']
  for (const locale of ['zh', 'en']) {
    assert.deepEqual(current[locale].items.map(item => item.id), topics)
    assert.deepEqual(current[locale].items.filter(item => item.actionKind).map(item => item.actionKind), ['dock', 'models', 'dock'])
    const [latest, ...history] = current[locale].groups
    assert.equal(latest.id, 'desktop-7-0-0')
    assert.deepEqual(latest.entries.map(item => item.id), topics)
    assert.deepEqual(history, previous[locale].groups)
  }
})

test('the 7.1.0 development guide preserves the 7.0 feature cards and catalog', () => {
  const current = getReleaseGuide('7.1.0')
  const previous = getReleaseGuide('7.0.0')
  for (const locale of ['zh', 'en']) {
    assert.match(current[locale].title, /7\.1\.0/u)
    assert.deepEqual(current[locale].items, previous[locale].items)
    assert.deepEqual(current[locale].groups, previous[locale].groups)
  }
})

test('8.0 builds on the full 7.1 catalog with localized work system highlights', () => {
  const current = getReleaseGuide('8.0.4')
  const previous = getReleaseGuide('7.1.0')
  for (const locale of ['zh', 'en']) {
    assert.match(current[locale].title, /8\.0\.4/u)
    assert.match(current[locale].subtitle, /bai|proxy|代理/iu)
    assert.match(getReleaseGuide('8.0.3')[locale].title, /8\.0\.3/u)
    assert.match(getReleaseGuide('8.0.2')[locale].title, /8\.0\.2/u)
    assert.deepEqual(current[locale].items.map(item => item.id), ['work-home', 'trusted-delivery', 'local-apps', 'model-efficiency'])
    assert.deepEqual(current[locale].groups.slice(1), previous[locale].groups)
  }
})

test('9.0 explains continuity, keeps previous actions and includes the complete 8.0 catalog', () => {
  const current = getReleaseGuide('9.0.0')
  const previous = getReleaseGuide('8.0.4')
  for (const locale of ['zh', 'en']) {
    assert.equal(current[locale].title, 'DeepSeek Harness Desktop 9.0.0')
    assert.match(current[locale].subtitle, /Ctrl\+K/u)
    assert.deepEqual(current[locale].items.map(item => item.actionKind), previous[locale].items.map(item => item.actionKind))
    assert.deepEqual(current[locale].groups.slice(1), previous[locale].groups)
    const items = current[locale].items.map(item => item.description).join(' ')
    for (const word of locale === 'zh' ? ['草稿箱', '30 天', '分支', '外部助手'] : ['Drafts', '30 days', 'branch', 'external assistant']) assert.ok(items.includes(word), word)
  }
})

test('9.1 keeps 9.0 actions and history and explains startup, mobile search and file approvals', () => {
  const current = getReleaseGuide(manifest.version)
  const previous = getReleaseGuide('9.0.0')
  for (const locale of ['zh', 'en']) {
    assert.equal(current[locale].title, 'DeepSeek Harness Desktop 9.1.0')
    assert.deepEqual(current[locale].items.map(item => item.actionKind), previous[locale].items.map(item => item.actionKind))
    assert.deepEqual(current[locale].groups.slice(1), previous[locale].groups)
    const copy = current[locale].items.map(item => item.title + ' ' + item.description).join(' ')
    for (const word of locale === 'zh' ? ['鲸鱼', '手机', '搜索', '文件', '插件'] : ['whale', 'phone', 'search', 'file', 'plugin']) {
      assert.ok(copy.includes(word), word)
    }
  }
})

test('retired team profile migrates its switch and never returns on repeated composition', () => {
  const original = { custom: { keep: true }, dsh: { profile: { bundles: [AGENT_TEAM_PROFILE_BUNDLE, '@community/example'] } } }
  const migrated = createDesktopProfileManifest(original)
  assert.equal(migrated.dsh.profile.bundles.includes(AGENT_TEAM_PROFILE_BUNDLE), false)
  assert.equal(isAgentTeamProfileEnabled(migrated), true)
  assert.deepEqual(createDesktopProfileManifest(migrated), migrated)
  assert.deepEqual(migrated.custom, original.custom)
  assert.equal(migrated.dsh.profile.bundles.includes('@community/example'), true)
  assert.equal(original.dsh.profile.bundles.includes(AGENT_TEAM_PROFILE_BUNDLE), true)
})

test('explicit team disable takes precedence over a stale legacy bundle', () => {
  const next = createDesktopProfileManifest({ dsh: { profile: { desktopAgentTeamEnabled: false, bundles: [AGENT_TEAM_PROFILE_BUNDLE] } } })
  assert.equal(isAgentTeamProfileEnabled(next), false)
  assert.equal(next.dsh.profile.bundles.includes(AGENT_TEAM_PROFILE_BUNDLE), false)
})

test('context suite is pinned while existing memory and preferences remain installed', () => {
  assert.equal(manifest.dependencies['dsh-context'], '0.87.1')
  assert.equal(manifest.dependencies['dsh-context-memory'], '1.2.0')
  assert.equal(manifest.dependencies['dsh-prompt-customizer'], '2.2.0')
  assert.equal(manifest.dependencies['@ningbainb/dsh-memory'], 'workspace:*')
  assert.equal(manifest.dependencies['@ningbainb/dsh-personal-prompt'], 'workspace:*')
})

test('context suite is composed once and optional collection/customization starts disabled', () => {
  const profile = createDesktopProfileManifest()
  for (const name of ['dsh-context', 'dsh-context-memory', 'dsh-prompt-customizer']) {
    assert.equal(BUILTIN_BUNDLES.filter(item => item === name).length, 1)
    assert.equal(profile.dsh.profile.bundles.filter(item => item === name).length, 1)
  }
  const rows = parse(mergeDesktopPatch())
  assert.equal(rows.find(row => row.id === 'dsh-context-memory')?.disabled, true)
  assert.equal(rows.find(row => row.id === 'prompt-customizer')?.disabled, true)
})

test('changing global team switch updates only defaultEnabled in a preserved managed config', () => {
  const before = mergeDesktopPatch('', undefined, { agentTeamEnabled: false })
  const changed = before.replace('maxTasks: 256', 'maxTasks: 99')
  const next = parse(mergeDesktopPatch(changed, undefined, { agentTeamEnabled: true }))
  assert.deepEqual(next.find(row => row.id === 'agent-team').config, { maxTasks: 99, defaultEnabled: true })
})

test('minimal defaults apply to new installations and preserve ambiguous legacy defaults', () => {
  const fresh = createDesktopProfileManifest()
  assert.equal(fresh.dsh.profile.desktopDefaults, 'minimal-v2')
  const legacy = createDesktopProfileManifest({ name: 'existing-user', dsh: { profile: { bundles: [] } } })
  assert.equal(legacy.dsh.profile.desktopDefaults, 'legacy-preserved')
  assert.equal(createDesktopProfileManifest({}, { isNewInstallation: false }).dsh.profile.desktopDefaults, 'legacy-preserved')
  assert.equal(createDesktopProfileManifest({ dsh: { profile: { desktopDefaults: 'future-defaults' } } }).dsh.profile.desktopDefaults, 'future-defaults')
  const rows = parse(mergeDesktopPatch('', undefined, { minimalDefaults: true }))
  for (const id of ['pet', 'dafeiyu-pet']) assert.equal(rows.findLast(row => row.id === id)?.disabled, true)
  assert.deepEqual(rows.flatMap(row => row.insert ?? []).filter(row => row.id === 'live-stats'),
    [{ id: 'live-stats', name: '@ningbainb/dsh-live-stats' }])
  assert.ok(!rows.some(row => row.id === 'live-stats' && row.disabled === true))
  const saved = mergeDesktopPatch('', undefined, { minimalDefaults: true }) + '\n- id: pet\n  disabled: false\n'
  assert.equal(parse(mergeDesktopPatch(saved, undefined, { minimalDefaults: true })).findLast(row => row.id === 'pet').disabled, false)
  // Official plugin manager enables default-on bundle rows by deleting the disabled override from cordis.patch.yml.
  // Subsequent startups must NEVER re-insert disabled: true for user-enabled pets.
  const seeded = mergeDesktopPatch('', undefined, { minimalDefaults: true })
  assert.equal(mergeDesktopPatch(seeded, undefined, { minimalDefaults: true }), seeded)
  const enabledDafeiyu = seeded.replace(/- id: dafeiyu-pet\r?\n  disabled: true\r?\n?/u, '')
  const afterRestart = parse(mergeDesktopPatch(enabledDafeiyu, undefined, { minimalDefaults: true }))
  assert.equal(afterRestart.some(row => row.id === 'dafeiyu-pet' && row.disabled === true), false)
  assert.equal(afterRestart.findLast(row => row.id === 'pet')?.disabled, true)
})
