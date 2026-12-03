import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { describe } from 'node:test'

import {
  baseVersion,
  runtimeManifests,
  checkRuntimeIdentityGraph,
  collectIdentityPackages,
  parseLockfileImporters,
  parseLockfileResolutions,
} from './runtime-graph-check.mjs'

/** Fixtures are trimmed pnpm-lock.yaml v9 documents. */
const header = (body) => `lockfileVersion: '9.0'\n\npackages:\n\n${body}`

const entry = (name, version) => `  '${name}@${version}':\n    resolution: {integrity: sha512-fixture}\n`

describe('baseVersion', () => {
  test('strips a pnpm peer-resolution suffix', () => {
    assert.equal(baseVersion('0.1.1-rc.1(5493e0ab460eb504a0593977b284c2a8)'), '0.1.1-rc.1')
  })

  test('strips a nested peer suffix that itself contains an @scope', () => {
    assert.equal(baseVersion('0.1.1-rc.1(@deepseek-ai/cordis@4.0.1)'), '0.1.1-rc.1')
  })

  test('leaves a plain version untouched', () => {
    assert.equal(baseVersion('0.1.1-rc.1'), '0.1.1-rc.1')
  })
})

describe('parseLockfileResolutions', () => {
  test('reads YAML keys independently of single quotes and explicit mapping syntax', () => {
    const lockfile = header([
      '  "@deepseek-ai/dsh-tools@0.1.1": {resolution: {integrity: sha512-first}}',
      '  ? "@deepseek-ai/dsh-tools@0.1.2"',
      '  : resolution: {integrity: sha512-second}',
      '  yaml@2.9.0: {resolution: {integrity: sha512-third}}',
    ].join('\n'))
    assert.deepEqual([...parseLockfileResolutions(lockfile).get('@deepseek-ai/dsh-tools')], ['0.1.1', '0.1.2'])
    assert.deepEqual([...parseLockfileResolutions(lockfile).get('yaml')], ['2.9.0'])
  })
  test('collects distinct versions per package', () => {
    const resolutions = parseLockfileResolutions(header(
      entry('@deepseek-ai/dsh-tools', '0.1.1-rc.1')
      + entry('@deepseek-ai/dsh-tools', '0.1.2'),
    ))
    assert.deepEqual([...resolutions.get('@deepseek-ai/dsh-tools')].sort(), ['0.1.1-rc.1', '0.1.2'])
  })

  test('collapses peer variants of one version into a single resolution', () => {
    const resolutions = parseLockfileResolutions(header(
      entry('@deepseek-ai/dsh-tools', '0.1.1-rc.1')
      + entry('@deepseek-ai/dsh-tools', '0.1.1-rc.1(5493e0ab460eb504a0593977b284c2a8)'),
    ))
    assert.deepEqual([...resolutions.get('@deepseek-ai/dsh-tools')], ['0.1.1-rc.1'])
  })

  test('returns an empty map for an empty lockfile', () => {
    assert.equal(parseLockfileResolutions('').size, 0)
    assert.equal(parseLockfileResolutions(undefined).size, 0)
  })
})

describe('parseLockfileImporters', () => {
  test('retains actual versions, quoted importer paths and optional dependency sections', () => {
    const lockfile = [
      'importers:',
      '  "packages/with spaces":',
      '    optionalDependencies:',
      '      "@deepseek-ai/dsh-tools": {specifier: "^0.1.1", version: "0.1.2(peer@1)"}',
    ].join('\n')
    assert.deepEqual(parseLockfileImporters(lockfile).get('packages/with spaces')?.get('@deepseek-ai/dsh-tools'), {
      specifier: '^0.1.1', section: 'optionalDependencies', version: '0.1.2(peer@1)',
    })
  })
  test('records the declared specifier and which section asked for it', () => {
    const lockfile = [
      "lockfileVersion: '9.0'",
      '',
      'importers:',
      '',
      '  apps/dsh-desktop:',
      '    dependencies:',
      "      '@deepseek-ai/dsh-tools':",
      '        specifier: 0.1.1-rc.1',
      '        version: 0.1.1-rc.1(abc)',
      '',
      '  packages/dsh-live-stats:',
      '    devDependencies:',
      "      '@deepseek-ai/dsh-tools':",
      '        specifier: ^0.1.1-rc.1',
      '        version: 0.1.1-rc.1(abc)',
      '',
    ].join('\n')
    const importers = parseLockfileImporters(lockfile)
    assert.equal(importers.get('apps/dsh-desktop').get('@deepseek-ai/dsh-tools').specifier, '0.1.1-rc.1')
    assert.equal(importers.get('apps/dsh-desktop').get('@deepseek-ai/dsh-tools').section, 'dependencies')
    assert.equal(importers.get('packages/dsh-live-stats').get('@deepseek-ai/dsh-tools').specifier, '^0.1.1-rc.1')
    assert.equal(importers.get('packages/dsh-live-stats').get('@deepseek-ai/dsh-tools').section, 'devDependencies')
  })
})

