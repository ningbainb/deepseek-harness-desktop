import test from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { validateFeatureBaseline } from './verify-feature-baseline.mjs'
import { inspectCordisPatch } from './aggregate-manifest.mjs'

const mockBaseline = {
  plugins: [
    {
      id: 'mock-plugin',
      package: '@linxin666/dsh-mock-plugin',
      path: 'packages/dsh-mock-plugin',
      description: 'Mock feature plugin',
      patchId: 'mock-plugin',
      requiredInAggregate: true,
      requiredInCordisPatch: true,
      requiredInDesktop: true,
    },
  ],
  desktopBuiltins: ['@deepseek-ai/dsh-base', 'mock-builtin-bundle'],
  desktopSurfaces: [
    {
      id: 'mock-surface',
      name: 'Mock Desktop Surface',
      e2eScript: 'scripts/mock-e2e.mjs',
    },
  ],
  skinCatalog: ['mock-theme'],
}

const mockAggregate = {
  patchFrom: ['../dsh-mock-plugin'],
  deps: ['../dsh-mock-plugin'],
}

const mockCordisPatch = '- insert:\n    - id: mock-plugin\n      name: "@linxin666/dsh-mock-plugin"'
const mockAggregatePkg = {
  dependencies: {
    '@linxin666/dsh-mock-plugin': 'workspace:*',
  },
}
const mockDesktopPkg = {
  dependencies: {
    '@linxin666/dsh-mock-plugin': 'workspace:*',
    '@deepseek-ai/dsh-base': '0.1.1',
    'mock-builtin-bundle': '1.0.0',
  },
}
const mockDesktopProfile = {
  BUILTIN_BUNDLES: ['@deepseek-ai/dsh-base', 'mock-builtin-bundle'],
  AGGREGATED_BUNDLES: ['@linxin666/dsh-mock-plugin'],
  DEPENDENCY_ONLY_BUNDLES: [],
  AGENT_TEAM_RUNTIME_PACKAGES: [],
  BUILTIN_SKIN_IDS: ['mock-theme'],
  DESKTOP_MANAGED_PATCH: mockCordisPatch,
}

test('validates complete baseline successfully', () => {
  const { errors } = validateFeatureBaseline(
    mockBaseline,
    mockAggregate,
    mockCordisPatch,
    mockAggregatePkg,
    mockDesktopPkg,
    mockDesktopProfile,
    () => true
  )
  assert.equal(errors.length, 0)
})

function errorsFor({ aggregate = mockAggregate, patch = mockCordisPatch, profile = mockDesktopProfile } = {}) {
  return validateFeatureBaseline(mockBaseline, aggregate, patch, mockAggregatePkg, mockDesktopPkg, profile, () => true).errors
}

test('the aggregate and dependency declarations cannot cover a missing Desktop mount', () => {
  for (const desktopPatch of [
    '# This package is still installed',
    mockCordisPatch.replace('@linxin666/dsh-mock-plugin', '@linxin666/dsh-similar-plugin'),
    mockCordisPatch + '\n- id: mock-plugin\n  disabled: true',
  ]) {
    const errors = errorsFor({ profile: { ...mockDesktopProfile, DESKTOP_MANAGED_PATCH: desktopPatch } })
    assert.ok(errors.some(error => error.includes('[PROFILE BUNDLE MISSING]')), desktopPatch)
  }
  const aliasedId = mockCordisPatch.replace('id: mock-plugin', 'id: desktop-mock-plugin')
  assert.deepEqual(errorsFor({ profile: { ...mockDesktopProfile, DESKTOP_MANAGED_PATCH: aliasedId } }), [])
})

