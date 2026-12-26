import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { cp, mkdtemp, mkdir, readFile, readdir, readlink, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { parse } from 'yaml'
import { composeEntries } from '../src/skill-market-sdk-adapter.mjs'
import { replaceMarketSkinState } from '../src/desktop-market-skin-state.mjs'
import { runtimeEntryPath } from '../src/runtime-controller.mjs'
import { desktopFamilyPackage, desktopPackageAliases } from '../src/desktop-package-identity.mjs'
import { desktopCandidateProfileName } from '../src/desktop-profile-identity.mjs'
import { RestoreProfileConflict } from '../src/profile-files.mjs'
import { withFileLock } from '../src/atomic-write-adapter.mjs'
import { readQqBotPatchEnabled, setQqBotProfileEnabled } from '../src/extensions/qqbot.mjs'

import {
  AGGREGATED_BUNDLES,
  AGENT_TEAM_PROFILE_BUNDLE,
  AGENT_TEAM_RUNTIME_PACKAGES,
  AGENT_TEAM_VERSION,
  BUILTIN_BUNDLES,
  BUILTIN_SKIN_IDS,
  beginAgentTeamProfileChange,
  confirmAgentTeamProfileChoice,
  classifyDesktopProfileBootstrapFailure,
  CODEX_PROVIDER_CONFLICTS,
  DESKTOP_PATCH_CONFIG,
  DESKTOP_PATCH_END,
  DESKTOP_SKIN_STATE_END,
  DESKTOP_SKIN_STATE_START,
  DESKTOP_PROFILE_FAILURE_CATEGORIES,
  DESKTOP_AGGREGATE_WORKSPACE_OVERRIDE_PACKAGES,
  DEPENDENCY_ONLY_BUNDLES,
  DESKTOP_PLUGIN_COMPAT_PACKAGES,
  DESKTOP_RUNTIME_OVERRIDE_PACKAGES,
  DESKTOP_PUBLISHED_OVERRIDE_PACKAGES,
  DESKTOP_SUPPORT_PACKAGES,
  DSH_BOOT_RUNTIME_PACKAGES,
  MANAGED_RUNTIME_PACKAGES,
  RETIRED_MANAGED_PACKAGES,
  createDesktopProfileManifest,
  ensureDesktopProfile,
  isDesktopProfileWriteConflict,
  isSemanticallyEmptyPatch,
  readAgentTeamProfileEnabled,
  mergeDesktopPatch,
  materializeFilesystemPath,
  packagePathSegments,
  resolveRuntimePackages,
  resolveDshCliPath,
  setAgentTeamProfileEnabled,
} from '../src/profile.mjs'

test('profile preparation projects settled QQ Bot credentials and preserves a pending binding patch', async t => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-desktop-qqbot-projection-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const profileDir = join(dshHome, 'profiles', 'desktop')
  const patchPath = join(profileDir, 'cordis.patch.yml')
  let settledCredentials = true
  const options = { dshHome, packageRoots: new Map(), resolveQqBotEnabled: () => settledCredentials }
  await ensureDesktopProfile(options)
  assert.equal(readQqBotPatchEnabled(await readFile(patchPath, 'utf8')), true)

  settledCredentials = undefined
  await setQqBotProfileEnabled({ dshHome, profileDir, enabled: false })
  await ensureDesktopProfile(options)
  assert.equal(readQqBotPatchEnabled(await readFile(patchPath, 'utf8')), false)

  settledCredentials = false
  await setQqBotProfileEnabled({ dshHome, profileDir, enabled: true })
  await ensureDesktopProfile(options)
  assert.equal(readQqBotPatchEnabled(await readFile(patchPath, 'utf8')), false)
})

test('profile preparation waits for committed changes to the desktop patch', async t => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-desktop-profile-patch-lock-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const profileDir = join(dshHome, 'profiles', 'desktop')
  await mkdir(profileDir, { recursive: true })
  const patchPath = join(profileDir, 'cordis.patch.yml')
  await writeFile(patchPath, '- id: original-plugin\n')
  const sampledCredentials = Promise.withResolvers()
  let preparing
  await withFileLock(patchPath, async () => {
    preparing = ensureDesktopProfile({ dshHome, packageRoots: new Map(), resolveQqBotEnabled: () => {
      sampledCredentials.resolve(true)
      return false
    } })
    const sampledEarly = await Promise.race([sampledCredentials.promise, delay(100, false)])
    await writeFile(patchPath, '- id: original-plugin\n- id: migrated-plugin\n')
    assert.equal(sampledEarly, false)
  })
  await preparing
  const patch = await readFile(patchPath, 'utf8')
  assert.match(patch, /id: migrated-plugin/u)
  assert.equal(readQqBotPatchEnabled(patch), false)
})

test('profile bootstrap recovers an incomplete skin marker and retains the following user settings and market block', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-desktop-incomplete-market-state-'))
  const profile = join(root, 'profiles', 'desktop')
  try {
    await mkdir(profile, { recursive: true })
    const patch = join(profile, 'cordis.patch.yml')
    await writeFile(patch, [
      '- id: before-market-marker',
      '  disabled: false',
      DESKTOP_SKIN_STATE_START,
      '- id: retained-profile-addon',
      '  config:',
      '    displayName: after the incomplete marker',
      DESKTOP_SKIN_STATE_START,
      '- id: "@scope/sunset"',
      '  disabled: false',
      '- id: "001"',
      '  disabled: true',
      '- id: "true"',
      '  disabled: true',
      DESKTOP_SKIN_STATE_END,
      '',
    ].join('\n'))

    await ensureDesktopProfile({ dshHome: root, packageRoots: new Map() })
    const text = await readFile(patch, 'utf8')
    assert.equal(text.split(DESKTOP_SKIN_STATE_START).length, 2)
    const rows = parse(text)
    assert.deepEqual(rows.find(row => row.id === 'before-market-marker'), { id: 'before-market-marker', disabled: false })
    assert.deepEqual(rows.find(row => row.id === 'retained-profile-addon'), {
      id: 'retained-profile-addon', config: { displayName: 'after the incomplete marker' },
    })
    assert.deepEqual(rows.find(row => row.id === '@scope/sunset'), { id: '@scope/sunset', disabled: false })
    assert.deepEqual(rows.find(row => row.id === '001'), { id: '001', disabled: true })
    assert.deepEqual(rows.find(row => row.id === 'true'), { id: 'true', disabled: true })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('Desktop mounts its nonblocking client HMR adapter after the official Web bundle', () => {
  const adapter = '@ningbainb/dsh-desktop-client-hmr'
  assert.equal(BUILTIN_BUNDLES.filter(name => name === adapter).length, 1)
  assert.ok(BUILTIN_BUNDLES.indexOf(adapter) > BUILTIN_BUNDLES.indexOf('@deepseek-ai/dsh-web-app'))
  const manifest = createDesktopProfileManifest()
  assert.equal(manifest.dsh.profile.bundles.filter(name => name === adapter).length, 1)
  assert.ok(manifest.dsh.profile.bundles.includes('@deepseek-ai/dsh-web-app'))
  assert.ok(MANAGED_RUNTIME_PACKAGES.includes(adapter), 'the mounted adapter must be materialized in the Runtime package closure')
  assert.ok(resolveRuntimePackages().has(adapter), 'the complete profile resolver must carry the adapter bytes')
  assert.deepEqual(parse(readFileSync(join(resolveRuntimePackages().get(adapter), 'cordis.patch.yml'), 'utf8')), [],
    'the bundle must opt in through the profile without a misleading SDK name-guard patch or duplicate insert')
})

test('Desktop keeps the aggregate update owner while disabling only duplicate embedded update routes', () => {
  const patch = parse(DESKTOP_PATCH_CONFIG)
  assert.equal(patch.find(row => row.id === 'web-ui-remote-web-ui')?.config?.embeddedUpdateRoutes, false)
  assert.notEqual(patch.find(row => row.id === 'web-ui-remote-web-ui')?.disabled, true)
  assert.notEqual(patch.find(row => row.id === 'web-ui-update')?.disabled, true)
  const roots = resolveRuntimePackages(['@linxin666/dsh-web-all'])
  const aggregate = parse(readFileSync(join(roots.get('@linxin666/dsh-web-all'), 'cordis.patch.yml'), 'utf8'))
  const rows = aggregate.flatMap(row => row.insert ?? [])
  assert.equal(rows.filter(row => row.id === 'web-ui-update' && row.config?.plugin === '@linxin666/dsh-update').length, 1)
  assert.equal(rows.filter(row => row.id === 'web-ui-remote-web-ui' && row.config?.plugin === '@linxin666/dsh-remote-web-ui').length, 1)
})

test('published rc.2 Web aggregate cannot silently remove Desktop-only profile rows', () => {
  const legacy = '@ningbainb/dsh-web-ui-all'
  const alpha = '@linxin666/dsh-web-all'
  const roots = resolveRuntimePackages([legacy, alpha])
  const patchRows = (packageName) => parse(readFileSync(join(roots.get(packageName), 'cordis.patch.yml'), 'utf8'))
  const insertIds = rows => rows.flatMap(row => (row.insert ?? []).map(insert => insert.id))
  const legacyIds = new Set(insertIds(patchRows(legacy)))
  const alphaIds = new Set(insertIds(patchRows(alpha)))
  const desktopOnly = [
    'user-scope',
    'ui-model-preferences',
    'data-location',
    'agent-inbox',
    'llm-antigravity',
    'personal-prompt',
    'local-search',
    'checkpoints',
    'memory',
    'web-ui-mode-switcher',
    'live-stats',
    'web-ui-dsh-aionui-panel',
    'web-ui-chat-recovery',
    'web-ui-desktop-launcher',
    'web-ui-describe-image',
    'chat-artifacts',
    'council',
    'win-control',
    'windows-mcp-bridge',
    'fast-ops',
    'privacy-shield',
    'doc-ingest',
    'utility-kit',
    'im-hub',
    'particle-theme',
    'ui-web-ui-compat',
  ]
  const legacyAliases = {
    'ui-web-ui-settings': 'desktop-web-ui-settings',
    'ui-dsh-aionui-panel': 'web-ui-dsh-aionui-panel',
    'ui-mode-switcher': 'web-ui-mode-switcher',
    'ui-chat-recovery': 'web-ui-chat-recovery',
    'desktop-launcher': 'web-ui-desktop-launcher',
    'describe-image': 'web-ui-describe-image',
    liangshen: 'web-ui-liangshen',
    'remote-web-ui': 'web-ui-remote-web-ui',
    'ui-plugin-manager': 'web-ui-plugin-manager',
    'ui-community-plugins': 'web-ui-community-plugins',
    'ui-skin-center': 'web-ui-skin-center',
  }
  assert.equal(legacyIds.size, 36)
  assert.equal(BUILTIN_BUNDLES.filter(name => name === legacy || name === alpha).length, 1,
    'the two aggregate patches reuse loader IDs and must not be mounted together')
  const active = BUILTIN_BUNDLES.includes(alpha) ? alpha : legacy
  const managedIds = insertIds(parse(DESKTOP_PATCH_CONFIG))
  const activeIds = insertIds(patchRows(active))
  const managedOverrides = parse(DESKTOP_PATCH_CONFIG)
  assert.equal(managedOverrides.find(row => row.id === 'web-ui-settings')?.disabled, true,
    'the upstream folded settings client must not duplicate the Desktop settings root')
  assert.ok(managedIds.includes('desktop-web-ui-settings'), 'Desktop mounts its settings document as a direct client entry')
  for (const [upstreamId, desktopId, packageName] of [
    ['web-ui-task-board', 'ui-task-board', '@ningbainb/dsh-client-ui-task-board'],
    ['web-ui-git-graph', 'ui-git-graph', '@ningbainb/dsh-client-ui-git-graph'],
    ['web-ui-pet', 'pet', '@linxin666/dsh-pet'],
    ['web-ui-ssh', 'ssh', '@ningbainb/dsh-ssh'],
  ]) {
    assert.equal(managedOverrides.find(row => row.id === upstreamId)?.disabled, true,
      `${upstreamId} must not mix an upstream client with Desktop-only Host routes`)
    assert.equal(managedOverrides.flatMap(row => row.insert ?? []).find(row => row.id === desktopId)?.name,
      packageName, `${desktopId} preserves the 4.1 loader ID and user disable override`)
  }
  assert.equal(managedOverrides.find(row => row.id === 'web-ui-ssh')?.disabled, true,
    'the upstream five-tab SSH client must not replace the Desktop six-tab client')
  for (const id of ['web-ui-liangshen']) {
    assert.equal(patchRows(alpha).find(row => row.id === id)?.disabled, true, `${id} must be opt-in upstream`)
    assert.equal(managedOverrides.find(row => row.id === id)?.disabled, false,
      `${id} was enabled in 4.1 and must remain available after upgrade`)
  }
  for (const id of desktopOnly) {
    assert.equal(activeIds.filter(row => row === id).length + managedIds.filter(row => row === id).length, 1,
      `Desktop-owned row ${id} must survive the aggregate switch exactly once`)
  }
  if (active === alpha) {
    for (const originalId of legacyIds) {
      const id = legacyAliases[originalId] ?? originalId
      assert.equal(activeIds.filter(row => row === id).length + managedIds.filter(row => row === id).length, 1,
        `Legacy feature ${originalId} remains mounted exactly once as ${id}`)
    }
    assert.equal(managedOverrides.flatMap(row => row.insert ?? []).find(row => row.id === 'web-ui-describe-image')?.name,
      '@ningbainb/dsh-tool-describe-image')
    const patch = parse(DESKTOP_PATCH_CONFIG)
    for (const [id, directBundle] of [
      ['web-ui-model-capabilities', '@linxin666/dsh-client-ui-model-capabilities'],
      ['web-ui-usage', '@linxin666/dsh-usage'],
      ['web-ui-session-archive', '@linxin666/dsh-session-archive'],
    ]) {
      assert.ok(BUILTIN_BUNDLES.includes(directBundle), `${directBundle} retains the 4.1 entry`)
      assert.equal(patch.find(row => row.id === id)?.disabled, true,
        `${id} must not mount a duplicate host plugin before its saved state migrates`)
    }
    assert.equal(JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).dependencies['@linxin666/dsh-session-archive'],
      '0.4.4',
      'the direct archive entry must use the rc.2-compatible settings section')
  }
})

test('upgrades canonical and legacy Desktop manifests, YAML name guards and Node imports once', async t => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-workspace-name-upgrade-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const { profileDir } = await ensureDesktopProfile({ dshHome, packageRoots: new Map() })
  const packageFile = join(profileDir, 'package.json')
  const profileFile = join(profileDir, 'cordis.patch.yml')
  const homeFile = join(dshHome, 'cordis.patch.yml')
  const legacy = '@linxin666/dsh-desktop-compat'
  const canonical = desktopPackageAliases[legacy]
  assert.equal(canonical, '@ningbainb/dsh-desktop-compat')
  const source = resolveRuntimePackages([canonical]).get(canonical)
  const roots = new Map([[legacy, 'unused-stale-path'], [canonical, source]])
  const previous = JSON.parse(await readFile(packageFile, 'utf8'))
  previous.dependencies = { [legacy]: '0.1.0', [canonical]: '0.1.1' }
  previous.dsh.profile.bundles.push(legacy, canonical)
  previous.dsh.profile.desktopOptionalPlugins = { [legacy]: true, [canonical]: false, untouched: true }
  await writeFile(packageFile, JSON.stringify(previous))
  const userPatch = "- id: desktop-session-recovery\n  name: '" + legacy + "/session-recovery'\n  disabled: true\n"
  await writeFile(profileFile, await readFile(profileFile, 'utf8') + '\n' + userPatch)
  await writeFile(homeFile, "- id: retained\n  name: &old '" + legacy + "'\n  config: { savedName: *old }\n")
  const result = await ensureDesktopProfile({ dshHome, packageRoots: roots })
  assert.equal(result.manifest.dsh.profile.bundles.filter(name => name === canonical).length, 1)
  assert.equal(result.manifest.dsh.profile.bundles.includes(legacy), false)
  assert.equal(Object.hasOwn(result.manifest.dependencies, legacy), false)
  assert.equal(result.manifest.dsh.profile.desktopOptionalPlugins[canonical], false)
  assert.equal(Object.hasOwn(result.manifest.dsh.profile.desktopOptionalPlugins, legacy), false)
  const require = createRequire(packageFile)
  assert.equal(require.resolve(legacy + '/package.json'), require.resolve(canonical + '/package.json'))
  assert.deepEqual(parse(await readFile(profileFile, 'utf8')).findLast(row => row.id === 'desktop-session-recovery'),
    { id: 'desktop-session-recovery', name: canonical + '/session-recovery', disabled: true })
  assert.deepEqual(parse(await readFile(homeFile, 'utf8')), [{ id: 'retained', name: canonical, config: { savedName: legacy } }])
  assert.equal((await ensureDesktopProfile({ dshHome, packageRoots: roots })).changed, false)
  assert.equal(desktopFamilyPackage('@ningbainb/dsh-pet'), '@linxin666/dsh-pet')
  assert.equal(desktopFamilyPackage('@ningbainb/dsh-liangshen'), '@linxin666/dsh-liangshen')
  assert.equal(desktopFamilyPackage('@linxin666/dsh-skins'), '@linxin666/dsh-skins')
})