describe('collectIdentityPackages', () => {
  test('the optional declaration replaces a required declaration with the same name', () => {
    assert.deepEqual(collectIdentityPackages([{
      dependencies: { 'sdk-alias': 'npm:@deepseek-ai/dsh-error@0.1.2' },
      optionalDependencies: { 'sdk-alias': 'npm:@deepseek-ai/dsh-tools@0.1.2' },
    }]), ['@deepseek-ai/dsh-tools'])
  })

  test('protects optional SDK packages and the canonical targets of npm aliases', () => {
    assert.deepEqual(collectIdentityPackages([{
      dependencies: { 'error-api': 'npm:@deepseek-ai/dsh-error@0.1.2' },
      optionalDependencies: { '@deepseek-ai/dsh-tools': '0.1.2' },
      devDependencies: { 'session-test': 'npm:@deepseek-ai/dsh-session@0.1.2' },
    }]), ['@deepseek-ai/dsh-error', '@deepseek-ai/dsh-tools'])
  })
  test('takes runtime dependencies only, never devDependencies', () => {
    const identity = collectIdentityPackages([
      { name: 'app', dependencies: { '@deepseek-ai/dsh-tools': '0.1.1-rc.1' } },
      {
        name: 'plugin',
        dependencies: { '@deepseek-ai/dsh-settings': '0.1.1-rc.1' },
        devDependencies: { '@deepseek-ai/dsh-llm': '^0.1.1-rc.1', tsdown: '^0.22.2' },
      },
    ])
    assert.deepEqual(identity, ['@deepseek-ai/dsh-settings', '@deepseek-ai/dsh-tools'])
  })

  test('ignores non-SDK packages entirely', () => {
    assert.deepEqual(
      collectIdentityPackages([{ dependencies: { react: '^18.3.1', 'node-pty': '1.2.0-beta.15' } }]),
      [],
    )
  })
})