test('a legacy association requires its carrier, enabled row, and configured plugin', () => {
  const workspacePackage = '@ningbainb/dsh-liangshen'
  const pinnedPackage = '@linxin666/dsh-liangshen'
  const baseline = { ...mockBaseline, plugins: [{
    ...mockBaseline.plugins[0], package: workspacePackage, desktopMount: 'via-legacy-web-all',
    desktopPatchId: 'legacy-mock', desktopWrapper: 'legacy-web-all/mock',
  }] }
  const standalone = mockCordisPatch.replace('@linxin666/dsh-mock-plugin', workspacePackage)
  const aggregatePackage = { dependencies: { [workspacePackage]: 'workspace:*' } }
  const desktopPackage = { dependencies: { ...mockDesktopPkg.dependencies, [pinnedPackage]: '0.4.4' } }
  const legacyPatch = [
    '- insert:',
    '    - id: legacy-mock',
    '      name: legacy-web-all/mock',
    '      config:',
    '        plugin: "' + pinnedPackage + '"',
    '- id: legacy-mock',
    '  disabled: true',
  ].join('\n')
  const managed = '- id: legacy-mock\n  disabled: false'
  const profile = {
    ...mockDesktopProfile,
    BUILTIN_BUNDLES: [...mockDesktopProfile.BUILTIN_BUNDLES, '@linxin666/dsh-web-all'],
    LEGACY_WEB_ALL_PATCH: legacyPatch,
    DESKTOP_MANAGED_PATCH: managed,
  }
  const check = value => validateFeatureBaseline(baseline, mockAggregate, standalone, aggregatePackage, desktopPackage, value, () => true).errors
  const missing = value => check(value).some(error => error.includes('[PROFILE BUNDLE MISSING]'))
  assert.deepEqual(check(profile), [])
  assert.equal(missing({ ...profile, BUILTIN_BUNDLES: mockDesktopProfile.BUILTIN_BUNDLES }), true)
  assert.equal(missing({ ...profile, DESKTOP_MANAGED_PATCH: '' }), true)
  const disable = managed + '\n- id: legacy-mock\n  disabled: true'
  assert.equal(missing({ ...profile, DESKTOP_MANAGED_PATCH: disable }), true)
  const change = managed + '\n- id: legacy-mock\n  config:\n    plugin: "other-package"'
  assert.equal(missing({ ...profile, DESKTOP_MANAGED_PATCH: change }), true)
  const workspaceOverride = change.replace('other-package', workspacePackage)
  assert.equal(missing({ ...profile, DESKTOP_MANAGED_PATCH: workspaceOverride }), true)
})

test('requires the actual aggregate directory for both patch sources and installed children', () => {
  for (const section of ['patchFrom', 'deps']) {
    const errors = errorsFor({ aggregate: { ...mockAggregate, [section]: ['../retired/dsh-mock-plugin', '../dsh-mock-plugin-preview'] } })
    assert.ok(errors.some(error => error.includes('[AGGREGATE DRIFT]') && error.includes(section)))
  }
})

test('requires an enabled insert row containing the exact id and package together', () => {
  for (const patch of [
    '# - id: mock-plugin\n#   name: "@linxin666/dsh-mock-plugin"',
    mockCordisPatch.replace('id: mock-plugin', 'id: mock-plugin-preview'),
    mockCordisPatch.replace('name: "@linxin666/dsh-mock-plugin"', 'name: "wrong-package"'),
    mockCordisPatch + '\n      disabled: true',
    mockCordisPatch + '\n- id: mock-plugin\n  disabled: true',
    '- id: mock-plugin\n  name: "@linxin666/dsh-mock-plugin"',
    '- insert:\n    - id: other\n      name: "other"\n      config:\n        rows:\n          - id: mock-plugin\n            name: "@linxin666/dsh-mock-plugin"',
  ]) assert.ok(errorsFor({ patch }).some(error => error.includes('[PATCH MISSING]')), patch)
  assert.deepEqual(errorsFor({ patch: mockCordisPatch.replace('id: mock-plugin', "id: 'mock-plugin'") + '\n      disabled: false' }), [])
  assert.deepEqual(errorsFor({ patch: mockCordisPatch + '\n      config:\n        disabled: true\n- id: mock-plugin\n  disabled: false' }), [])
  assert.deepEqual(errorsFor({ patch: mockCordisPatch + '\n- id: mock-plugin\n  name: "other-package"\n  disabled: true' }), [])
})