for (const variant of ['stock', 'profile-override', 'home-override', 'modified-managed', 'unversioned']) {
  test(`upgrades the prior live-stats default while preserving ${variant} profile intent`, async t => {
    const dshHome = await mkdtemp(join(tmpdir(), 'dsh-plugin-defaults-'))
    t.after(() => rm(dshHome, { recursive: true, force: true }))
    const options = { dshHome, packageRoots: new Map() }
    const { profileDir, manifest } = await ensureDesktopProfile(options)
    const profilePath = join(profileDir, 'cordis.patch.yml')
    const homePath = join(dshHome, 'cordis.patch.yml')
    const previous = await readFile(profilePath, 'utf8')
    const oldDefault = '- id: live-stats\n  disabled: true\n'
    const modified = variant === 'modified-managed' ? '  config: { keepMe: true }\n' : ''
    const userOverride = "- id: live-stats\n  name: '@linxin666/dsh-live-stats'\n  disabled: true\n"
    await writeFile(profilePath, previous.replace(oldDefault, '').replace(DESKTOP_PATCH_END, oldDefault + modified + DESKTOP_PATCH_END)
      + (variant === 'profile-override' ? userOverride : ''))
    await writeFile(homePath, variant === 'home-override' ? userOverride : '[]\n')
    if (variant === 'unversioned') delete manifest.dsh.profile.desktopDefaults
    else manifest.dsh.profile.desktopDefaults = 'minimal-v1'
    await writeFile(join(profileDir, 'package.json'), JSON.stringify(manifest))

    const refreshed = await ensureDesktopProfile(options)
    assert.equal(refreshed.manifest.dsh.profile.desktopDefaults, variant === 'unversioned' ? 'legacy-preserved' : 'minimal-v2')
    const profileRows = parse(await readFile(profilePath, 'utf8'))
    const homeRows = parse(await readFile(homePath, 'utf8'))
    const overrides = [...profileRows, ...homeRows].filter(row => row.id === 'live-stats')
    const expected = { id: 'live-stats', disabled: true }
    if (variant.endsWith('-override')) expected.name = '@ningbainb/dsh-live-stats'
    if (modified) expected.config = { keepMe: true }
    assert.deepEqual(overrides, variant === 'stock' ? [] : [expected])
    assert.equal((await ensureDesktopProfile(options)).changed, false)

    if (variant === 'stock') {
      await writeFile(profilePath, (await readFile(profilePath, 'utf8')).replace(DESKTOP_PATCH_END, oldDefault + DESKTOP_PATCH_END))
      await ensureDesktopProfile(options)
      assert.deepEqual(parse(await readFile(profilePath, 'utf8')).filter(row => row.id === 'live-stats'), [expected])
    }
  })
}