describe('checkRuntimeIdentityGraph', () => {
  test('malformed YAML fails closed even when it contains a valid-looking package version', () => {
    for (const suffix of ['\ninvalid: [', '\npackages: {}']) {
      const lockfileText = header(entry('@deepseek-ai/dsh-tools', '0.1.2')) + suffix
      const problems = checkRuntimeIdentityGraph({ lockfileText, identityPackages: ['@deepseek-ai/dsh-tools'] })
      assert.equal(problems[0]?.kind, 'unanalyzable')
    }
  })

  test('a package key without resolution data cannot verify identity', () => {
    const lockfileText = header(entry('@deepseek-ai/dsh-session', '0.1.2') + "  '@deepseek-ai/dsh-tools@0.1.2':\n    engines: {node: '>=22'}\n")
    assert.deepEqual(checkRuntimeIdentityGraph({ lockfileText, identityPackages: ['@deepseek-ai/dsh-tools'] }), [
      { kind: 'missing-resolution', name: '@deepseek-ai/dsh-tools', versions: [] },
    ])
  })
  // Case 1: one version -> pass.
  test('case 1 - a single resolved version passes', () => {
    const problems = checkRuntimeIdentityGraph({
      lockfileText: header(
        entry('@deepseek-ai/dsh-tools', '0.1.1-rc.1')
        + entry('@deepseek-ai/dsh-session', '0.1.1-rc.1'),
      ),
      identityPackages: ['@deepseek-ai/dsh-tools', '@deepseek-ai/dsh-session'],
    })
    assert.deepEqual(problems, [])
  })

  // Case 2: two identity-sensitive versions -> fail, with both versions reported.
  test('case 2 - two versions of an identity package fail', () => {
    const problems = checkRuntimeIdentityGraph({
      lockfileText: header(
        entry('@deepseek-ai/dsh-tools', '0.1.1-rc.1')
        + entry('@deepseek-ai/dsh-tools', '0.1.2'),
      ),
      identityPackages: ['@deepseek-ai/dsh-tools'],
    })
    assert.equal(problems.length, 1)
    assert.equal(problems[0].kind, 'multiple-versions')
    assert.equal(problems[0].name, '@deepseek-ai/dsh-tools')
    assert.deepEqual(problems[0].versions, ['0.1.1-rc.1', '0.1.2'])
  })

  // Case 3: tooling may legitimately have several versions.
  test('case 3 - multiple versions of a non-identity tooling dependency are allowed', () => {
    const problems = checkRuntimeIdentityGraph({
      lockfileText: header(
        entry('typescript', '5.9.2')
        + entry('typescript', '5.9.3')
        + entry('vitest', '3.2.4')
        + entry('@deepseek-ai/dsh-tools', '0.1.1-rc.1'),
      ),
      identityPackages: ['@deepseek-ai/dsh-tools'],
    })
    assert.deepEqual(problems, [])
  })

  // Case 4: different declared ranges are fine as long as resolution is unique.
  test('case 4 - differing specifiers that resolve to one version are allowed', () => {
    const lockfile = [
      "lockfileVersion: '9.0'",
      '',
      'importers:',
      '',
      '  apps/dsh-desktop:',
      '    dependencies:',
      "      '@deepseek-ai/dsh-tools':",
      '        specifier: 0.1.1-rc.1',
      '        version: 0.1.1-rc.1(abc)',
      '',
      '  packages/dsh-live-stats:',
      '    devDependencies:',
      "      '@deepseek-ai/dsh-tools':",
      '        specifier: ^0.1.1-rc.1',
      '        version: 0.1.1-rc.1(def)',
      '',
      'packages:',
      '',
      entry('@deepseek-ai/dsh-tools', '0.1.1-rc.1'),
    ].join('\n')
    const problems = checkRuntimeIdentityGraph({
      lockfileText: lockfile,
      identityPackages: ['@deepseek-ai/dsh-tools'],
    })
    assert.deepEqual(problems, [])
  })

  // Case 5a: an identity package that never resolved must be diagnosed, not skipped.
  test('case 5a - a missing resolution is reported, never silently passed', () => {
    const problems = checkRuntimeIdentityGraph({
      lockfileText: header(entry('@deepseek-ai/dsh-session', '0.1.1-rc.1')),
      identityPackages: ['@deepseek-ai/dsh-session', '@deepseek-ai/dsh-tools'],
    })
    assert.equal(problems.length, 1)
    assert.equal(problems[0].kind, 'missing-resolution')
    assert.equal(problems[0].name, '@deepseek-ai/dsh-tools')
  })

  // Case 5b: an unanalyzable lockfile must say so.
  test('case 5b - an empty lockfile is diagnosed as unverified', () => {
    const problems = checkRuntimeIdentityGraph({
      lockfileText: '',
      identityPackages: ['@deepseek-ai/dsh-tools'],
    })
    assert.equal(problems.length, 1)
    assert.equal(problems[0].kind, 'unanalyzable')
    assert.match(problems[0].message, /unverified/u)
  })

  test('case 5c - a lockfile with no packages section is diagnosed as unverified', () => {
    const problems = checkRuntimeIdentityGraph({
      lockfileText: "lockfileVersion: '9.0'\n\nimporters: {}\n",
      identityPackages: ['@deepseek-ai/dsh-tools'],
    })
    assert.equal(problems.length, 1)
    assert.equal(problems[0].kind, 'unanalyzable')
  })

  const snapshots = "snapshots:\n  '@deepseek-ai/dsh-tools@0.1.2(peer@1)':\n    dependencies: {}\n"

  test('snapshots alone cannot verify an absent or empty packages section', () => {
    for (const prefix of ['', 'packages:\n\n', 'packages: {}\n\n']) {
      const problems = checkRuntimeIdentityGraph({
        lockfileText: prefix + snapshots,
        identityPackages: ['@deepseek-ai/dsh-tools'],
      })
      assert.deepEqual(problems.map(problem => problem.kind), ['unanalyzable'])
    }
  })

  test('a snapshot cannot supply an identity missing from the packages section', () => {
    const problems = checkRuntimeIdentityGraph({
      lockfileText: header(entry('@deepseek-ai/dsh-session', '0.1.2')) + snapshots,
      identityPackages: ['@deepseek-ai/dsh-session', '@deepseek-ai/dsh-tools'],
    })
    assert.deepEqual(problems, [{ kind: 'missing-resolution', name: '@deepseek-ai/dsh-tools', versions: [] }])
  })

  test('only package records are evidence of multiple versions', () => {
    const lockfile = header('# Runtime dependencies\n' + entry('@deepseek-ai/dsh-tools', '0.1.1')) + snapshots
    const problems = checkRuntimeIdentityGraph({
      lockfileText: lockfile.replaceAll('\n', '\r\n'),
      identityPackages: ['@deepseek-ai/dsh-tools'],
    })
    assert.deepEqual(problems, [])
  })

  test('reports every offending package, not just the first', () => {
    const problems = checkRuntimeIdentityGraph({
      lockfileText: header(
        entry('@deepseek-ai/dsh-tools', '0.1.1-rc.1')
        + entry('@deepseek-ai/dsh-tools', '0.1.2')
        + entry('@deepseek-ai/dsh-session', '0.1.1-rc.1')
        + entry('@deepseek-ai/dsh-session', '0.2.0'),
      ),
      identityPackages: ['@deepseek-ai/dsh-session', '@deepseek-ai/dsh-tools'],
    })
    assert.equal(problems.length, 2)
    assert.deepEqual(problems.map((problem) => problem.name), [
      '@deepseek-ai/dsh-session',
      '@deepseek-ai/dsh-tools',
    ])
  })
})