test('aggregate baseline uses the same inline and guarded overrides as the Cordis loader', () => {
  const insert = '- insert: [{name: "@linxin666/dsh-mock-plugin", id: mock-plugin}]'
  assert.deepEqual(errorsFor({ patch: insert }), [])
  const wrongName = '\n- {id: mock-plugin, name: other-package, disabled: true}'
  assert.deepEqual(errorsFor({ patch: insert + wrongName }), [])
  const disable = '\n- {id: mock-plugin, disabled: true}'
  assert.ok(errorsFor({ patch: mockCordisPatch + disable }).some(error => error.includes('[PATCH MISSING]')))
  assert.deepEqual(errorsFor({ patch: insert + disable + '\n- {id: mock-plugin, disabled: false}' }), [])
})

test('a duplicate inline insert cannot replace a protected published mount silently', () => {
  const override = '\n- insert: [{id: mock-plugin, name: "@linxin666/dsh-mock-plugin"}]'
  assert.ok(errorsFor({ patch: mockCordisPatch + override }).some(error => error.includes('[PATCH DUPLICATE]')))
})

test('comments, retired registrations and other profile roles do not preserve a missing entry', () => {
  const profile = {
    ...mockDesktopProfile, BUILTIN_BUNDLES: [], AGGREGATED_BUNDLES: [], BUILTIN_SKIN_IDS: [],
    DESKTOP_MANAGED_PATCH: '# The original mount was removed',
    RETIRED_MANAGED_PACKAGES: ['mock-builtin-bundle', '@linxin666/dsh-mock-plugin', 'mock-theme'],
    AGENT_TEAM_RUNTIME_PACKAGES: ['mock-builtin-bundle'],
  }
  const errors = errorsFor({ profile })
  for (const label of ['[PROFILE BUNDLE MISSING]', '[DESKTOP BUILTIN MISSING]', '[THEME SKIN MISSING]']) {
    assert.ok(errors.some(error => error.includes(label)), label)
  }
})

function sourceBlock(directory, source) {
  const errors = []
  const block = inspectCordisPatch(source, directory + '/cordis.patch.yml', errors)
  assert.deepEqual(errors, [])
  return { directory, ...block }
}

test('an override in the source can disable a protected row even when the generated patch is stale', () => {
  const directory = fileURLToPath(new URL('../packages/dsh-mock-plugin', import.meta.url))
  const source = mockCordisPatch + '\n- {id: mock-plugin, disabled: true}'
  const aggregate = { ...mockAggregate, blocks: [sourceBlock(directory, source)] }
  assert.ok(errorsFor({ aggregate }).some(error => error.includes('[PATCH MISSING]')))
})

test('a later sibling override may enable a protected insert, but cannot supply a missing source insert', () => {
  const directory = fileURLToPath(new URL('../packages/dsh-mock-plugin', import.meta.url))
  const owner = sourceBlock(directory, mockCordisPatch + '\n      disabled: true')
  const sibling = sourceBlock(directory + '-sibling', '- {id: mock-plugin, disabled: false}')
  const patch = mockCordisPatch + '\n      disabled: true\n- id: mock-plugin\n  disabled: false'
  const check = blocks => errorsFor({ aggregate: { ...mockAggregate, blocks }, patch })
  assert.deepEqual(check([owner, sibling]), [])
  assert.ok(check([sibling, owner]).some(error => error.includes('[PATCH MISSING]')))
  assert.ok(check([sourceBlock(directory, ''), sourceBlock(sibling.directory, mockCordisPatch)])
    .some(error => error.includes('[PATCH MISSING]')))
})