test('nbfast upgrades both legacy package identities to one mount and preserves tagged settings in profile and home', async () => {
  const dshHome = await mkdtemp(join(tmpdir(), 'nbfast-profile-upgrade-'))
  const current = '@ningbainb/nbfast'
  const legacy = '@ningbainb/dsh-fast-ops'
  const older = '@linxin666/dsh-fast-ops'
  try {
    const { profileDir } = await ensureDesktopProfile({ dshHome, packageRoots: new Map() })
    const profileFile = join(profileDir, 'cordis.patch.yml')
    const manifestFile = join(profileDir, 'package.json')
    const homeFile = join(dshHome, 'cordis.patch.yml')
    const base = await readFile(profileFile, 'utf8')
    const oldManaged = base.replace(`name: '${current}'`, `name: '${legacy}'\n      config: { maxCachedRefs: 13 }`)
    assert.notEqual(oldManaged, base)
    await writeFile(profileFile, oldManaged + `\n- insert: [{ id: personal-fast, name: '${legacy}' }]\n- id: fast-ops\n  name: '${older}'\n  disabled: true\n`)
    await writeFile(homeFile, `# Keep project settings\n- insert:\n    - id: fast-ops\n      name: '${older}' # preserve owner annotation\n      config:\n        retained: !!js process.env.TEST_SETTING\n    - id: unrelated\n      name: another-plugin\n      config: { name: '${legacy}' }\n- id: personal-fast\n  disabled: false\n`)
    const manifest = JSON.parse(await readFile(manifestFile, 'utf8'))
    manifest.dependencies = { [legacy]: '0.1.0', [older]: '0.1.0', 'other-plugin': '1.0.0' }
    manifest.dsh.profile.bundles.push(legacy, older, 'other-plugin')
    await writeFile(manifestFile, JSON.stringify(manifest))
    const opts = { dshHome, packageRoots: new Map([[legacy, '/never-linked'], [older, '/never-linked']]) }
    const refreshed = await ensureDesktopProfile(opts)
    assert.deepEqual(refreshed.manifest.dependencies, { 'other-plugin': '1.0.0' })
    assert.deepEqual(refreshed.manifest.dsh.profile.bundles.slice(-1), ['other-plugin'])
    for (const name of [legacy, older, current]) assert.ok(!refreshed.manifest.dsh.profile.bundles.includes(name))
    const home = await readFile(homeFile, 'utf8')
    assert.match(home, /!!js process\.env\.TEST_SETTING/u)
    assert.match(home, /# Keep project settings/u)
    assert.match(home, /# preserve owner annotation/u)
    const operations = [...parse(await readFile(profileFile, 'utf8')), ...parse(home)]
    const mounts = operations.flatMap(row => row.insert ?? [])
    assert.deepEqual(mounts.filter(row => row.id === 'fast-ops'), [{ id: 'fast-ops', name: current, config: { maxCachedRefs: 13 } }])
    assert.ok(operations.some(row => row.id === 'fast-ops' && row.disabled === true))
    assert.ok(operations.some(row => row.id === 'fast-ops' && row.disabled === false))
    assert.ok(operations.some(row => row.id === 'fast-ops' && row.config?.retained === 'process.env.TEST_SETTING'))
    assert.equal(mounts.find(row => row.id === 'unrelated').config.name, legacy)
    assert.equal((await ensureDesktopProfile(opts)).changed, false)
  } finally {
    await rm(dshHome, { recursive: true, force: true })
  }
})

test('nbfast preserves group-scoped mounts and unrelated settings when loader IDs overlap', () => {
  const legacy = '@ningbainb/dsh-fast-ops'
  const current = '@ningbainb/nbfast'
  const source = `
- insert:
    - { id: shared, name: '${legacy}' }
    - { id: shared, name: other-plugin }
    - { id: nested, name: 'cordis:group', group: true, disabled: true, config: [{ id: child, name: '${legacy}' }] }
- id: nested
  config: [{ id: child, name: '${legacy}' }]
- { id: shared, disabled: true }
- { id: shared, name: '${legacy}', disabled: false }
- { id: child, name: '${legacy}', disabled: true }
`
  const merged = mergeDesktopPatch(source)
  const rows = parse(merged)
  const root = rows.flatMap(row => row.insert ?? [])
  assert.equal(root.find(row => row.id === 'nested').config[0].name, current)
  assert.deepEqual(rows.find(row => row.id === 'nested').config, [{id:'child', name:current}])
  assert.ok(root.find(row => row.id === 'nested').disabled)
  assert.ok(rows.some(row => row.id === 'shared' && row.disabled))
  assert.ok(rows.some(row => row.id === 'child' && row.name === current && row.disabled))
  assert.ok(rows.some(row => row.id === 'fast-ops' && row.name === current && row.disabled === false))
  assert.equal(mergeDesktopPatch(merged), merged)
})

test('4.4 loader aliases preserve saved config and disable choices across repeated refreshes', () => {
  for (const [previous, current] of [
    ['ui-web-ui-settings', 'desktop-web-ui-settings'],
    ['ui-dsh-aionui-panel', 'web-ui-dsh-aionui-panel'],
    ['ui-mode-switcher', 'web-ui-mode-switcher'],
    ['ui-chat-recovery', 'web-ui-chat-recovery'],
    ['desktop-launcher', 'web-ui-desktop-launcher'],
    ['describe-image', 'web-ui-describe-image'],
    ['liangshen', 'web-ui-liangshen'],
    ['remote-web-ui', 'web-ui-remote-web-ui'],
    ['ui-plugin-manager', 'web-ui-plugin-manager'],
    ['ui-community-plugins', 'web-ui-community-plugins'],
    ['ui-skin-center', 'web-ui-skin-center'],
  ]) {
    const saved = `- id: ${previous}\n  disabled: true\n  config:\n    retainedOption: preserved\n`
    const merged = mergeDesktopPatch(saved)
    const rows = parse(merged)
    const override = rows.findLast(row => row.id === current)
    assert.equal(override?.disabled, true, previous)
    assert.deepEqual(override?.config, { retainedOption: 'preserved' }, previous)
    assert.deepEqual(rows.filter(row => row.id === previous), previous === 'ui-plugin-manager'
      ? [{ id: 'ui-plugin-manager', name: '@deepseek-ai/dsh-client-ui-plugin-manager' }]
      : [], previous)
    assert.equal(mergeDesktopPatch(merged), merged, previous)
  }
})

test('candidate native plugin-manager mounts migrate to the existing official entry without losing options', () => {
  for (const sibling of ['', "    - id: retained-community\n      name: '@community/retained'\n"]) {
    const source = "- insert:\n    - id: ui-plugin-manager-native-desktop\n      name: '@deepseek-ai/dsh-client-ui-plugin-manager'\n      disabled: true\n      config:\n        preserved: !!js process.env.DSH_RETAINED_OPTION\n" + sibling
    const merged = mergeDesktopPatch(source)
    const rows = parse(merged)
    assert.equal(rows.some(row => row.insert?.some(entry => entry.id === 'ui-plugin-manager-native-desktop')), false)
    const override = rows.findLast(row => row.id === 'ui-plugin-manager')
    assert.equal(override.name, '@deepseek-ai/dsh-client-ui-plugin-manager')
    assert.equal(override.disabled, true)
    assert.equal(override.config.preserved, 'process.env.DSH_RETAINED_OPTION')
    assert.match(merged, /preserved: !!js process\.env\.DSH_RETAINED_OPTION/u)
    assert.equal(rows.some(row => row.insert?.some(entry => entry.id === 'retained-community')), Boolean(sibling))
    assert.equal(mergeDesktopPatch(merged), merged)
  }
})

test('4.1 user disable overrides for reused aggregate row IDs remain later than Desktop defaults', () => {
  const existing = '- id: web-ui-liangshen\n  disabled: true\n- id: web-ui-ssh\n  disabled: true\n- id: ui-task-board\n  disabled: true\n- id: ui-git-graph\n  disabled: true\n- id: pet\n  disabled: true\n'
  const rows = parse(mergeDesktopPatch(existing))
  for (const id of ['web-ui-liangshen']) {
    assert.deepEqual(rows.filter(row => row.id === id).map(row => row.disabled), [false, true])
  }
  assert.deepEqual(rows.filter(row => row.id === 'web-ui-ssh').map(row => row.disabled), [true])
  assert.deepEqual(rows.filter(row => row.id === 'ssh').map(row => row.disabled), [true])
  for (const id of ['ui-task-board', 'ui-git-graph', 'pet']) {
    const mountedAt = rows.findIndex(row => row.insert?.some(insert => insert.id === id))
    const disabledAt = rows.findIndex(row => row.id === id && row.disabled === true)
    assert.ok(mountedAt >= 0 && disabledAt > mountedAt, `${id} must retain the 4.1 user disable override`)
  }
})

test('4.1 SSH enable and config move to the preserved Desktop SSH row without re-enabling the upstream client', () => {
  const rows = parse(mergeDesktopPatch('- id: web-ui-ssh\n  disabled: false\n  config:\n    announceToAgent: false\n'))
  assert.deepEqual(rows.filter(row => row.id === 'web-ui-ssh').map(row => row.disabled), [true])
  assert.deepEqual(rows.filter(row => row.id === 'ssh' && row.disabled === false).map(row => row.config), [
    { announceToAgent: false },
  ])
})


test('Chat Recovery registers a stable rc.2 turn-tail list entry', () => {
  const root = resolveRuntimePackages().get('@linxin666/dsh-chat-recovery')
  const client = readFileSync(join(root, 'lib/client.js'), 'utf8')
  assert.match(client,
    /ctx\.slots\.register\(\{\s*name: "conversation\.chat\.turnTail",\s*id: "chat-recovery"/u)
})

test('Desktop aggregate ships the current conversation navigator build', async () => {
  const root = resolveRuntimePackages(['@ningbainb/dsh-web-ui-all']).get('@ningbainb/dsh-web-ui-all')
  const shipped = readFileSync(join(root, 'lib/client.js'), 'utf8').replaceAll('\r\n', '\n')
  const workspaceRoot = resolve(import.meta.dirname, '../../../packages/dsh-web-ui-all')
  const workspace = readFileSync(join(workspaceRoot, 'lib/client.js'), 'utf8')
  assert.ok(workspace.includes('function positionNavigator('), 'workspace build contains composer avoidance')
  // Compare the full shipped client bundle with a fresh production build.
  // This retains every navigator operation even when minification removes
  // source-region comments.
  const temporary = await mkdtemp(join(tmpdir(), 'dsh-navigator-build-'))
  try {
    const require = createRequire(import.meta.url)
    const compiler = join(dirname(require.resolve('tsdown/package.json')), 'dist/run.mjs')
    const built = spawnSync(process.execPath, [compiler, '--out-dir', temporary], {
      cwd: workspaceRoot, encoding: 'utf8', windowsHide: true, timeout: 30_000,
    })
    assert.equal(built.status, 0, built.stderr || String(built.error ?? 'navigator comparison build failed'))
    const rebuilt = (await readFile(join(temporary, 'client.js'), 'utf8')).replaceAll('\r\n', '\n')
    assert.ok(rebuilt.includes('function positionNavigator('), 'fresh source build contains composer avoidance')
    assert.equal(shipped, rebuilt, 'shipped aggregate client must exactly match the current production build')
  } finally {
    await rm(temporary, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

function aggregateLoaderPackageNames(source) {
  const packageNames = new Set()
  const visit = (value) => {
    if (Array.isArray(value)) {
      for (const entry of value) visit(entry)
      return
    }
    if (value === null || typeof value !== 'object') return
    if (typeof value.id === 'string' && typeof value.name === 'string') {
      const parts = value.name.split('/')
      packageNames.add(value.name.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0])
    }
    for (const entry of Object.values(value)) visit(entry)
  }
  visit(parse(source))
  return [...packageNames].toSorted()
}

test('profile bootstrap failure classification is bounded and follows wrapped causes', () => {
  const invalid = Object.assign(new Error('invalid profile'), {
    code: 'desktop-profile-bootstrap-invalid',
  })
  const wrapped = new Error('provider operation failed', { cause: invalid })
  assert.equal(
    classifyDesktopProfileBootstrapFailure(wrapped),
    DESKTOP_PROFILE_FAILURE_CATEGORIES.PROFILE_REPAIRABLE,
  )
  for (const code of ['EACCES', 'EPERM']) {
    assert.equal(
      classifyDesktopProfileBootstrapFailure(Object.assign(new Error('permission'), { code })),
      DESKTOP_PROFILE_FAILURE_CATEGORIES.PERMISSION_FAILURE,
    )
  }
  assert.equal(
    classifyDesktopProfileBootstrapFailure(
      Object.assign(new Error('installation incomplete'), { code: 'DSH_DESKTOP_INSTALLATION_INCOMPLETE' }),
    ),
    DESKTOP_PROFILE_FAILURE_CATEGORIES.INSTALLATION_FAILURE,
  )
  assert.equal(
    classifyDesktopProfileBootstrapFailure(new Error('unknown')),
    DESKTOP_PROFILE_FAILURE_CATEGORIES.UNKNOWN_FATAL,
  )
})

test('profile rebuild distinguishes an active writer or changed manifest from a damaged profile', () => {
  const busy = Object.assign(new Error('binding is locked'), { code: 'FILE_LOCK_TIMEOUT' })
  assert.equal(isDesktopProfileWriteConflict(new Error('wrapped', { cause: busy })), true)
  assert.equal(isDesktopProfileWriteConflict(new RestoreProfileConflict('manifest changed')), true)
  assert.equal(isDesktopProfileWriteConflict(Object.assign(new Error('invalid profile'), {
    code: 'desktop-profile-bootstrap-invalid',
  })), false)
})

test('packaged paths point at physical asar-unpacked files', () => {
  assert.equal(
    materializeFilesystemPath('C:\\app\\resources\\app.asar\\node_modules\\pkg'),
    'C:\\app\\resources\\app.asar.unpacked\\node_modules\\pkg',
  )
  assert.equal(materializeFilesystemPath('C:\\workspace\\node_modules\\pkg'), 'C:\\workspace\\node_modules\\pkg')
})

test('package path validation accepts NPM names and rejects path input', () => {
  assert.deepEqual(packagePathSegments('@deepseek-ai/dsh-pet'), ['@deepseek-ai', 'dsh-pet'])
  assert.deepEqual(packagePathSegments('plain-package'), ['plain-package'])
  for (const value of ['', '../escape', '@scope', '@scope/pkg/extra', 'file:package']) {
    assert.throws(() => packagePathSegments(value), /package name/)
  }
})

test('profile manifest preserves community bundles after managed bundles', () => {
  const manifest = createDesktopProfileManifest({
    dependencies: { '@community/example': '1.2.3' },
    dsh: { profile: { bundles: ['@community/example', '@deepseek-ai/dsh-base'] } },
  })

  assert.deepEqual(manifest.dsh.profile.bundles, [...BUILTIN_BUNDLES, '@community/example'])
  assert.equal(manifest.dependencies['@community/example'], '1.2.3')
  assert.equal(manifest.name, 'dsh-profile-desktop')
})

test('profile manifest preserves versionless historical fields, dependency specs, and user bundle order', () => {
  const existing = {
    name: 'dsh-profile-desktop',
    private: false,
    type: 'module',
    scripts: {
      prepare: 'node user-prepare.mjs',
      custom: 'node custom.mjs',
    },
    pnpm: {
      overrides: {
        react: '18.3.1',
      },
      onlyBuiltDependencies: ['sharp'],
    },
    dependencies: {
      '@user/local-link': 'link:C:/plugins/local-link',
      '@user/file-plugin': 'file:../file-plugin',
      '@user/workspace-plugin': 'workspace:*',
      '@user/git-plugin': 'git+https://example.invalid/user/plugin.git#main',
      '@user/old-plugin': '1.4.2',
    },
    optionalDependencies: {
      '@user/optional': '^2.0.0',
    },
    dsh: {
      customRuntimeField: { enabled: true },
      profile: {
        label: '用户自己的桌面配置',
        bundles: [
          '@user/local-link',
          '@user/old-plugin',
          '@user/local-link',
        ],
      },
    },
    userMetadata: {
      source: 'historical-versionless-profile',
    },
  }

  const result = createDesktopProfileManifest(existing)

  assert.equal(Object.hasOwn(result, 'version'), false)
  assert.equal(result.name, 'dsh-profile-desktop')
  assert.equal(result.private, true)
  assert.equal(result.type, existing.type)
  assert.deepEqual(result.scripts, existing.scripts)
  assert.deepEqual(result.pnpm, existing.pnpm)
  assert.deepEqual(result.optionalDependencies, existing.optionalDependencies)
  assert.deepEqual(result.userMetadata, existing.userMetadata)
  assert.deepEqual(result.dependencies, existing.dependencies)
  assert.equal(result.dsh.customRuntimeField, existing.dsh.customRuntimeField)
  assert.equal(result.dsh.profile.label, existing.dsh.profile.label)
  assert.deepEqual(result.dsh.profile.bundles, [
    ...BUILTIN_BUNDLES,
    '@user/local-link',
    '@user/old-plugin',
  ])
})

test('builtins mode uses the same Home but a separate profile with no user bundles or dependencies', async () => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-desktop-profile-mode-'))
  const fullProfileDir = join(dshHome, 'profiles', 'desktop')
  try {
    await mkdir(fullProfileDir, { recursive: true })
    const original = {
      name: 'historical-profile',
      dependencies: { '@user/plugin': 'link:C:/user/plugin' },
      dsh: { profile: { bundles: ['@user/plugin'] } },
      userField: { preserved: true },
    }
    await writeFile(join(fullProfileDir, 'package.json'), `${JSON.stringify(original, null, 2)}\n`)

    const builtins = await ensureDesktopProfile({ dshHome, packageRoots: new Map(), mode: 'builtins' })
    assert.equal(builtins.profileDir, join(dshHome, 'profiles', 'desktop-builtins'))
    assert.deepEqual(builtins.manifest.dependencies, {})
    assert.deepEqual(builtins.manifest.dsh.profile.bundles, BUILTIN_BUNDLES)
    assert.equal('userField' in builtins.manifest, false)
    const workspace = await readFile(join(builtins.profileDir, 'pnpm-workspace.yaml'), 'utf8')
    assert.match(workspace, /nodeLinker:\s*hoisted/u)
    assert.doesNotMatch(workspace, /nodeLinker:\s*isolated/u)
    assert.deepEqual(JSON.parse(await readFile(join(fullProfileDir, 'package.json'), 'utf8')), original)
  } finally {
    await rm(dshHome, { recursive: true, force: true })
  }
})

test('profile mode names are bounded and repair mode has its own managed directory', async () => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-desktop-profile-repair-mode-'))
  try {
    const repair = await ensureDesktopProfile({ dshHome, packageRoots: new Map(), mode: 'repair' })
    assert.equal(repair.profileDir, join(dshHome, 'profiles', 'desktop-repair'))
    assert.deepEqual(repair.manifest.dependencies, {})
    assert.deepEqual(repair.manifest.dsh.profile.bundles, ['@ningbainb/dsh-desktop-repair'])
    assert.equal(await readFile(join(repair.profileDir, 'cordis.patch.yml'), 'utf8'), '[]\n')
    await assert.rejects(
      ensureDesktopProfile({ dshHome, packageRoots: new Map(), mode: 'isolated' }),
      /profile mode/u,
    )
    for (const mode of ['builtins', 'repair']) {
      await assert.rejects(
        ensureDesktopProfile({ dshHome, packageRoots: new Map(), mode, profileName: 'desktop' }),
        /managed fallback profile name cannot be overridden/u,
      )
    }
  } finally {
    await rm(dshHome, { recursive: true, force: true })
  }
})

test('repair candidate fingerprints name an isolated full profile on disk', async t => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-desktop-profile-candidate-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const fingerprint = '0123456789abcdef'.repeat(4)
  const profileName = desktopCandidateProfileName(fingerprint)
  assert.equal(profileName, 'desktop-candidate-0123456789abcdef')
  const result = await ensureDesktopProfile({ dshHome, packageRoots: new Map(), mode: 'full', profileName })
  assert.equal(result.profileDir, join(dshHome, 'profiles', 'desktop-candidate-0123456789abcdef'))
  assert.deepEqual(result.manifest.dsh.profile.bundles, BUILTIN_BUNDLES)
  await assert.rejects(readFile(join(dshHome, 'profiles', 'desktop', 'package.json')), { code: 'ENOENT' })
  for (const invalid of [fingerprint.slice(0, 15), fingerprint.toUpperCase(), '../' + fingerprint]) {
    assert.throws(() => desktopCandidateProfileName(invalid), /candidate profile name is invalid/u)
  }
})

test('host-only repair bundle remains dormant in the normal full profile', () => {
  const manifest = createDesktopProfileManifest({
    dsh: { profile: { bundles: ['@ningbainb/dsh-desktop-repair', '@user/plugin'] } },
  })
  assert.equal(manifest.dsh.profile.bundles.includes('@ningbainb/dsh-desktop-repair'), false)
  assert.equal(manifest.dsh.profile.bundles.includes('@user/plugin'), true)
})

test('profile manifest removes bundles already supplied by the web UI aggregate', () => {
  const manifest = createDesktopProfileManifest({
    dependencies: {
      '@community/example': '1.2.3',
      '@ningbainb/dsh-client-ui-aionui-panel': '0.1.2',
    },
    dsh: {
      profile: {
        bundles: [
          '@ningbainb/dsh-client-ui-aionui-panel',
          '@ningbainb/dsh-client-ui-git-graph',
          '@ningbainb/dsh-client-ui-mode-switcher',
          '@ningbainb/dsh-client-ui-task-board',
          '@linxin666/dsh-client-ui-skin-center',
          '@linxin666/dsh-skins',
          '@community/example',
        ],
      },
    },
  })

  assert.deepEqual(manifest.dsh.profile.bundles, [...BUILTIN_BUNDLES, '@community/example'])
  assert.equal(manifest.dependencies['@ningbainb/dsh-client-ui-aionui-panel'], '0.1.2')
  assert.equal(AGGREGATED_BUNDLES.includes('@ningbainb/dsh-client-ui-aionui-panel'), true)
  assert.equal(AGGREGATED_BUNDLES.includes('@ningbainb/dsh-client-ui-git-graph'), true)
  assert.equal(AGGREGATED_BUNDLES.includes('@linxin666/dsh-client-ui-community-plugins'), true)
  assert.equal(AGGREGATED_BUNDLES.includes('@ningbainb/dsh-client-ui-mode-switcher'), false)
  assert.equal(BUILTIN_BUNDLES.includes('@linxin666/dsh-client-ui-skill-explorer'), true)
  assert.equal(AGGREGATED_BUNDLES.includes('@linxin666/dsh-client-ui-skill-explorer'), false)
  assert.equal(AGGREGATED_BUNDLES.includes('@linxin666/dsh-client-ui-skin-center'), true)
  assert.equal(AGGREGATED_BUNDLES.includes('@linxin666/dsh-liangshen'), true)
  assert.equal(AGGREGATED_BUNDLES.includes('@ningbainb/dsh-tool-describe-image'), true)
  assert.equal(AGGREGATED_BUNDLES.includes('@ningbainb/dsh-chat-artifacts'), true)
  assert.equal(MANAGED_RUNTIME_PACKAGES.includes('@linxin666/dsh-web-ui-compat'), false)
  assert.equal(MANAGED_RUNTIME_PACKAGES.includes('@linxin666/dsh-client-ui-skin-harbor'), false)
  assert.equal(MANAGED_RUNTIME_PACKAGES.includes('@linxin666/dsh-client-ui-skin-qq2006'), false)
  assert.equal(BUILTIN_SKIN_IDS.includes('qq2006'), false)
  assert.equal(BUILTIN_SKIN_IDS.includes('maid-atelier'), true)
  assert.equal(RETIRED_MANAGED_PACKAGES.includes('@linxin666/dsh-client-ui-skin-qq2006'), true)
})

test('desktop profile uses the DSH 0.1.5 native Codex provider plus the native market and reasoning controls', () => {
  assert.equal(BUILTIN_BUNDLES.includes('dshmarket'), false)
  assert.equal(BUILTIN_BUNDLES.includes('dsh-plugin-hub'), false)
  assert.equal(MANAGED_RUNTIME_PACKAGES.includes('dshmarket'), false)
  assert.equal(MANAGED_RUNTIME_PACKAGES.includes('dsh-plugin-hub'), false)
  assert.equal(RETIRED_MANAGED_PACKAGES.includes('dshmarket'), true)
  assert.equal(BUILTIN_BUNDLES.includes('dsh-codex-connect'), false)
  assert.equal(BUILTIN_BUNDLES.includes('reasoning-slider'), true)
  assert.equal(MANAGED_RUNTIME_PACKAGES.includes('dsh-codex-connect'), false)
  assert.equal(MANAGED_RUNTIME_PACKAGES.includes('reasoning-slider'), true)
  assert.equal(BUILTIN_BUNDLES.includes('@ningbainb/dsh-client-ui-mode-switcher'), false)
  assert.equal(DEPENDENCY_ONLY_BUNDLES.includes('@ningbainb/dsh-client-ui-mode-switcher'), true)
  assert.equal(MANAGED_RUNTIME_PACKAGES.includes('@ningbainb/dsh-client-ui-mode-switcher'), true)
  assert.equal(MANAGED_RUNTIME_PACKAGES.includes('@linxin666/dsh-client-ui-community-plugins'), true)
  assert.doesNotMatch(DESKTOP_PATCH_CONFIG, /id: ui-mode-switcher/u)
  assert.equal(BUILTIN_BUNDLES.includes('@vectorize-io/hindsight-coding-agents'), false)
  assert.equal(MANAGED_RUNTIME_PACKAGES.includes('@vectorize-io/hindsight-coding-agents'), false)
  assert.equal(RETIRED_MANAGED_PACKAGES.includes('@vectorize-io/hindsight-coding-agents'), true)
  assert.doesNotMatch(DESKTOP_PATCH_CONFIG, /id: dsh-market/u)
  assert.match(DESKTOP_PATCH_CONFIG, /id: llm-deepseek[\s\S]*maxRetries: 4/u)
  assert.match(DESKTOP_PATCH_CONFIG, /retryableCodes:[\s\S]*STREAM_CLOSED/u)
})

test('desktop profile mounts authorization and activates the native Codex model catalog', () => {
  assert.equal(
    [...DESKTOP_PATCH_CONFIG.matchAll(/name: '@deepseek-ai\/dsh-authorization'/gu)].length,
    1,
  )
  assert.match(
    DESKTOP_PATCH_CONFIG,
    /- id: llm-pi-ai[\s\S]*?providers:\s*\n\s+openai-codex: \{\}/u,
  )
  for (const packageName of ['dsh-codex', 'dsh-codex-auth', 'dsh-codex-connect']) {
    assert.equal(CODEX_PROVIDER_CONFLICTS.includes(packageName), true)
    assert.equal(MANAGED_RUNTIME_PACKAGES.includes(packageName), false)
  }
})

test('desktop profile includes the official QQ Bot bundle', () => {
  assert.equal(BUILTIN_BUNDLES.includes('@tencent-connect/dsh-qqbot'), true)
  assert.equal(MANAGED_RUNTIME_PACKAGES.includes('@tencent-connect/dsh-qqbot'), true)
})

test('desktop profile always mounts the compatibility bundle that owns native workspace opening', () => {
  assert.equal(BUILTIN_BUNDLES.includes('@ningbainb/dsh-desktop-compat'), true)
  assert.equal(MANAGED_RUNTIME_PACKAGES.includes('@ningbainb/dsh-desktop-compat'), true)
})

test('desktop profile directly includes Value Mode as a first-class builtin bundle and isolates it from web-ui-all aggregate', () => {
  assert.equal(BUILTIN_BUNDLES.includes('@ningbainb/dsh-value-mode'), true)
  assert.equal(MANAGED_RUNTIME_PACKAGES.includes('@ningbainb/dsh-value-mode'), true)
  assert.equal(AGGREGATED_BUNDLES.includes('@ningbainb/dsh-value-mode'), false)
  assert.equal(DEPENDENCY_ONLY_BUNDLES.includes('@ningbainb/dsh-value-mode'), false)
})

test('profile bootstrap retires missing links into an old packaged app and preserves user links', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-desktop-retired-packaged-'))
  const profileDir = join(root, 'profiles', 'desktop')
  const missing = join(root, 'old-install', 'resources', 'app.asar.unpacked', 'node_modules', 'dsh-doc')
  const userLink = join(root, 'user-plugin')
  try {
    await mkdir(profileDir, { recursive: true })
    const original = {
      name: 'dsh-profile-desktop',
      dependencies: {
        'dsh-doc': `link:${missing.replaceAll('\\', '/')}`,
        '@user/plugin': `link:${userLink.replaceAll('\\', '/')}`,
      },
      dsh: { profile: { bundles: ['dsh-doc', '@user/plugin'] } },
    }
    await writeFile(join(profileDir, 'package.json'), `${JSON.stringify(original, null, 2)}\n`)
    await ensureDesktopProfile({ dshHome: root, packageRoots: new Map() })
    const current = JSON.parse(await readFile(join(profileDir, 'package.json'), 'utf8'))
    assert.equal(current.dependencies['dsh-doc'], undefined)
    assert.equal(current.dsh.profile.bundles.includes('dsh-doc'), false)
    assert.equal(current.dependencies['@user/plugin'], original.dependencies['@user/plugin'])
    assert.equal(current.dsh.profile.bundles.includes('@user/plugin'), true)
    const archive = (await readdir(profileDir)).find(name => /^package\.json\.dsh-desktop-retired-.*\.bak$/u.test(name))
    assert.ok(archive)
    assert.deepEqual(JSON.parse(await readFile(join(profileDir, archive), 'utf8')), original)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('boot profile follows the declared official in-process subagent backend', () => {
  const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  const backends = [
    '@deepseek-ai/dsh-subagent-spawn-in-process',
    '@deepseek-ai/dsh-subagent-in-process-driver',
  ]
  const declared = backends.filter(packageName => Object.hasOwn(manifest.dependencies, packageName))
  assert.equal(declared.length, 1)
  assert.deepEqual(DSH_BOOT_RUNTIME_PACKAGES.filter(packageName => backends.includes(packageName)), declared)
  assert.equal(manifest.dependencies[declared[0]], manifest.dependencies['@deepseek-ai/dsh'])
  assert.equal(AGENT_TEAM_VERSION, manifest.dependencies['@deepseek-ai/dsh'])
})

test('Agent Team ships as an exact built-in runtime but stays opt-in in the desktop profile', () => {
  const desktopManifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  const disabled = createDesktopProfileManifest()
  assert.equal(disabled.dsh.profile.bundles.includes(AGENT_TEAM_PROFILE_BUNDLE), false)
  for (const packageName of AGENT_TEAM_RUNTIME_PACKAGES) {
    assert.equal(MANAGED_RUNTIME_PACKAGES.includes(packageName), true)
    assert.equal(desktopManifest.dependencies[packageName], AGENT_TEAM_VERSION)
  }

  const enabled = createDesktopProfileManifest({
    dsh: { profile: { bundles: [AGENT_TEAM_PROFILE_BUNDLE, '@community/example'] } },
  })
  assert.deepEqual(enabled.dsh.profile.bundles, [
    ...BUILTIN_BUNDLES,
    '@community/example',
  ])
  assert.equal(enabled.dsh.profile.desktopAgentTeamEnabled, true)
  assert.equal(enabled.dsh.profile.bundles.includes(AGENT_TEAM_PROFILE_BUNDLE), false)
})

test('Agent Team profile switch persists without changing unrelated manifest fields', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-agent-team-toggle-'))
  const profileDir = join(root, 'profiles', 'desktop')
  try {
    await mkdir(profileDir, { recursive: true })
    await writeFile(join(profileDir, 'package.json'), `${JSON.stringify({
      name: 'dsh-profile-desktop',
      private: true,
      userMetadata: { keep: true },
      dsh: { profile: { bundles: [...BUILTIN_BUNDLES, '@community/example'] } },
    }, null, 2)}\n`)

    assert.equal(await readAgentTeamProfileEnabled({ profileDir }), false)
    assert.deepEqual(await setAgentTeamProfileEnabled({ profileDir, enabled: true }), { enabled: true, changed: true })
    assert.equal(await readAgentTeamProfileEnabled({ profileDir }), true)
    const enabled = JSON.parse(await readFile(join(profileDir, 'package.json'), 'utf8'))
    assert.deepEqual(enabled.userMetadata, { keep: true })
    assert.equal(enabled.dsh.profile.desktopAgentTeamEnabled, true)
    assert.equal(enabled.dsh.profile.bundles.includes(AGENT_TEAM_PROFILE_BUNDLE), false)

    assert.deepEqual(await setAgentTeamProfileEnabled({ profileDir, enabled: false }), { enabled: false, changed: true })
    assert.equal(await readAgentTeamProfileEnabled({ profileDir }), false)
    const disabled = JSON.parse(await readFile(join(profileDir, 'package.json'), 'utf8'))
    assert.equal(disabled.dsh.profile.bundles.includes(AGENT_TEAM_PROFILE_BUNDLE), false)
    assert.equal(disabled.dsh.profile.bundles.includes('@community/example'), true)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('Agent Team rollback restores a legacy enabled choice without rewriting later bundle edits', async t => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-agent-team-legacy-rollback-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const profileDir = join(dshHome, 'profiles', 'desktop')
  await mkdir(profileDir, { recursive: true })
  const manifestPath = join(profileDir, 'package.json')
  await writeFile(manifestPath, JSON.stringify({
    name: 'dsh-profile-desktop',
    dsh: { profile: { bundles: [AGENT_TEAM_PROFILE_BUNDLE, '@community/original'] } },
  }))
  assert.equal(await readAgentTeamProfileEnabled({ profileDir }), true)

  const transaction = await beginAgentTeamProfileChange({ profileDir, enabled: false })
  assert.equal(await confirmAgentTeamProfileChoice({ profileDir, enabled: true }), false)
  await ensureDesktopProfile({ dshHome, packageRoots: new Map() })
  const prepared = JSON.parse(await readFile(manifestPath, 'utf8'))
  assert.equal(prepared.dsh.profile.desktopAgentTeamEnabled, false)
  assert.equal(typeof prepared.dsh.profile.desktopAgentTeamRevision, 'string')
  prepared.dsh.profile.bundles.push('@community/later')
  prepared.userMetadata = { source: 'later' }
  await writeFile(manifestPath, JSON.stringify(prepared))

  assert.equal(await transaction.rollback(), true)
  const restored = JSON.parse(await readFile(manifestPath, 'utf8'))
  assert.equal(restored.dsh.profile.desktopAgentTeamEnabled, true)
  assert.equal(Object.hasOwn(restored.dsh.profile, 'desktopAgentTeamRevision'), false)
  assert.deepEqual(restored.dsh.profile.bundles, prepared.dsh.profile.bundles)
  assert.deepEqual(restored.userMetadata, prepared.userMetadata)
  assert.equal(transaction.commit(), false)
})

test('desktop profile directly mounts better sidebar for DSH 0.1.5 bundle composition', () => {
  assert.equal(BUILTIN_BUNDLES.includes('dsh-better-sidebar'), true)
  assert.equal(MANAGED_RUNTIME_PACKAGES.includes('dsh-better-sidebar'), true)
  assert.equal(AGGREGATED_BUNDLES.includes('dsh-better-sidebar'), false)
  assert.equal(DEPENDENCY_ONLY_BUNDLES.includes('dsh-better-sidebar'), false)
})

test('profile manifest adopts pre-installed community Value Mode bundle into builtins without duplication', () => {
  const manifest = createDesktopProfileManifest({
    dependencies: {
      '@ningbainb/dsh-value-mode': '0.1.0',
      '@community/plugin': '1.0.0',
    },
    dsh: {
      profile: {
        bundles: [
          '@ningbainb/dsh-value-mode',
          '@community/plugin',
        ],
      },
    },
  })
  const valueModeOccurrences = manifest.dsh.profile.bundles.filter((b) => b === '@ningbainb/dsh-value-mode').length
  assert.equal(valueModeOccurrences, 1)
  assert.equal(manifest.dsh.profile.bundles.includes('@community/plugin'), true)
})

test('desktop profile receives the independent particle theme from dependency reconciliation exactly once', () => {
  assert.equal(BUILTIN_BUNDLES.includes('@linxin666/dsh-particle-theme'), false)
  assert.equal(AGGREGATED_BUNDLES.includes('@linxin666/dsh-particle-theme'), false)
  assert.equal(DEPENDENCY_ONLY_BUNDLES.includes('@linxin666/dsh-particle-theme'), true)
  assert.equal(MANAGED_RUNTIME_PACKAGES.includes('@linxin666/dsh-particle-theme'), true)
})

test('desktop profile provides runtime dependencies omitted by supported community plugins', () => {
  assert.deepEqual(DESKTOP_PLUGIN_COMPAT_PACKAGES, ['schemastery'])
  assert.equal(MANAGED_RUNTIME_PACKAGES.includes('schemastery'), true)
})

test('community plugins can resolve desktop compatibility dependencies from the isolated profile', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-desktop-plugin-compat-'))
  const dshHome = join(root, 'home')
  const schemasteryRoot = resolveRuntimePackages(['schemastery']).get('schemastery')
  try {
    const { profileDir, manifest } = await ensureDesktopProfile({
      dshHome,
      packageRoots: new Map([['schemastery', schemasteryRoot]]),
    })
    const pluginRoot = join(profileDir, 'node_modules', '@nonamelego', 'dsh-catppuccin')
    await mkdir(pluginRoot, { recursive: true })
    await writeFile(join(pluginRoot, 'package.json'), JSON.stringify({
      name: '@nonamelego/dsh-catppuccin',
      type: 'module',
    }))
    await writeFile(join(pluginRoot, 'index.js'), "import 'schemastery'\nexport default true\n")

    assert.match(manifest.dependencies.schemastery, /^link:/u)
    assert.equal(
      await realpath(join(profileDir, 'node_modules', 'schemastery')),
      await realpath(schemasteryRoot),
    )
    assert.equal((await import(pathToFileURL(join(pluginRoot, 'index.js')).href)).default, true)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('desktop patch refresh preserves Desktop market state and community rows', () => {
  const skinSection = '# --- dsh-desktop skin state (auto-generated; do not edit) ---\n- id: dsh-liquid-glass\n  disabled: false\n# --- end dsh-desktop skin state ---'
  const communityRow = "- id: community\n  name: '@community/plugin'"
  const merged = mergeDesktopPatch(`${DESKTOP_PATCH_CONFIG}\n${skinSection}\n${communityRow}\n`)
  assert.equal(merged.match(/dsh-desktop managed/gu)?.length, 2)
  assert.match(merged, /dsh-liquid-glass/u)
  assert.match(merged, /@community\/plugin/u)
  assert.equal(mergeDesktopPatch(merged), merged)
})

test('profile manifest retires obsolete managed packages', () => {
  const manifest = createDesktopProfileManifest({
    dependencies: {
      'dsh-plugin-hub': '0.1.0',
      '@linxin666/dsh-client-ui-skin-qq98': '0.1.2',
      '@vectorize-io/hindsight-coding-agents': '0.3.4',
      '@community/example': '1.0.0',
    },
    dsh: {
      profile: {
        bundles: [
          'dsh-plugin-hub',
          '@linxin666/dsh-client-ui-skin-qq98',
          '@vectorize-io/hindsight-coding-agents',
          '@community/example',
        ],
      },
    },
  })
  assert.equal(manifest.dependencies['dsh-plugin-hub'], undefined)
  assert.equal(manifest.dependencies['@linxin666/dsh-client-ui-skin-qq98'], undefined)
  assert.equal(manifest.dependencies['@vectorize-io/hindsight-coding-agents'], undefined)
  assert.equal(manifest.dependencies['@community/example'], '1.0.0')
  assert.deepEqual(manifest.dsh.profile.bundles, [...BUILTIN_BUNDLES, '@community/example'])
  assert.equal(RETIRED_MANAGED_PACKAGES.includes('dsh-plugin-hub'), true)
})

test('profile manifest retires legacy Codex providers now owned by DSH 0.1.5 llm-pi-ai', () => {
  const manifest = createDesktopProfileManifest({
    dependencies: { 'dsh-codex': '0.2.2', 'dsh-codex-connect': '0.1.0-alpha.4.5' },
    dsh: { profile: { bundles: ['dsh-codex'] } },
  })
  assert.equal(manifest.dsh.profile.bundles.includes('dsh-codex'), false)
  assert.equal(manifest.dsh.profile.bundles.includes('dsh-codex-connect'), false)
  assert.equal(manifest.dependencies['dsh-codex'], undefined)
  assert.equal(manifest.dependencies['dsh-codex-connect'], undefined)
})

test('profile bootstrap refuses to link the legacy Codex Connect provider on DSH 0.1.5', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-desktop-codex-conflict-'))
  const dshHome = join(root, 'home')
  const profileDir = join(dshHome, 'profiles', 'desktop')
  const packageRoot = join(root, 'dsh-codex-connect')
  try {
    await mkdir(packageRoot, { recursive: true })
    await writeFile(join(packageRoot, 'package.json'), JSON.stringify({ name: 'dsh-codex-connect' }))
    const packageRoots = new Map([['dsh-codex-connect', packageRoot]])
    const result = await ensureDesktopProfile({ dshHome, packageRoots })
    assert.equal(result.manifest.dsh.profile.bundles.includes('dsh-codex-connect'), false)
    assert.equal(result.manifest.dependencies['dsh-codex-connect'], undefined)
    await assert.rejects(
      realpath(join(profileDir, 'node_modules', 'dsh-codex-connect')),
      (error) => error?.code === 'ENOENT',
    )
    assert.equal((await readFile(join(profileDir, '.dsh-desktop-links.json'), 'utf8')).includes('dsh-codex-connect'), false)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('profile bootstrap removes Hindsight from profiles created by an earlier desktop build', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-desktop-hindsight-retirement-'))
  const dshHome = join(root, 'home')
  const profileDir = join(dshHome, 'profiles', 'desktop')
  const packageName = '@vectorize-io/hindsight-coding-agents'
  const packageRoot = join(root, 'hindsight-coding-agents')
  try {
    await mkdir(packageRoot, { recursive: true })
    await writeFile(join(packageRoot, 'package.json'), JSON.stringify({ name: packageName }))
    await ensureDesktopProfile({ dshHome, packageRoots: new Map([[packageName, packageRoot]]) })

    const manifestPath = join(profileDir, 'package.json')
    const legacyManifest = JSON.parse(await readFile(manifestPath, 'utf8'))
    legacyManifest.dsh.profile.bundles.push(packageName)
    await writeFile(manifestPath, `${JSON.stringify(legacyManifest, null, 2)}\n`)

    const result = await ensureDesktopProfile({ dshHome, packageRoots: new Map() })
    assert.equal(result.manifest.dsh.profile.bundles.includes(packageName), false)
    assert.equal(result.manifest.dependencies[packageName], undefined)
    await assert.rejects(
      realpath(join(profileDir, 'node_modules', ...packagePathSegments(packageName))),
      (error) => error?.code === 'ENOENT',
    )
    assert.equal((await readFile(join(profileDir, '.dsh-desktop-links.json'), 'utf8')).includes(packageName), false)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('fresh desktop profile defaults to official skin without removing optional particle theme', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-official-default-'))
  const dshHome = join(root, 'home')
  try {
    const first = await ensureDesktopProfile({ dshHome, packageRoots: new Map() })
    const state = JSON.parse(await readFile(join(dshHome, 'skin-center-active.json'), 'utf8'))
    assert.deepEqual(state, { active: null, initialized: true })
    const patch = parse(await readFile(join(first.profileDir, 'cordis.patch.yml'), 'utf8'))
    const particle = patch.flatMap(row => row.insert ?? []).find(row => row.id === 'particle-theme')
    assert.equal(particle.name, '@linxin666/dsh-particle-theme')
    assert.equal(particle.config.enabled, false)
    assert.equal((await ensureDesktopProfile({ dshHome, packageRoots: new Map() })).changed, false)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

for (const state of [
  { active: 'mint', background: { path: 'user-background.png' }, initialized: true },
  { active: null, initialized: true },
  { background: { path: 'background-only.png' } },
]) test(`official default preserves existing appearance byte-for-byte: ${JSON.stringify(state)}`, async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-preserved-appearance-'))
  const dshHome = join(root, 'home')
  try {
    await mkdir(dshHome)
    const original = JSON.stringify(state) + '\n'
    await writeFile(join(dshHome, 'skin-center-active.json'), original)
    await writeFile(join(dshHome, 'settings.yaml'), 'particle-theme:\n  enabled: true\n')
    await ensureDesktopProfile({ dshHome, packageRoots: new Map() })
    assert.equal(await readFile(join(dshHome, 'skin-center-active.json'), 'utf8'), original)
    assert.equal(await readFile(join(dshHome, 'settings.yaml'), 'utf8'), 'particle-theme:\n  enabled: true\n')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('profile bootstrap is idempotent and links every managed package', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-desktop-profile-'))
  const dshHome = join(root, 'home')
  const sourceRoot = join(root, 'packages')
  const packageRoots = new Map()

  for (const packageName of ['@ningbainb/dsh-web-ui-all', '@linxin666/dsh-pet']) {
    const packageRoot = join(sourceRoot, ...packagePathSegments(packageName))
    await mkdir(packageRoot, { recursive: true })
    await writeFile(join(packageRoot, 'package.json'), JSON.stringify({ name: packageName, version: '1.0.0' }))
    packageRoots.set(packageName, packageRoot)
  }

  const first = await ensureDesktopProfile({ dshHome, packageRoots })
  const firstPatch = await readFile(join(first.profileDir, 'cordis.patch.yml'), 'utf8')
  await writeFile(join(first.profileDir, 'cordis.patch.yml'), `${firstPatch}\n- id: retained\n`)
  const second = await ensureDesktopProfile({ dshHome, packageRoots })
  const third = await ensureDesktopProfile({ dshHome, packageRoots })
  assert.equal(first.profileDir, second.profileDir)
  assert.equal(second.changed, true)
  assert.equal(third.changed, false)

  const manifest = JSON.parse(await readFile(join(first.profileDir, 'package.json'), 'utf8'))
  assert.deepEqual(manifest.dsh.profile.bundles, BUILTIN_BUNDLES)
  const retainedPatch = await readFile(join(first.profileDir, 'cordis.patch.yml'), 'utf8')
  assert.match(retainedPatch, /id: im-qqbot\n  disabled: true/u)
  assert.match(retainedPatch, /- id: retained/u)
  for (const [packageName, source] of packageRoots) {
    const linked = join(first.profileDir, 'node_modules', ...packagePathSegments(packageName))
    assert.equal(await realpath(linked), await realpath(source))
  }
})

test('profile bootstrap rechecks live direct links despite a current ledger and repairs only missing entries', async t => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-live-profile-links-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const dshHome = join(root, 'home')
  const names = ['@fixture/one', '@fixture/two']
  const packageRoots = new Map(names.map(name => [name, join(root, 'shipped', name)]))
  for (const [name, path] of packageRoots) {
    await mkdir(path, { recursive: true })
    await writeFile(join(path, 'package.json'), JSON.stringify({ name, version: '1.0.0' }))
  }
  const args = { dshHome, packageRoots }
  const { profileDir } = await ensureDesktopProfile(args)
  const [one, two] = names.map(name => join(profileDir, 'node_modules', name))
  const retained = await readlink(two)
  assert.equal((await ensureDesktopProfile(args)).changed, false)
  await rm(one)
  assert.equal((await ensureDesktopProfile(args)).changed, true)
  assert.equal(await realpath(one), await realpath(packageRoots.get(names[0])))
  assert.equal(await readlink(two), retained)
  await rm(one)
  await mkdir(one)
  const foreign = JSON.stringify({ name: 'unrelated', version: '1.0.0' })
  await writeFile(join(one, 'package.json'), foreign)
  await assert.rejects(ensureDesktopProfile(args), /refusing to replace unmanaged package/u)
  assert.equal(await readFile(join(one, 'package.json'), 'utf8'), foreign)
  assert.equal(await readlink(two), retained)
})

test('profile bootstrap retains an indirect link to the same package and rechecks it after a change', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-indirect-profile-link-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const dshHome = join(root, 'home')
  const source = join(root, 'installed')
  const alias = join(root, 'indirect')
  const foreign = join(root, 'unmanaged')
  const name = 'sample-package'
  const args = { dshHome, packageRoots: new Map([[name, source]]) }
  const linkType = process.platform === 'win32' ? 'junction' : 'dir'
  await mkdir(source)
  await mkdir(foreign)
  await writeFile(join(source, 'package.json'), JSON.stringify({ name, version: '1.0.0' }))
  await writeFile(join(foreign, 'package.json'), JSON.stringify({ name: 'another-package', version: '2.0.0' }))
  const { profileDir } = await ensureDesktopProfile(args)
  const target = join(profileDir, 'node_modules', name)
  await symlink(source, alias, linkType)
  await rm(target)
  await symlink(alias, target, linkType)
  const indirectTarget = await readlink(target)
  assert.equal((await ensureDesktopProfile(args)).changed, false)
  assert.equal(await readlink(target), indirectTarget)
  await rm(alias)
  await symlink(foreign, alias, linkType)
  await assert.rejects(ensureDesktopProfile(args), /refusing to replace unmanaged package/u)
  assert.equal(await realpath(target), await realpath(foreign))
})

test('profile bootstrap retargets a recorded Desktop link after the install root moves', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-desktop-profile-retarget-'))
  const dshHome = join(root, 'home')
  const packageName = '@ningbainb/dsh-client-ui-aionui-panel'
  const oldRoot = join(root, 'old-install', 'aionui-panel')
  const nextRoot = join(root, 'next-install', 'aionui-panel')
  try {
    for (const packageRoot of [oldRoot, nextRoot]) {
      await mkdir(packageRoot, { recursive: true })
      await writeFile(join(packageRoot, 'package.json'), JSON.stringify({ name: packageName, version: '1.0.0' }))
    }

    const first = await ensureDesktopProfile({
      dshHome,
      packageRoots: new Map([[packageName, oldRoot]]),
    })
    const target = join(first.profileDir, 'node_modules', ...packagePathSegments(packageName))
    assert.equal(await realpath(target), await realpath(oldRoot))

    const moved = await ensureDesktopProfile({
      dshHome,
      packageRoots: new Map([[packageName, nextRoot]]),
    })
    assert.equal(moved.changed, true)
    assert.equal(await realpath(target), await realpath(nextRoot))
    const records = JSON.parse(await readFile(join(first.profileDir, '.dsh-desktop-links.json'), 'utf8'))
    assert.equal(records[packageName].source, nextRoot)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('profile bootstrap adopts an unrecorded Desktop link declared by an older profile', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-desktop-profile-unrecorded-link-'))
  const dshHome = join(root, 'home')
  const profileDir = join(dshHome, 'profiles', 'desktop')
  const packageName = '@ningbainb/dsh-desktop-repair'
  const oldRoot = join(root, 'old-build', 'desktop-repair')
  const nextRoot = join(root, 'installed', 'desktop-repair')
  const target = join(profileDir, 'node_modules', ...packagePathSegments(packageName))
  try {
    for (const packageRoot of [oldRoot, nextRoot]) {
      await mkdir(packageRoot, { recursive: true })
      await writeFile(join(packageRoot, 'package.json'), JSON.stringify({ name: packageName, version: '0.1.0' }))
    }
    await mkdir(dirname(target), { recursive: true })
    await symlink(oldRoot, target, process.platform === 'win32' ? 'junction' : 'dir')
    await writeFile(join(profileDir, 'package.json'), `${JSON.stringify({
      name: 'dsh-profile-desktop',
      private: true,
      dependencies: { [packageName]: `link:${oldRoot.replaceAll('\\', '/')}` },
      dsh: { profile: { bundles: BUILTIN_BUNDLES } },
    }, null, 2)}\n`)

    const result = await ensureDesktopProfile({
      dshHome,
      packageRoots: new Map([[packageName, nextRoot]]),
    })

    assert.equal(result.changed, true)
    assert.equal(await realpath(target), await realpath(nextRoot))
    const records = JSON.parse(await readFile(join(profileDir, '.dsh-desktop-links.json'), 'utf8'))
    assert.deepEqual(records[packageName], { mode: 'link', source: nextRoot })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('profile bootstrap never replaces an unrecorded package target', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-desktop-profile-unmanaged-'))
  const dshHome = join(root, 'home')
  const profileDir = join(dshHome, 'profiles', 'desktop')
  const packageName = '@ningbainb/dsh-client-ui-aionui-panel'
  const target = join(profileDir, 'node_modules', ...packagePathSegments(packageName))
  const source = join(root, 'packaged', 'aionui-panel')
  try {
    await mkdir(target, { recursive: true })
    await mkdir(source, { recursive: true })
    await writeFile(join(target, 'package.json'), JSON.stringify({ name: packageName, version: 'user-owned' }))
    await writeFile(join(source, 'package.json'), JSON.stringify({ name: packageName, version: 'desktop' }))

    await assert.rejects(
      ensureDesktopProfile({ dshHome, packageRoots: new Map([[packageName, source]]) }),
      /refusing to replace unmanaged package/u,
    )
    assert.equal(JSON.parse(await readFile(join(target, 'package.json'), 'utf8')).version, 'user-owned')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('profile bootstrap adopts a version-matching package left by an older Desktop', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-desktop-profile-schemastery-upgrade-'))
  const dshHome = join(root, 'home')
  const profileDir = join(dshHome, 'profiles', 'desktop')
  const target = join(profileDir, 'node_modules', 'schemastery')
  const source = join(root, 'packaged', 'schemastery')
  try {
    await mkdir(target, { recursive: true })
    await mkdir(source, { recursive: true })
    await writeFile(join(target, 'package.json'), JSON.stringify({ name: 'schemastery', version: '3.18.0' }))
    await writeFile(join(target, 'legacy-marker.txt'), 'materialized by Desktop 2.1')
    await writeFile(join(source, 'package.json'), JSON.stringify({ name: 'schemastery', version: '3.18.0' }))

    const result = await ensureDesktopProfile({
      dshHome,
      packageRoots: new Map([['schemastery', source]]),
    })

    assert.equal(await realpath(target), await realpath(source))
    const records = JSON.parse(await readFile(join(profileDir, '.dsh-desktop-links.json'), 'utf8'))
    assert.deepEqual(records.schemastery, { mode: 'link', source })
    assert.equal(result.changed, true)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('profile bootstrap upgrades an older package declared by the legacy Desktop profile', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-desktop-profile-declared-upgrade-'))
  const dshHome = join(root, 'home')
  const profileDir = join(dshHome, 'profiles', 'desktop')
  const target = join(profileDir, 'node_modules', 'schemastery')
  const source = join(root, 'packaged', 'schemastery')
  try {
    await mkdir(target, { recursive: true })
    await mkdir(source, { recursive: true })
    await writeFile(join(profileDir, 'package.json'), `${JSON.stringify({
      name: 'dsh-profile-desktop',
      private: true,
      dependencies: { schemastery: '3.17.0' },
    }, null, 2)}\n`)
    await writeFile(join(target, 'package.json'), JSON.stringify({ name: 'schemastery', version: '3.17.0' }))
    await writeFile(join(source, 'package.json'), JSON.stringify({ name: 'schemastery', version: '3.18.0' }))

    await ensureDesktopProfile({
      dshHome,
      packageRoots: new Map([['schemastery', source]]),
    })

    assert.equal(await realpath(target), await realpath(source))
    const records = JSON.parse(await readFile(join(profileDir, '.dsh-desktop-links.json'), 'utf8'))
    assert.deepEqual(records.schemastery, { mode: 'link', source })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('profile bootstrap preserves an incompatible unrecorded schemastery package', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-desktop-profile-schemastery-incompatible-'))
  const dshHome = join(root, 'home')
  const profileDir = join(dshHome, 'profiles', 'desktop')
  const target = join(profileDir, 'node_modules', 'schemastery')
  const source = join(root, 'packaged', 'schemastery')
  try {
    await mkdir(target, { recursive: true })
    await mkdir(source, { recursive: true })
    await writeFile(join(target, 'package.json'), JSON.stringify({ name: 'schemastery', version: '3.17.0' }))
    await writeFile(join(source, 'package.json'), JSON.stringify({ name: 'schemastery', version: '3.18.0' }))

    await assert.rejects(
      ensureDesktopProfile({ dshHome, packageRoots: new Map([['schemastery', source]]) }),
      /refusing to replace unmanaged package/u,
    )
    assert.equal(JSON.parse(await readFile(join(target, 'package.json'), 'utf8')).version, '3.17.0')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('profile bootstrap migrates legacy skin selection before DSH loads and preserves non-skin rows', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-desktop-skin-migration-'))
  const dshHome = join(root, 'home')
  const profileDir = join(dshHome, 'profiles', 'desktop')
  const profileSkinSection = [
    '# --- dsh-skin managed (auto-generated; do not edit) ---',
    '- insert:',
    '    - id: ui-skin-xp',
    `      name: '@linxin666/dsh-client-ui-skin-xp'`,
    '- id: dsh-solarized',
    '  disabled: true',
    '- insert:',
    '    - id: retained-community',
    `      name: '@community/plugin'`,
    '# --- end dsh-skin managed ---',
  ].join('\n')
  const homeSkinSection = [
    '# --- dsh-skin managed (auto-generated; do not edit) ---',
    '- insert:',
    '    - id: ui-skin-blue-fantasy',
    `      name: '@linxin666/dsh-client-ui-skin-blue-fantasy'`,
    '- id: "dsh-liquid-glass" # installed market theme',
    '# retain disabled state',
    '  disabled: false',
    '- insert:',
    '    - id: home-community',
    `      name: '@community/home'`,
    '# --- end dsh-skin managed ---',
  ].join('\n')
  const desktopMarketState = [
    '# --- dsh-desktop skin state (auto-generated; do not edit) ---',
    '- id: dsh-solarized',
    '  disabled: false',
    '# --- end dsh-desktop skin state ---',
  ].join('\n')
  try {
    await mkdir(profileDir, { recursive: true })
    await writeFile(join(profileDir, 'package.json'), JSON.stringify({
      dependencies: { '@linxin666/dsh-client-ui-skin-xp': '0.1.18' },
      dsh: { profile: { bundles: ['@linxin666/dsh-client-ui-skin-xp'] } },
    }))
    await writeFile(join(profileDir, 'cordis.patch.yml'), profileSkinSection + '\n\n' + desktopMarketState + '\n')
    await writeFile(join(dshHome, 'cordis.patch.yml'), homeSkinSection + '\n\n- id: home-user\n')

    const first = await ensureDesktopProfile({ dshHome, packageRoots: new Map() })
    const profilePatch = await readFile(join(profileDir, 'cordis.patch.yml'), 'utf8')
    const homePatch = await readFile(join(dshHome, 'cordis.patch.yml'), 'utf8')
    const manifest = JSON.parse(await readFile(join(profileDir, 'package.json'), 'utf8'))

    assert.equal(first.changed, true)
    assert.deepEqual(JSON.parse(await readFile(join(dshHome, 'skin-center-active.json'), 'utf8')), { active: 'xp' })
    assert.equal(manifest.dependencies['@linxin666/dsh-client-ui-skin-xp'], undefined)
    assert.equal(manifest.dsh.profile.bundles.includes('@linxin666/dsh-client-ui-skin-xp'), false)
    assert.doesNotMatch(profilePatch, /dsh-skin managed|dsh-client-ui-skin-|ui-skin-/u)
    assert.match(profilePatch, /- id: retained-community\r?\n\s+name: '@community\/plugin'/u)
    assert.match(profilePatch, /- id: home-community\r?\n\s+name: '@community\/home'/u)
    assert.match(profilePatch, /- id: dsh-solarized\r?\n  disabled: false/u)
    assert.match(profilePatch, /- id: dsh-liquid-glass\r?\n  disabled: false/u)
    assert.equal(parse(profilePatch).filter(row => row.id === 'dsh-liquid-glass').length, 1)
    assert.doesNotMatch(homePatch, /dsh-skin managed|ui-skin-|@community\/home/u)
    assert.match(homePatch, /- id: home-user/u)

    const stable = await ensureDesktopProfile({ dshHome, packageRoots: new Map() })
    assert.equal(stable.changed, false)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('profile startup preserves trailing YAML values from user and legacy skin rows', async t => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-desktop-skin-scalar-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const profileDir = join(dshHome, 'profiles', 'desktop')
  await mkdir(profileDir, { recursive: true })
  const patchPath = join(profileDir, 'cordis.patch.yml')
  const source = [
    '# --- dsh-skin managed (auto-generated; do not edit) ---',
    '- id: legacy-note\n  config:\n    note: |+\n      archived\n\n\n',
    '# --- end dsh-skin managed ---',
    DESKTOP_SKIN_STATE_START,
    '- id: dsh-solarized\n  disabled: false',
    DESKTOP_SKIN_STATE_END,
    '- id: user-note\n  config:\n    note: |+\n      retained\n\n\n\n',
  ].join('\n')
  await writeFile(patchPath, source)
  const options = { dshHome, packageRoots: new Map() }
  await ensureDesktopProfile(options)
  const rebuilt = await readFile(patchPath, 'utf8')
  const before = parse(source)
  const after = parse(rebuilt)
  for (const id of ['user-note', 'legacy-note']) {
    assert.equal(after.find(row => row.id === id).config.note, before.find(row => row.id === id).config.note)
  }
  assert.equal((await ensureDesktopProfile(options)).changed, false)
})

test('legacy skin migration preserves alias binding and override order in the Desktop profile', async t => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-desktop-skin-alias-profile-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const profileDir = join(dshHome, 'profiles', 'desktop')
  await mkdir(profileDir, { recursive: true })
  const patchPath = join(profileDir, 'cordis.patch.yml')
  const source = [
    '- id: chronology',
    '  config: {phase: before}',
    '# --- dsh-skin managed (auto-generated; do not edit) ---',
    '- insert:',
    '    - id: ui-skin-xp',
    "      name: '@linxin666/dsh-client-ui-skin-xp'",
    '- id: chronology',
    '  config: &skin-era {phase: during}',
    '# --- end dsh-skin managed ---',
    '- id: chronology',
    '  config: {phase: after}',
    '- id: linked-config',
    '  config: *skin-era',
    '',
  ].join('\n')
  await writeFile(patchPath, source)
  const options = { dshHome, packageRoots: new Map() }
  await ensureDesktopProfile(options)
  const rebuilt = await readFile(patchPath, 'utf8')
  const rows = parse(rebuilt)
  assert.deepEqual(rows.filter(row => row.id === 'chronology').map(row => row.config.phase), ['before', 'during', 'after'])
  assert.deepEqual(rows.find(row => row.id === 'linked-config').config, { phase: 'during' })
  assert.doesNotMatch(rebuilt, /dsh-skin managed|ui-skin-xp/u)
  assert.equal((await ensureDesktopProfile(options)).changed, false)
})

test('legacy skin migration keeps alias-linked rows in their original home layer', async t => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-desktop-skin-alias-home-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const homePath = join(dshHome, 'cordis.patch.yml')
  const source = [
    '- id: ordinary-home-settings',
    '  config: &ordinary {value: ordinary}',
    '# --- dsh-skin managed (auto-generated; do not edit) ---',
    '- insert:',
    '    - id: ui-skin-xp',
    "      name: '@linxin666/dsh-client-ui-skin-xp'",
    '- id: legacy-override',
    '  config: *ordinary',
    '- id: legacy-shared',
    '  config: &legacy {value: legacy}',
    '# --- end dsh-skin managed ---',
    '- id: ordinary-reference',
    '  config: *legacy',
    '',
  ].join('\n')
  await writeFile(homePath, source)
  const options = { dshHome, packageRoots: new Map() }
  const { profileDir } = await ensureDesktopProfile(options)
  const rebuilt = await readFile(homePath, 'utf8')
  const originalRows = parse(source).filter(row => !row.insert)
  assert.deepEqual(parse(rebuilt), originalRows)
  assert.doesNotMatch(rebuilt, /dsh-skin managed|ui-skin-xp/u)
  const profileRows = parse(await readFile(join(profileDir, 'cordis.patch.yml'), 'utf8'))
  assert.equal(profileRows.some(row => originalRows.some(local => row.id === local.id)), false)
  assert.deepEqual(JSON.parse(await readFile(join(dshHome, 'skin-center-active.json'), 'utf8')), { active: 'xp' })
  assert.equal((await ensureDesktopProfile(options)).changed, false)
})

test('legacy skin migration moves a self-contained home section and keeps the profile alias bound', async t => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-desktop-skin-portable-section-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const profileDir = join(dshHome, 'profiles', 'desktop')
  await mkdir(profileDir, { recursive: true })
  const profilePath = join(profileDir, 'cordis.patch.yml')
  const homePath = join(dshHome, 'cordis.patch.yml')
  await writeFile(profilePath, [
    '- id: profile-anchor',
    '  config: &settings {value: Desktop}',
    '- id: profile-use',
    '  config: *settings',
    '',
  ].join('\n'))
  await writeFile(homePath, [
    '# --- dsh-skin managed (auto-generated; do not edit) ---',
    '- id: custom-theme',
    '  disabled: false',
    '  config: &settings {value: Home}',
    '- id: home-use',
    '  config: *settings',
    '- id: market-theme',
    '  disabled: true',
    '# --- end dsh-skin managed ---',
    '',
  ].join('\n'))
  const options = { dshHome, packageRoots: new Map() }
  await ensureDesktopProfile(options)
  assert.equal(await readFile(homePath, 'utf8'), '[]\n')
  const text = await readFile(profilePath, 'utf8')
  const rows = parse(text)
  assert.deepEqual(rows.find(row => row.id === 'profile-use').config, { value: 'Desktop' })
  assert.deepEqual(rows.find(row => row.id === 'home-use').config, { value: 'Home' })
  assert.deepEqual(rows.filter(row => row.id === 'custom-theme'), [{ id: 'custom-theme', disabled: false, config: { value: 'Home' } }])
  assert.deepEqual(rows.filter(row => row.id === 'market-theme'), [{ id: 'market-theme', disabled: true }])
  assert.match(text, /# --- dsh-desktop skin state[^\n]+\n- id: market-theme/u)
  assert.equal((await ensureDesktopProfile(options)).changed, false)
})

test('legacy skin migration preserves overrides across patch layers and market state projection', async t => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-desktop-skin-override-order-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const profileDir = join(dshHome, 'profiles', 'desktop')
  await mkdir(profileDir, { recursive: true })
  const profilePath = join(profileDir, 'cordis.patch.yml')
  const homePath = join(dshHome, 'cordis.patch.yml')
  await writeFile(profilePath, [
    '- insert: [{id: sample-market, name: market-plugin}]',
    '- id: user-text',
    '  config:',
    '    text: |+',
    '      retained',
    '- id: ui-skin-xp',
    '',
    '# --- dsh-skin managed (auto-generated; do not edit) ---',
    '- id: sample-market',
    '  disabled: true',
    '# --- end dsh-skin managed ---',
    '- id: sample-market',
    '  disabled: false',
    '',
  ].join('\n'))
  await writeFile(homePath, [
    '- insert: [{id: example, name: example-plugin}]',
    '- id: example',
    '  config: {phase: earlier}',
    '# --- dsh-skin managed (auto-generated; do not edit) ---',
    '- id: example',
    '  config: {phase: later}',
    '# --- end dsh-skin managed ---',
    '',
  ].join('\n'))
  const options = { dshHome, packageRoots: new Map() }
  await ensureDesktopProfile(options)
  const profileRows = parse(await readFile(profilePath, 'utf8'))
  const homeRows = parse(await readFile(homePath, 'utf8'))
  const combined = composeEntries([profileRows, homeRows])
  assert.equal(combined.find(row => row.id === 'example')?.config.phase, 'later')
  assert.equal(combined.find(row => row.id === 'sample-market')?.disabled, false)
  assert.equal(profileRows.find(row => row.id === 'user-text').config.text, 'retained\n')
  assert.equal((await ensureDesktopProfile(options)).changed, false)
})

test('legacy Home overrides continue to win over Profile market state', async t => {
  for (const homeConfig of ['', '  config: {scope: home}\n']) {
    await t.test(homeConfig ? 'override with other settings' : 'disabled-only override', async child => {
      const dshHome = await mkdtemp(join(tmpdir(), 'dsh-desktop-skin-cross-layer-'))
      child.after(() => rm(dshHome, { recursive: true, force: true }))
      const profileDir = join(dshHome, 'profiles', 'desktop')
      await mkdir(profileDir, { recursive: true })
      const profilePath = join(profileDir, 'cordis.patch.yml')
      const homePath = join(dshHome, 'cordis.patch.yml')
      await writeFile(profilePath, [
        '- insert: [{id: sample-market, name: market-plugin}]',
        DESKTOP_SKIN_STATE_START,
        '- id: sample-market',
        '  disabled: true',
        DESKTOP_SKIN_STATE_END,
        '',
      ].join('\n'))
      await writeFile(homePath, '# --- dsh-skin managed (auto-generated; do not edit) ---\n'
        + '- id: sample-market\n  disabled: false\n' + homeConfig + '# --- end dsh-skin managed ---\n')
      const options = { dshHome, packageRoots: new Map() }
      await ensureDesktopProfile(options)
      const profileRows = parse(await readFile(profilePath, 'utf8'))
      const homeRows = parse(await readFile(homePath, 'utf8'))
      const entry = composeEntries([profileRows, homeRows]).find(row => row.id === 'sample-market')
      assert.equal(entry?.disabled, false)
      if (homeConfig) assert.deepEqual(entry.config, { scope: 'home' })
      assert.equal((await ensureDesktopProfile(options)).changed, false)
    })
  }
})

test('startup leaves unchanged market state ahead of later user overrides', async t => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-desktop-current-market-order-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const profileDir = join(dshHome, 'profiles', 'desktop')
  await mkdir(profileDir, { recursive: true })
  const patchPath = join(profileDir, 'cordis.patch.yml')
  const market = [
    DESKTOP_SKIN_STATE_START,
    '- id: "sample-market"',
    '  # an existing note about this theme',
    '  disabled: true',
    DESKTOP_SKIN_STATE_END,
  ].join('\n')
  await writeFile(patchPath, [
    '- insert: [{id: sample-market, name: market-plugin}]',
    market,
    '- id: sample-market',
    '  disabled: false',
    '',
  ].join('\n'))
  const options = { dshHome, packageRoots: new Map() }
  await ensureDesktopProfile(options)
  const rebuilt = await readFile(patchPath, 'utf8')
  assert.equal(composeEntries([parse(rebuilt)]).find(row => row.id === 'sample-market')?.disabled, false)
  assert.ok(rebuilt.includes(market))
  assert.equal((await ensureDesktopProfile(options)).changed, false)
})

test('startup migrates a new legacy market row without changing existing user override priority', async t => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-desktop-extend-market-state-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const profileDir = join(dshHome, 'profiles', 'desktop')
  await mkdir(profileDir, { recursive: true })
  const patchPath = join(profileDir, 'cordis.patch.yml')
  const existingMarket = [
    DESKTOP_SKIN_STATE_START,
    '- id: current-market',
    '  # retain this explanation',
    '  disabled: true',
    '- id: user-option',
    '  config: {source: authored}',
    DESKTOP_SKIN_STATE_END,
  ].join('\n')
  const original = [
    '- insert: [{id: current-market, name: current-plugin}, {id: legacy-market, name: legacy-plugin}, {id: user-option, name: user-plugin}]',
    existingMarket,
    '- id: current-market',
    '  disabled: false',
    '# --- dsh-skin managed (auto-generated; do not edit) ---',
    '- id: legacy-market',
    '  disabled: true',
    '# --- end dsh-skin managed ---',
    '',
  ].join('\n')
  await writeFile(patchPath, original)

  const options = { dshHome, packageRoots: new Map() }
  const relevantEntries = text => composeEntries([parse(text)])
    .filter(row => ['current-market', 'legacy-market', 'user-option'].includes(row.id))
  await ensureDesktopProfile(options)
  const rebuilt = await readFile(patchPath, 'utf8')
  assert.deepEqual(relevantEntries(rebuilt), relevantEntries(original))
  assert.ok(rebuilt.includes(existingMarket))
  assert.equal((await ensureDesktopProfile(options)).changed, false)
  assert.equal(await readFile(patchPath, 'utf8'), rebuilt)
})


test('startup keeps the later legacy override when the same ID already has market state', async t => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-desktop-legacy-market-priority-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const profileDir = join(dshHome, 'profiles', 'desktop')
  await mkdir(profileDir, { recursive: true })
  const patchPath = join(profileDir, 'cordis.patch.yml')
  await writeFile(patchPath, [
    '- insert: [{id: shared-market, name: shared-plugin}]',
    DESKTOP_SKIN_STATE_START,
    '- id: shared-market',
    '  disabled: true',
    DESKTOP_SKIN_STATE_END,
    '# --- dsh-skin managed (auto-generated; do not edit) ---',
    '- id: shared-market',
    '  disabled: false',
    '# --- end dsh-skin managed ---',
    '',
  ].join('\n'))

  const options = { dshHome, packageRoots: new Map() }
  await ensureDesktopProfile(options)
  const rebuilt = await readFile(patchPath, 'utf8')
  const entry = composeEntries([parse(rebuilt)]).find(row => row.id === 'shared-market')
  assert.equal(entry?.disabled, false)
  assert.equal((await ensureDesktopProfile(options)).changed, false)
})


test('Home migration cannot match a market marker from a different configuration file', async t => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-desktop-market-cross-file-marker-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const profileDir = join(dshHome, 'profiles', 'desktop')
  await mkdir(profileDir, { recursive: true })
  const profilePath = join(profileDir, 'cordis.patch.yml')
  const homePath = join(dshHome, 'cordis.patch.yml')
  const profileNote = '- id: profile-note\n  config: {source: profile}\n'
  const homeNote = '- id: home-note\n  config: {source: home}\n'
  await writeFile(profilePath, DESKTOP_SKIN_STATE_START + '\n' + profileNote)
  await writeFile(homePath, [
    '# --- dsh-skin managed (auto-generated; do not edit) ---',
    homeNote.trimEnd(),
    DESKTOP_SKIN_STATE_END,
    '# --- end dsh-skin managed ---',
    '',
  ].join('\n'))

  const options = { dshHome, packageRoots: new Map() }
  await ensureDesktopProfile(options)
  const rebuilt = await readFile(profilePath, 'utf8')
  const activated = replaceMarketSkinState(rebuilt, new Map([['user-selected-market', false]]))
  assert.ok(activated.includes(profileNote), 'explicit activation still leaves the old Profile settings in place')
  assert.ok((await readFile(homePath, 'utf8')).includes(homeNote), 'the ambiguous Home fragment stays in its source layer')
  assert.equal((await ensureDesktopProfile(options)).changed, false)
})


test('startup preserves a complete market section with no managed theme switches', async t => {
  for (const [description, body] of [
    ['only a comment', '# Keep this theme note'],
    ['a user configuration', '- id: user-option\n  config: {enabled: true}'],
  ]) {
    await t.test(description, async t => {
      const dshHome = await mkdtemp(join(tmpdir(), 'dsh-desktop-empty-market-'))
      t.after(() => rm(dshHome, { recursive: true, force: true }))
      const profileDir = join(dshHome, 'profiles', 'desktop')
      await mkdir(profileDir, { recursive: true })
      const patchPath = join(profileDir, 'cordis.patch.yml')
      const section = [DESKTOP_SKIN_STATE_START, body, DESKTOP_SKIN_STATE_END, ''].join('\n')
      await writeFile(patchPath, section)
      const options = { dshHome, packageRoots: new Map() }
      await ensureDesktopProfile(options)
      const rebuilt = await readFile(patchPath, 'utf8')
      assert.ok(rebuilt.includes(section), 'the original market section survives startup')
      await ensureDesktopProfile(options)
      assert.equal(await readFile(patchPath, 'utf8'), rebuilt)
    })
  }
})

test('legacy skin migration reads loader rows without treating YAML text or nested config as plugins', async t => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-desktop-legacy-skin-structure-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const profileDir = join(dshHome, 'profiles', 'desktop')
  await mkdir(profileDir, { recursive: true })
  const patchPath = join(profileDir, 'cordis.patch.yml')
  const source = [
    '- insert:',
    '    - id: ui-skin-xp',
    "      name: '@linxin666/dsh-client-ui-skin-xp'",
    '    - id: community-plugin',
    "      name: '@community/plugin'",
    '- insert:',
    '  - id: ui-skin-xp',
    '  # route is user configuration',
    '  before: other-plugin',
    '- insert: [{id: ui-skin-xp}, {id: flow-plugin}, {id: ui-skin-xp}]',
    '- insert:',
    '    - id: legacy-theme-group',
    '      name: cordis:group',
    '      group: true',
    '      config:',
    '        - id: ui-skin-xp',
    '          # adjacent user comment',
    '        - id: grouped-plugin',
    "          name: '@community/grouped'",
    '- id: documentation',
    '  config:',
    '    example: |+',
    '      - insert:',
    '      - id: ui-skin-qq98',
    "        name: '@linxin666/dsh-client-ui-skin-qq98'",
    '      Actual user instructions follow.',
    '',
    '    nested:',
    "      name: '@linxin666/dsh-client-ui-skin-qq98'",
    '',
  ].join('\n')
  await writeFile(patchPath, source)
  const options = { dshHome, packageRoots: new Map() }
  await ensureDesktopProfile(options)
  const before = parse(source)
  const rebuilt = await readFile(patchPath, 'utf8')
  const after = parse(rebuilt)
  assert.deepEqual(after.find(row => row.id === 'documentation'), before.find(row => row.id === 'documentation'))
  assert.deepEqual(after.find(row => row.before === 'other-plugin'), { insert: [], before: 'other-plugin' })
  assert.deepEqual(after.find(row => row.insert?.some(loader => loader.id === 'flow-plugin')), { insert: [{ id: 'flow-plugin' }] })
  const group = after.flatMap(row => row.insert ?? []).find(loader => loader.id === 'legacy-theme-group')
  assert.deepEqual(group?.config, [{ id: 'grouped-plugin', name: '@community/grouped' }])
  assert.match(rebuilt, /# route is user configuration/u)
  assert.match(rebuilt, /# adjacent user comment/u)
  assert.deepEqual(after.flatMap(row => row.insert ?? []).filter(row => row.id === 'community-plugin'), before[0].insert.slice(1))
  assert.equal(after.flatMap(row => row.insert ?? []).some(row => row.id === 'ui-skin-xp'), false)
  assert.deepEqual(JSON.parse(await readFile(join(dshHome, 'skin-center-active.json'), 'utf8')), { active: 'xp' })
  assert.equal((await ensureDesktopProfile(options)).changed, false)
})

test('published aggregate loader dependencies are linked into the isolated Desktop profile', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-desktop-aggregate-loaders-'))
  try {
    const resolved = resolveRuntimePackages()
    const aggregateRoot = resolved.get('@ningbainb/dsh-web-ui-all')
    if (aggregateRoot === undefined) throw new Error('published web UI aggregate is missing')
    const loaderPackages = aggregateLoaderPackageNames(
      readFileSync(join(aggregateRoot, 'cordis.patch.yml'), 'utf8'),
    )
    const { profileDir, manifest } = await ensureDesktopProfile({ dshHome: root })

    assert.ok(loaderPackages.length > 0, 'published aggregate must declare loader packages')
    for (const name of loaderPackages) {
      const packageName = desktopFamilyPackage(name)
      assert.equal(
        MANAGED_RUNTIME_PACKAGES.includes(packageName),
        true,
        `aggregate loader package must be managed by the isolated Desktop profile: ${packageName}`,
      )
      const sourceDir = resolved.get(packageName)
      assert.notEqual(sourceDir, undefined, `aggregate loader package must resolve: ${packageName}`)
      assert.match(manifest.dependencies[packageName], /^link:/u)
      assert.equal(
        await realpath(join(profileDir, 'node_modules', ...packagePathSegments(packageName))),
        await realpath(sourceDir),
        `aggregate loader package must be linked into the Desktop profile: ${packageName}`,
      )
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('profile bootstrap preserves explicit Skin Center state and archives an unsupported legacy skin', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-desktop-retired-skin-migration-'))
  const dshHome = join(root, 'home')
  const profileDir = join(dshHome, 'profiles', 'desktop')
  const profileSkinSection = [
    '# --- dsh-skin managed (auto-generated; do not edit) ---',
    '- insert:',
    '    - id: ui-skin-qq98',
    `      name: '@deepseek-ai/dsh-client-ui-skin-qq98'`,
    '# --- end dsh-skin managed ---',
  ].join('\n')
  const homeSkinSection = [
    '# --- dsh-skin managed (auto-generated; do not edit) ---',
    '- insert:',
    '    - id: ui-skin-xp',
    `      name: '@linxin666/dsh-client-ui-skin-xp'`,
    '# --- end dsh-skin managed ---',
  ].join('\n')
  try {
    await mkdir(profileDir, { recursive: true })
    await writeFile(join(profileDir, 'cordis.patch.yml'), profileSkinSection + '\n')
    await writeFile(join(dshHome, 'cordis.patch.yml'), homeSkinSection + '\n')
    await writeFile(join(dshHome, 'skin-center-active.json'), JSON.stringify({ active: 'mint' }) + '\n')

    await ensureDesktopProfile({ dshHome, packageRoots: new Map() })

    const profilePatch = await readFile(join(profileDir, 'cordis.patch.yml'), 'utf8')
    assert.deepEqual(JSON.parse(await readFile(join(dshHome, 'skin-center-active.json'), 'utf8')), { active: 'mint' })
    assert.deepEqual(JSON.parse(await readFile(join(profileDir, '.dsh-desktop-retired-skin.json'), 'utf8')), {
      schemaVersion: 1,
      packageName: '@deepseek-ai/dsh-client-ui-skin-qq98',
      skinId: 'qq98',
      reason: 'not-bundled-by-skin-center-v2',
    })
    assert.doesNotMatch(profilePatch, /dsh-skin managed|dsh-client-ui-skin-|ui-skin-/u)
    assert.equal(await readFile(join(dshHome, 'cordis.patch.yml'), 'utf8'), '[]\n')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('retired legacy skins retain the compatible upgrade fallback instead of fresh-install defaults', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-desktop-retired-skin-fallback-'))
  const profileDir = join(root, 'profiles', 'desktop')
  try {
    await mkdir(profileDir, { recursive: true })
    await writeFile(join(profileDir, 'cordis.patch.yml'), '- insert:\n    - id: ui-skin-qq98\n      name: "@deepseek-ai/dsh-client-ui-skin-qq98"\n')
    await ensureDesktopProfile({ dshHome: root, packageRoots: new Map() })
    assert.deepEqual(JSON.parse(await readFile(join(root, 'skin-center-active.json'), 'utf8')), { active: 'blue-fantasy' })
    assert.equal(JSON.parse(await readFile(join(profileDir, '.dsh-desktop-retired-skin.json'), 'utf8')).skinId, 'qq98')
    await ensureDesktopProfile({ dshHome: root, packageRoots: new Map() })
    assert.deepEqual(JSON.parse(await readFile(join(root, 'skin-center-active.json'), 'utf8')), { active: 'blue-fantasy' })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('private pipe overlay keeps SDK startup configuration while disabling the HTTP listener', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-desktop-pipe-profile-'))
  try {
    const packageRoots = resolveRuntimePackages()
    await ensureDesktopProfile({ dshHome: root, packageRoots })
    const composed = spawnSync(
      process.execPath,
      [runtimeEntryPath(resolveDshCliPath()), '--dsh-cli', resolveDshCliPath(), '--profile', 'desktop',
        '--patch', resolve(import.meta.dirname, '../runtime-support/desktop-pipe.patch.yml'), '--dump-config'],
      { encoding: 'utf8', env: { ...process.env, DSH_HOME: root }, timeout: 60_000 },
    )
    assert.equal(composed.status, 0, composed.stderr)
    const rows = parse(composed.stdout)
    const connection = rows.find(row => row.id === 'connection')
    assert.equal(connection.name, '@deepseek-ai/dsh-client-connection')
    assert.deepEqual(connection.inject, ['webStartup'])
    assert.equal(rows.find(row => row.id === 'web-startup')?.disabled, undefined)
    for (const id of ['webserver', 'web-runtime']) {
      assert.equal(rows.find(row => row.id === id)?.disabled, true, id)
    }
    assert.equal(rows.find(row => row.id === 'desktop-pipe-webserver')?.name,
      '@ningbainb/dsh-desktop-pipe-webserver')
    const connectionSdk = await import(pathToFileURL(join(packageRoots.get(connection.name), 'lib/index.js')).href)
    assert.equal(typeof connectionSdk.HostConnectionService.prototype.admit, 'function')
    const token = rows.find(row => row.id === 'authentication-token')
    assert.equal(token.name, '@deepseek-ai/dsh-host-authentication-token')
    const tokenSdk = await import(pathToFileURL(join(packageRoots.get(token.name), 'lib/index.js')).href)
    assert.ok(tokenSdk.inject.includes('credentials'), 'The SDK authentication provider must retain its credentials dependency')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('profile bootstrap composes a JSON array with managed rows on first boot and restart', async t => {
  const home = await mkdtemp(join(tmpdir(), 'dsh-desktop-flow-patch-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const dir = join(home, 'profiles', 'desktop')
  const patch = join(dir, 'cordis.patch.yml')
  const rows = [{ id: 'workspace-controller', config: { documentsDirectory: join(home, 'Local documents') } }]
  const packages = resolveRuntimePackages()
  await mkdir(dir, { recursive: true })
  await writeFile(patch, JSON.stringify(rows))
  await ensureDesktopProfile({ dshHome: home, packageRoots: packages })
  const first = await readFile(patch, 'utf8')
  assert.deepEqual(parse(first).filter(row => row.id === rows[0].id), rows)
  const composed = spawnSync(process.execPath, [
    runtimeEntryPath(resolveDshCliPath()), '--dsh-cli', resolveDshCliPath(), '--profile', 'desktop', '--dump-config',
  ], { encoding: 'utf8', env: { ...process.env, DSH_HOME: home }, timeout: 20_000 })
  assert.equal(composed.status, 0, composed.stderr)
  await ensureDesktopProfile({ dshHome: home, packageRoots: packages })
  assert.equal(await readFile(patch, 'utf8'), first)
})

test('flow-style patch rows retain comments, alias bindings and scalar types when Desktop adds its section', () => {
  const source = '# user settings\r\n[ {id: custom-a, config: &prefs {label: "true", list: [a, b]}},\r\n'
    + '  {id: custom-b, config: *prefs} ] # retained note\r\n'
  const merged = mergeDesktopPatch(source)
  const rows = parse(merged).filter(row => row.id?.startsWith('custom-'))
  assert.deepEqual(rows, parse(source))
  assert.equal(rows[0].config, rows[1].config)
  assert.ok(merged.includes('# user settings'))
  assert.ok(merged.includes('# retained note'))
  assert.equal(mergeDesktopPatch(merged), merged)
  const tagged = mergeDesktopPatch('---\n[{id: custom-tag, config: {value: !!js process.env.DSH_RETAINED_OPTION}}]\n...\n')
  assert.match(tagged, /!!js process\.env\.DSH_RETAINED_OPTION/u)
  assert.equal(mergeDesktopPatch(tagged), tagged)
  const empty = mergeDesktopPatch('[] # empty user list\n')
  assert.ok(empty.includes('# empty user list'))
  assert.deepEqual(parse(empty), parse(mergeDesktopPatch('')))
  assert.throws(() => mergeDesktopPatch('[{id: broken}'), /invalid flow-style profile patch/u)
})

test('profile bootstrap repairs semantically empty patch documents without replacing user entries', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-desktop-empty-patch-shapes-'))
  const dshHome = join(root, 'home')
  const profileDir = join(dshHome, 'profiles', 'desktop')
  try {
    await mkdir(profileDir, { recursive: true })
    assert.equal(isSemanticallyEmptyPatch(''), true)
    assert.equal(isSemanticallyEmptyPatch('# legacy placeholder\n{}\n'), true)
    assert.equal(isSemanticallyEmptyPatch('[]\n'), true)
    assert.equal(isSemanticallyEmptyPatch('- id: retained\n'), false)
    assert.equal(isSemanticallyEmptyPatch('plugin: retained\n'), false)
    assert.equal(isSemanticallyEmptyPatch('{invalid'), false)

    await writeFile(join(dshHome, 'cordis.patch.yml'), '# legacy placeholder\n{}\n')
    await writeFile(join(profileDir, 'cordis.patch.yml'), '{}\n')
    await ensureDesktopProfile({ dshHome, packageRoots: resolveRuntimePackages() })

    assert.equal(await readFile(join(dshHome, 'cordis.patch.yml'), 'utf8'), '[]\n')
    const profilePatch = await readFile(join(profileDir, 'cordis.patch.yml'), 'utf8')
    assert.match(profilePatch, /dsh-desktop managed/u)
    assert.doesNotMatch(profilePatch, /^\{\}$/mu)
    const composed = spawnSync(
      process.execPath,
      [runtimeEntryPath(resolveDshCliPath()), '--dsh-cli', resolveDshCliPath(), '--profile', 'desktop', '--dump-config'],
      {
        encoding: 'utf8',
        env: { ...process.env, DSH_HOME: dshHome },
        timeout: 20_000,
      },
    )
    assert.equal(composed.status, 0, composed.stderr)

    await writeFile(join(dshHome, 'cordis.patch.yml'), 'plugin: retained\n')
    await ensureDesktopProfile({ dshHome, packageRoots: resolveRuntimePackages() })
    assert.equal(await readFile(join(dshHome, 'cordis.patch.yml'), 'utf8'), 'plugin: retained\n')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('profile bootstrap leaves a missing root patch absent when the pinned runtime succeeds without it', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-desktop-missing-root-patch-'))
  try {
    await ensureDesktopProfile({ dshHome: root, packageRoots: resolveRuntimePackages() })
    await assert.rejects(
      readFile(join(root, 'cordis.patch.yml'), 'utf8'),
      (error) => error?.code === 'ENOENT',
    )
    const composed = spawnSync(
      process.execPath,
      [runtimeEntryPath(resolveDshCliPath()), '--dsh-cli', resolveDshCliPath(), '--profile', 'desktop', '--dump-config'],
      {
        encoding: 'utf8',
        env: { ...process.env, DSH_HOME: root },
        timeout: 20_000,
      },
    )
    assert.equal(composed.status, 0, composed.stderr)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('profile bootstrap classifies malformed profile and root patch YAML as repairable', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-desktop-malformed-patch-'))
  const profileDir = join(root, 'profiles', 'desktop')
  try {
    await mkdir(profileDir, { recursive: true })
    await writeFile(join(profileDir, 'cordis.patch.yml'), '{invalid')
    await assert.rejects(
      ensureDesktopProfile({ dshHome: root, packageRoots: new Map() }),
      (error) => error?.code === 'desktop-profile-bootstrap-invalid'
        && classifyDesktopProfileBootstrapFailure(error) === DESKTOP_PROFILE_FAILURE_CATEGORIES.PROFILE_REPAIRABLE,
    )
    assert.equal(await readFile(join(profileDir, 'cordis.patch.yml'), 'utf8'), '{invalid')

    await writeFile(join(profileDir, 'cordis.patch.yml'), '[]\n')
    await writeFile(join(root, 'cordis.patch.yml'), '{invalid')
    await assert.rejects(
      ensureDesktopProfile({ dshHome: root, packageRoots: new Map() }),
      (error) => error?.code === 'desktop-profile-bootstrap-invalid'
        && classifyDesktopProfileBootstrapFailure(error) === DESKTOP_PROFILE_FAILURE_CATEGORIES.PROFILE_REPAIRABLE,
    )
    assert.equal(await readFile(join(root, 'cordis.patch.yml'), 'utf8'), '{invalid')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('profile bootstrap removes standalone legacy skin loaders and retires owned links', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-desktop-standalone-skin-migration-'))
  const dshHome = join(root, 'home')
  const profileDir = join(dshHome, 'profiles', 'desktop')
  const skinPackage = '@deepseek-ai/dsh-client-ui-skin-xp'
  const skinTarget = join(profileDir, 'node_modules', ...packagePathSegments(skinPackage))
  const standaloneRows = [
    '- insert:',
    '    - id: ui-skin-xp',
    `      name: '${skinPackage}'`,
    '- insert:',
    '    - id: retained-community',
    `      name: '@community/plugin'`,
    '- id: retained',
  ].join('\n')
  try {
    await mkdir(profileDir, { recursive: true })
    await mkdir(skinTarget, { recursive: true })
    await writeFile(join(skinTarget, 'package.json'), JSON.stringify({ name: skinPackage }))
    await writeFile(join(profileDir, 'package.json'), JSON.stringify({
      dependencies: { [skinPackage]: '0.1.2' },
      dsh: { profile: { bundles: [skinPackage] } },
    }))
    await writeFile(join(profileDir, '.dsh-desktop-links.json'), JSON.stringify({
      [skinPackage]: { mode: 'copy', source: 'legacy-carrier' },
    }))
    await writeFile(join(profileDir, 'cordis.patch.yml'), standaloneRows + '\n')

    const first = await ensureDesktopProfile({ dshHome, packageRoots: new Map() })
    const manifest = JSON.parse(await readFile(join(profileDir, 'package.json'), 'utf8'))
    const profilePatch = await readFile(join(profileDir, 'cordis.patch.yml'), 'utf8')
    const records = JSON.parse(await readFile(join(profileDir, '.dsh-desktop-links.json'), 'utf8'))

    assert.equal(first.changed, true)
    assert.equal(manifest.dependencies[skinPackage], undefined)
    assert.equal(manifest.dsh.profile.bundles.includes(skinPackage), false)
    assert.deepEqual(JSON.parse(await readFile(join(dshHome, 'skin-center-active.json'), 'utf8')), { active: 'xp' })
    assert.doesNotMatch(profilePatch, /dsh-client-ui-skin-|ui-skin-/u)
    assert.match(profilePatch, /- id: retained-community\r?\n\s+name: '@community\/plugin'/u)
    assert.match(profilePatch, /- id: retained/u)
    await assert.rejects(realpath(skinTarget), (error) => error?.code === 'ENOENT')
    assert.equal(records[skinPackage], undefined)

    const second = await ensureDesktopProfile({ dshHome, packageRoots: new Map() })
    assert.equal(second.changed, false)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('runtime resolver finds every bundled and desktop support package', async () => {
  const resolved = resolveRuntimePackages()
  assert.deepEqual([...resolved.keys()], [...resolved.keys()].toSorted())
  for (const packageName of MANAGED_RUNTIME_PACKAGES) {
    assert.equal(resolved.has(packageName), true, `missing ${packageName}`)
  }
  assert.deepEqual(DESKTOP_SUPPORT_PACKAGES, [
    '@deepseek-ai/dsh-agent',
    '@deepseek-ai/dsh-agent-default-model',
    '@deepseek-ai/dsh-client-ui-directory-picker-browse',
    '@deepseek-ai/dsh-deepseek-account',
    '@deepseek-ai/dsh-host-directory-picker-browse',
    '@deepseek-ai/dsh-host-webserver',
    '@deepseek-ai/dsh-llm',
    '@deepseek-ai/dsh-llm-deepseek',
    '@deepseek-ai/dsh-session',
    '@deepseek-ai/dsh-session-persistence',
    '@deepseek-ai/dsh-workspace',
  ])
  assert.equal(DSH_BOOT_RUNTIME_PACKAGES.includes('@deepseek-ai/dsh-ptc-runtime'), true)

  const aggregate = JSON.parse(readFileSync(join(resolved.get('@linxin666/dsh-web-all'), 'package.json'), 'utf8'))
  const liangshen = JSON.parse(readFileSync(join(resolved.get('@linxin666/dsh-liangshen'), 'package.json'), 'utf8'))
  const rollbackAggregate = JSON.parse(readFileSync(join(resolved.get('@ningbainb/dsh-web-ui-all'), 'package.json'), 'utf8'))
  const aggregatePatch = readFileSync(join(resolved.get('@linxin666/dsh-web-all'), 'cordis.patch.yml'), 'utf8')
  assert.equal(aggregate.version, '0.4.4')
  assert.equal(liangshen.version, '0.4.4', 'the active Liangshen row uses the published rc.2 preset registry contract')
  assert.match(resolved.get('@linxin666/dsh-liangshen'), /node_modules[\\/]@linxin666[\\/]dsh-liangshen$/u)
  assert.equal(liangshen.dsh.engines.dsh, '>=0.2.0-rc.1')
  assert.equal(liangshen.dsh.bundle.patch, './cordis.patch.yml')
  assert.equal(rollbackAggregate.version, '0.1.15', 'the retained Desktop compatibility client must use the workspace build')
  assert.match(resolved.get('@ningbainb/dsh-web-ui-all'), /packages[\\/]dsh-web-ui-all$/u)
  assert.match(
    DESKTOP_PATCH_CONFIG,
    /- id: web-ui-mode-switcher\s+name: '@ningbainb\/dsh-client-ui-mode-switcher'/u,
    'the Desktop profile must mount the Desktop-owned mode switcher',
  )
  assert.match(
    aggregatePatch,
    /- id: web-ui-community-plugins\s+name: '@linxin666\/dsh-client-ui-community-plugins'/u,
    'the aggregate keeps the community plugin index available',
  )
  assert.deepEqual(DESKTOP_RUNTIME_OVERRIDE_PACKAGES, [
    '@ningbainb/dsh-client-ui-web-ui-settings',
    '@linxin666/dsh-liangshen',
    '@ningbainb/dsh-live-stats',
    '@ningbainb/dsh-remote-web-ui',
    '@linxin666/dsh-skins',
    '@ningbainb/dsh-web-ui-all',
  ].toSorted())
  assert.deepEqual(DESKTOP_AGGREGATE_WORKSPACE_OVERRIDE_PACKAGES, [
    '@ningbainb/dsh-client-ui-aionui-panel',
    '@ningbainb/dsh-client-ui-git-graph',
    '@ningbainb/dsh-client-ui-model-preferences',
    '@ningbainb/dsh-client-ui-task-board',
    '@ningbainb/dsh-ssh',
    '@ningbainb/dsh-tool-describe-image',
    '@ningbainb/dsh-agent-inbox',
    '@ningbainb/dsh-chat-artifacts',
    '@ningbainb/dsh-council',
    '@ningbainb/dsh-checkpoints',
    '@ningbainb/dsh-data-location',
    '@ningbainb/dsh-doc-ingest',
    '@ningbainb/dsh-im-hub',
    '@ningbainb/dsh-llm-antigravity',
    '@ningbainb/dsh-local-search',
    '@ningbainb/dsh-memory',
    '@ningbainb/dsh-personal-prompt',
    '@ningbainb/dsh-privacy-shield',
    '@ningbainb/dsh-user-scope',
    '@ningbainb/dsh-utility-kit',
    '@ningbainb/dsh-win-control',
    '@ningbainb/nbfast',
  ].toSorted())
  const bootRuntime = resolveRuntimePackages(DSH_BOOT_RUNTIME_PACKAGES)
  const basePatch = readFileSync(join(bootRuntime.get('@deepseek-ai/dsh-base'), 'cordis.patch.yml'), 'utf8')
  assert.match(
    basePatch,
    /- id: compaction-basic\s+name: '@deepseek-ai\/dsh-compaction-basic'/u,
    'the official base bundle must mount conversation compaction',
  )
  assert.match(
    basePatch,
    /- id: command-compact\s+name: '@deepseek-ai\/dsh-command-compact'/u,
    'the official base bundle must expose the /compact command',
  )
  assert.match(
    resolved.get('@ningbainb/dsh-client-ui-web-ui-settings'),
    /packages[\\/]dsh-web-ui-settings$/u,
  )
  assert.match(
    resolved.get('@ningbainb/dsh-remote-web-ui'),
    /packages[\\/]dsh-remote-web-ui$/u,
    'the mobile authorization boundary must resolve from the Desktop workspace override',
  )
  for (const packageName of AGGREGATED_BUNDLES) {
    if (
      DESKTOP_RUNTIME_OVERRIDE_PACKAGES.includes(packageName)
      || DESKTOP_PUBLISHED_OVERRIDE_PACKAGES.includes(packageName)
      || DESKTOP_AGGREGATE_WORKSPACE_OVERRIDE_PACKAGES.includes(packageName)
      || packageName === 'dsh-better-sidebar'
    ) continue
    const manifest = JSON.parse(readFileSync(join(resolved.get(packageName), 'package.json'), 'utf8'))
    const declaredVersion = aggregate.dependencies?.[packageName]
    assert.equal(manifest.version, /^\d+\.\d+\.\d+/.test(declaredVersion ?? '') ? declaredVersion : aggregate.version, `${packageName} did not resolve from the aggregate release`)
  }
  const reviewedPublicVersions = {
    '@linxin666/dsh-chat-recovery': '0.3.5',
    '@linxin666/dsh-pet': '0.4.4',
    '@linxin666/dsh-client-ui-skin-center': '0.4.4',
    '@linxin666/dsh-client-ui-model-capabilities': '0.4.4',
    '@linxin666/dsh-client-ui-plugin-manager': '0.4.4',
    '@linxin666/dsh-client-ui-skill-explorer': '0.4.4',
    '@linxin666/dsh-desktop-launcher': '0.3.13',
  }
  const skinManifest = JSON.parse(readFileSync(join(resolved.get('@linxin666/dsh-skins'), 'package.json'), 'utf8'))
  assert.equal(skinManifest.version, '0.1.15')
  assert.match(resolved.get('@linxin666/dsh-skins'), /packages[\\/]dsh-skins$/u)
  assert.deepEqual(DESKTOP_PUBLISHED_OVERRIDE_PACKAGES, Object.keys(reviewedPublicVersions).toSorted())
  for (const [name, version] of Object.entries(reviewedPublicVersions)) {
    const manifest = JSON.parse(readFileSync(join(resolved.get(name), 'package.json'), 'utf8'))
    assert.equal(manifest.version, version, `${name} must use its reviewed public release`)
  }
  for (const packageName of DESKTOP_AGGREGATE_WORKSPACE_OVERRIDE_PACKAGES) {
    assert.match(resolved.get(packageName), /packages[\\/](?:dsh-agent-inbox|dsh-llm-antigravity|dsh-aionui-panel|dsh-chat-artifacts|dsh-checkpoints|dsh-council|dsh-data-location|dsh-git-graph|dsh-model-preferences|dsh-task-board|dsh-memory|dsh-personal-prompt|dsh-privacy-shield|dsh-pet|dsh-ssh|dsh-tool-describe-image|dsh-user-scope|dsh-utility-kit|dsh-win-control|nbfast|dsh-doc-ingest|dsh-local-search|dsh-im-hub|skins[\\/]skin-center)$/u)
  }
  const aionRoot = resolved.get('@ningbainb/dsh-client-ui-aionui-panel')
  assert.match(aionRoot, /packages[\\/]dsh-aionui-panel$/u)
  const aionManifest = JSON.parse(readFileSync(join(aionRoot, 'package.json'), 'utf8'))
  const aionHost = readFileSync(join(aionRoot, 'lib', 'index.js'), 'utf8')
  const aionClient = readFileSync(join(aionRoot, 'lib', 'client.js'), 'utf8')
  const desktopCompatRoot = resolved.get('@ningbainb/dsh-desktop-compat')
  const desktopCompatHost = readFileSync(join(desktopCompatRoot, 'lib', 'index.js'), 'utf8')
  const desktopOpenPolicy = await import(pathToFileURL(join(desktopCompatRoot, 'lib', 'workspace-file-open-policy.js')).href)
  assert.equal(aionManifest.dsh.compatibility.capabilities.includes('workspace-files.open'), true)
  assert.doesNotMatch(aionHost, /\/aionui-panel\/desktop-open-target/u)
  assert.match(aionClient, /openWorkspaceFile/u)
  assert.match(desktopCompatHost, /\/desktop\/workspace-file-open-target/u)
  assert.match(desktopCompatHost, /resolveByPath/u)
  assert.equal(desktopOpenPolicy.isSafeDesktopWorkspaceFileOpenPath('README.md'), true)
  assert.equal(desktopOpenPolicy.isSafeDesktopWorkspaceFileOpenPath('payload.cmd'), false)
})

async function createIsolatedDshCli(root) {
  // DSH deliberately resolves profile bundles from its own installation before
  // the profile. In this workspace, that lookup can otherwise discover the
  // older local aggregate package via pnpm's workspace-link layer. Recreate
  // the relevant package-install layout in the test temp directory so this
  // composition assertion exercises the app's pinned published aggregate.
  const sourceDshRoot = dirname(dirname(resolveDshCliPath()))
  const sourceModules = dirname(dirname(sourceDshRoot))
  const sourceDeepseekScope = join(sourceModules, '@deepseek-ai')
  const isolatedModules = join(root, 'runtime', 'node_modules')
  const isolatedDeepseekScope = join(isolatedModules, '@deepseek-ai')
  const isolatedDshRoot = join(isolatedDeepseekScope, 'dsh')

  await mkdir(isolatedDeepseekScope, { recursive: true })
  await cp(sourceDshRoot, isolatedDshRoot, { recursive: true })
  for (const entry of await readdir(sourceModules, { withFileTypes: true })) {
    if (entry.name === '.bin' || entry.name === '@deepseek-ai' || entry.name === '@ningbainb') continue
    await symlink(resolve(sourceModules, entry.name), join(isolatedModules, entry.name), 'junction')
  }
  for (const entry of await readdir(sourceDeepseekScope, { withFileTypes: true })) {
    if (entry.name === 'dsh') continue
    await symlink(resolve(sourceDeepseekScope, entry.name), join(isolatedDeepseekScope, entry.name), 'junction')
  }

  const aggregateRoot = resolveRuntimePackages(['@ningbainb/dsh-web-ui-all'])
    .get('@ningbainb/dsh-web-ui-all')
  if (aggregateRoot === undefined) throw new Error('published web UI aggregate is missing')
  const isolatedNingbainbScope = join(isolatedModules, '@ningbainb')
  await mkdir(isolatedNingbainbScope, { recursive: true })
  await symlink(aggregateRoot, join(isolatedNingbainbScope, 'dsh-web-ui-all'), 'junction')

  return join(isolatedDshRoot, 'lib', 'bin.js')
}

test('desktop runtime launcher composes the isolated desktop profile', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-desktop-compose-'))
  try {
    await ensureDesktopProfile({ dshHome: root })
    const isolatedCliPath = await createIsolatedDshCli(root)
    const result = spawnSync(
      process.execPath,
      [runtimeEntryPath(isolatedCliPath), '--dsh-cli', isolatedCliPath, '--profile', 'desktop', '--dump-config'],
      {
        encoding: 'utf8',
        env: { ...process.env, DSH_HOME: root },
        timeout: 20_000,
      },
    )
    assert.equal(result.status, 0, result.stderr)
    assert.match(result.stdout, /- id: ui-task-board/)
    assert.equal(result.stdout.match(/- id: web-ui-mode-switcher/gu)?.length, 1)
    assert.match(result.stdout, /- id: web-ui-plugin-manager/)
    assert.equal(result.stdout.match(/name: ["']@deepseek-ai\/dsh-client-ui-plugin-manager["']/gu)?.length, 1)
    assert.match(result.stdout, /- id: ui-plugin-manager\s*\n\s*name: ["']@deepseek-ai\/dsh-client-ui-plugin-manager["']/u)
    assert.match(result.stdout, /- id: web-ui-plugin-manager\s*\n\s*name: ["']@linxin666\/dsh-web-all\/plugin-manager["']/u)
    assert.match(result.stdout, /- id: ui-skill-explorer/)
    assert.match(result.stdout, /- id: better-sidebar/)
    assert.doesNotMatch(result.stdout, /- id: web-ui-better-sidebar/u)
    assert.match(result.stdout, /- id: web-ui-skin-center/)
    assert.match(result.stdout, /- id: pet/)
    assert.match(result.stdout, /- id: web-ui-remote-web-ui/)
    assert.match(result.stdout, /- id: web-ui-remote-web-ui\s*\n\s*name: ["']@ningbainb\/dsh-remote-web-ui["']/u)
    assert.equal(result.stdout.match(/name: ["']@ningbainb\/dsh-remote-web-ui["']/gu)?.length, 1)
    assert.doesNotMatch(result.stdout, /name: ["']@linxin666\/dsh-web-all\/remote-web-ui["']/u)
    assert.match(result.stdout, /- id: live-stats/)
    assert.match(result.stdout, /directory-picker-desktop-host/)
    assert.match(result.stdout, /dsh-host-directory-picker-browse/)
    assert.match(result.stdout, /directory-picker-desktop-client/)
    assert.match(result.stdout, /dsh-client-ui-directory-picker-browse/)
    assert.doesNotMatch(result.stdout, /- id: dsh-market/u)
    assert.match(result.stdout, /- id: llm-deepseek[\s\S]*?maxRetries: 4/u)
    assert.match(result.stdout, /- id: llm-deepseek[\s\S]*?STREAM_CLOSED/u)
    assert.doesNotMatch(result.stdout, /- id: dsh-plugin-hub/)
    assert.match(result.stdout, /- id: llm-pi-ai/)
    assert.match(result.stdout, /name: ["']@deepseek-ai\/dsh-llm-pi-ai["']/u)
    assert.match(result.stdout, /- id: llm-pi-ai[\s\S]*?providers:\s*\n\s+openai-codex: \{\}/u)
    assert.doesNotMatch(result.stdout, /name: dsh-codex-connect/)
    assert.match(result.stdout, /- id: reasoning-slider/)
    assert.match(result.stdout, /- id: im-qqbot[\s\S]*?disabled: true/)
    assert.doesNotMatch(result.stdout, /dsh-host-directory-picker-native/)

    const profileDir = join(root, 'profiles', 'desktop')
    await setAgentTeamProfileEnabled({ profileDir, enabled: true })
    await ensureDesktopProfile({ dshHome: root })
    const agentTeamResult = spawnSync(
      process.execPath,
      [runtimeEntryPath(isolatedCliPath), '--dsh-cli', isolatedCliPath, '--profile', 'desktop', '--dump-config'],
      {
        encoding: 'utf8',
        env: { ...process.env, DSH_HOME: root },
        timeout: 20_000,
      },
    )
    assert.equal(agentTeamResult.status, 0, agentTeamResult.stderr)
    assert.match(agentTeamResult.stdout, /- id: agent-team/u)
    assert.match(agentTeamResult.stdout, /- id: tool-agent-team/u)
    assert.match(agentTeamResult.stdout, /- id: tool-subagent-control[\s\S]*?disabled: true/u)
    assert.equal(await readAgentTeamProfileEnabled({ profileDir }), true)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