test('runtime inventory rejects missing Desktop and malformed plugin manifests', t => {
  const root = mkdtempSync(join(tmpdir(), 'runtime-manifests-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  writeFileSync(join(root, 'package.json'), '{"name":"workspace-fixture","private":true}')
  writeFileSync(join(root, 'pnpm-workspace.yaml'), 'packages: ["apps/*", "packages/*"]\n')
  assert.throws(() => runtimeManifests(root), /dsh-desktop.*package.json/)
  const desktop = join(root, 'apps/dsh-desktop')
  mkdirSync(desktop, { recursive: true })
  writeFileSync(join(desktop, 'package.json'), '{"name":"desktop"}')
  const plugin = join(root, 'packages/dsh-example')
  mkdirSync(plugin, { recursive: true })
  assert.deepEqual(runtimeManifests(root), [{ name: 'desktop' }])
  writeFileSync(join(plugin, 'package.json'), '{invalid')
  assert.throws(() => runtimeManifests(root), /dsh-example.*package.json/)
})

test('runtime inventory honors the pnpm project list while keeping separately deployed apps out', t => {
  const root = mkdtempSync(join(tmpdir(), 'runtime-manifests-scoped-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  writeFileSync(join(root, 'package.json'), '{"name":"workspace-fixture","private":true}')
  writeFileSync(join(root, 'pnpm-workspace.yaml'), 'packages: ["apps/*", "packages/**", "!packages/old"]\n')
  for (const [dir, name] of [
    ['apps/dsh-desktop', 'desktop'], ['apps/worker', 'worker'],
    ['packages/old', 'old'], ['packages/nested/example', 'example'],
  ]) {
    mkdirSync(join(root, dir), { recursive: true })
    writeFileSync(join(root, dir, 'package.json'), JSON.stringify({ name }))
  }
  assert.deepEqual(runtimeManifests(root).map(manifest => manifest.name).sort(), ['desktop', 'example'])
})