test('production dependencies cannot be replaced by development-only registrations', () => {
  const { errors } = validateFeatureBaseline(mockBaseline, mockAggregate, mockCordisPatch,
    { devDependencies: mockAggregatePkg.dependencies }, { devDependencies: mockDesktopPkg.dependencies },
    mockDesktopProfile, () => true)
  assert.ok(errors.some(error => error.includes('[AGGREGATE DEP MISSING]')))
  assert.ok(errors.some(error => error.includes('[DESKTOP DEPENDENCY REMOVED]')))
})

test('detects missing plugin directory', () => {
  const { errors } = validateFeatureBaseline(
    mockBaseline,
    mockAggregate,
    mockCordisPatch,
    mockAggregatePkg,
    mockDesktopPkg,
    mockDesktopProfile,
    (path) => !path.includes('packages/dsh-mock-plugin')
  )
  assert.ok(errors.some((e) => e.includes('[PLUGIN REMOVED]')))
})

test('detects missing plugin in aggregate manifest', () => {
  const emptyAggregate = { patchFrom: [], deps: [] }
  const { errors } = validateFeatureBaseline(
    mockBaseline,
    emptyAggregate,
    mockCordisPatch,
    mockAggregatePkg,
    mockDesktopPkg,
    mockDesktopProfile,
    () => true
  )
  assert.ok(errors.some((e) => e.includes('[AGGREGATE DRIFT]')))
})

test('detects missing cordis patch row', () => {
  const { errors } = validateFeatureBaseline(
    mockBaseline,
    mockAggregate,
    '# empty patch',
    mockAggregatePkg,
    mockDesktopPkg,
    mockDesktopProfile,
    () => true
  )
  assert.ok(errors.some((e) => e.includes('[PATCH MISSING]')))
})

test('detects removed dependency in aggregate package.json', () => {
  const emptyAggregatePkg = { dependencies: {} }
  const { errors } = validateFeatureBaseline(
    mockBaseline,
    mockAggregate,
    mockCordisPatch,
    emptyAggregatePkg,
    mockDesktopPkg,
    mockDesktopProfile,
    () => true
  )
  assert.ok(errors.some((e) => e.includes('[AGGREGATE DEP MISSING]')))
})

test('detects removed dependency in desktop package.json', () => {
  const emptyDesktopPkg = { dependencies: {} }
  const { errors } = validateFeatureBaseline(
    mockBaseline,
    mockAggregate,
    mockCordisPatch,
    mockAggregatePkg,
    emptyDesktopPkg,
    mockDesktopProfile,
    () => true
  )
  assert.ok(errors.some((e) => e.includes('[DESKTOP DEPENDENCY REMOVED]')))
})

test('detects removed builtin bundle in profile.mjs', () => {
  const profileWithoutBuiltin = { ...mockDesktopProfile, BUILTIN_BUNDLES: ['@deepseek-ai/dsh-base'] }
  const { errors } = validateFeatureBaseline(
    mockBaseline,
    mockAggregate,
    mockCordisPatch,
    mockAggregatePkg,
    mockDesktopPkg,
    profileWithoutBuiltin,
    () => true
  )
  assert.ok(errors.some((e) => e.includes('[DESKTOP BUILTIN MISSING]')))
})

test('detects missing surface e2e test script', () => {
  const { errors } = validateFeatureBaseline(
    mockBaseline,
    mockAggregate,
    mockCordisPatch,
    mockAggregatePkg,
    mockDesktopPkg,
    mockDesktopProfile,
    (path) => !path.includes('mock-e2e.mjs')
  )
  assert.ok(errors.some((e) => e.includes('[E2E VERIFICATION SCRIPT MISSING]')))
})

test('detects missing theme skin in catalog', () => {
  const profileWithoutSkin = { ...mockDesktopProfile, BUILTIN_SKIN_IDS: [] }
  const { errors } = validateFeatureBaseline(
    mockBaseline,
    mockAggregate,
    mockCordisPatch,
    mockAggregatePkg,
    mockDesktopPkg,
    profileWithoutSkin,
    () => true
  )
  assert.ok(errors.some((e) => e.includes('[THEME SKIN MISSING]')))
})
