import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { renderCopy } from './sync-shared.mjs'

test('architecture check distinguishes a type reference from a circular value import', t => {
  const cwd = mkdtempSync(join(tmpdir(), 'dsh-module-graph-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  writeFileSync(join(cwd, 'package.json'), '{"name":"example"}')
  writeFileSync(join(cwd, 'a.ts'), "import { b } from './b.ts'\nexport const a = b\n")
  writeFileSync(join(cwd, 'b.ts'), "import type { a } from './a.ts'\nexport const b = 1\n")
  execFileSync('git', ['init', '--quiet'], { cwd })
  writeFileSync(join(cwd, 'removed.ts'), 'export {}')
  execFileSync('git', ['add', 'a.ts', 'removed.ts'], { cwd })
  unlinkSync(join(cwd, 'removed.ts'))
  const script = fileURLToPath(new URL('./architecture-map.mjs', import.meta.url))
  const options = { cwd, input: JSON.stringify([{ path: cwd }]), encoding: 'utf8' }
  const report = JSON.parse(execFileSync(process.execPath, [script], options))
  assert.deepEqual(report.files, ['a.ts', 'b.ts'])
  assert.deepEqual(report.localImports, [
    { file: 'a.ts', target: 'b.ts', kind: 'static' },
    { file: 'b.ts', target: 'a.ts', kind: 'type' },
  ])
  execFileSync(process.execPath, [script, '--check'], options)
  writeFileSync(join(cwd, 'b.ts'), "export { a as b } from './a.ts'\n")
  const cycle = spawnSync(process.execPath, [script, '--check'], options)
  assert.equal(cycle.status, 1)
  assert.match(cycle.stderr, /a\.ts -> b\.ts -> a\.ts/)

  // The same two modules under a plugin's source boundary must have a one-way
  // contract, even when the reverse dependency is erased by the compiler.
  unlinkSync(join(cwd, 'a.ts'))
  unlinkSync(join(cwd, 'b.ts'))
  const src = join(cwd, 'packages/example/src')
  mkdirSync(src, { recursive: true })
  writeFileSync(join(src, 'view.ts'), "import { load } from './catalog.ts'\nexport interface Row {}\nexport { load }\n")
  writeFileSync(join(src, 'catalog.ts'), "import type { Row } from './view.ts'\nexport const load = (): Row => ({})\n")
  const reversed = spawnSync(process.execPath, [script, '--check'], options)
  assert.equal(reversed.status, 1)
  assert.match(reversed.stderr, /catalog\.ts -> packages\/example\/src\/view\.ts -> packages\/example\/src\/catalog\.ts/)
  for (const declaration of [
    "export type T = import('./view.ts').Row",
    "export type T = typeof import('./view.ts').load",
    "import type View = require('./view.ts')",
  ]) {
    writeFileSync(join(src, 'catalog.ts'), declaration)
    const queried = spawnSync(process.execPath, [script, '--check'], options)
    assert.equal(queried.status, 1, declaration)
    assert.match(queried.stderr, /Source dependency cycle/)
  }
  writeFileSync(join(src, 'contract.d.ts'), "export type T = import('./view.ts').Row")
  writeFileSync(join(src, 'catalog.ts'), "export type { T } from './contract'")
  assert.equal(spawnSync(process.execPath, [script, '--check'], options).status, 1)

  writeFileSync(join(src, 'catalog.ts'), 'export interface Row {}\nexport const load = (): Row => ({})\n')
  execFileSync(process.execPath, [script, '--check'], options)
})

test('workspace aliases report the declared and installed target and enforce package cycles', t => {
  const cwd = mkdtempSync(join(tmpdir(), 'dsh-workspace-alias-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const app = join(cwd, 'app')
  const core = join(cwd, 'core')
  mkdirSync(join(app, 'node_modules', '@old'), { recursive: true })
  mkdirSync(join(core, 'lib'), { recursive: true })
  const appManifest = { name: 'app', dependencies: { '@old/core': 'workspace:@current/core@*' } }
  const coreManifest = { name: '@current/core', scripts: { build: 'build' }, exports: './lib/index.js' }
  writeFileSync(join(app, 'package.json'), JSON.stringify(appManifest))
  writeFileSync(join(core, 'package.json'), JSON.stringify({ ...coreManifest, devDependencies: { app: 'workspace:*' } }))
  writeFileSync(join(app, 'main.mjs'), "export { item } from '@old/core'")
  writeFileSync(join(core, 'lib', 'index.js'), 'export const item = 1')
  symlinkSync(core, join(app, 'node_modules', '@old', 'core'), 'junction')
  writeFileSync(join(cwd, '.gitignore'), 'node_modules/\n')
  execFileSync('git', ['init', '--quiet'], { cwd })
  const script = fileURLToPath(new URL('./architecture-map.mjs', import.meta.url))
  const options = { cwd, input: JSON.stringify([app, core].map(path => ({ path }))), encoding: 'utf8' }
  const report = JSON.parse(execFileSync(process.execPath, [script], options))
  assert.deepEqual(report.packages[0].dependencies, [
    { name: '@old/core', kind: 'dependencies', specifier: 'workspace:@current/core@*', target: '@current/core' },
  ])
  assert.deepEqual(report.workspaceArtifactImports, [
    { file: 'app/main.mjs', specifier: '@old/core', packageName: '@current/core', target: 'core/lib/index.js', kind: 'static' },
  ])
  writeFileSync(join(app, 'package.json'), JSON.stringify({
    name: 'app',
    peerDependencies: { '@old/core': '^1.0.0' },
    devDependencies: appManifest.dependencies,
  }))
  const devReport = JSON.parse(execFileSync(process.execPath, [script], options))
  assert.deepEqual(devReport.workspaceArtifactImports, report.workspaceArtifactImports)
  writeFileSync(join(app, 'package.json'), JSON.stringify(appManifest))
  // A declared alias alone cannot prove that the installed artifact belongs to the workspace.
  const other = join(cwd, 'app', 'node_modules', 'published')
  mkdirSync(join(other, 'lib'), { recursive: true })
  writeFileSync(join(other, 'package.json'), JSON.stringify(coreManifest))
  writeFileSync(join(other, 'lib', 'index.js'), 'export const item = 2')
  unlinkSync(join(app, 'node_modules', '@old', 'core'))
  symlinkSync(other, join(app, 'node_modules', '@old', 'core'), 'junction')
  assert.deepEqual(JSON.parse(execFileSync(process.execPath, [script], options)).workspaceArtifactImports, [])
  execFileSync(process.execPath, [script, '--check'], options)
  writeFileSync(join(core, 'package.json'), JSON.stringify({ ...coreManifest, optionalDependencies: { app: 'workspace:*' } }))
  const result = spawnSync(process.execPath, [script, '--check'], options)
  assert.equal(result.status, 1)
  assert.match(result.stderr, /Workspace package dependency cycle: app -> @current\/core -> app/u)

  writeFileSync(join(app, 'package.json'), JSON.stringify({ ...appManifest, dependencies: { '@old/core': 'link:../core' } }))
  const linkedCycle = spawnSync(process.execPath, [script, '--check'], options)
  assert.equal(linkedCycle.status, 1)
  assert.match(linkedCycle.stderr, /Workspace package dependency cycle: app -> @current\/core -> app/u)

  writeFileSync(join(app, 'package.json'), JSON.stringify({
    ...appManifest,
    dependencies: { '@old/core': 'link:../core' },
    optionalDependencies: { '@old/core': '1.0.0' },
  }))
  execFileSync(process.execPath, [script, '--check'], options)

  writeFileSync(join(app, 'package.json'), JSON.stringify({ ...appManifest, dependencies: { '@old/core': 'workspace:../excluded' } }))
  const missingTarget = spawnSync(process.execPath, [script, '--check'], options)
  assert.equal(missingTarget.status, 1)
  assert.match(missingTarget.stderr, /Workspace dependency @old\/core .*outside the pnpm project list/u)
})

test('duplicate function reports collapse only declared copies with a matching source function', t => {
  const cwd = mkdtempSync(join(tmpdir(), 'dsh-duplicate-functions-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  writeFileSync(join(cwd, 'package.json'), '{"name":"example"}')
  execFileSync('git', ['init', '--quiet'], { cwd })

  const source = 'shared/host/presets/sync.ts'
  const copies = ['packages/dsh-liangshen/src/sync.ts', 'packages/dsh-value-mode/src/sync.ts']
  const independent = 'unlisted.ts'
  const sample = (name, label = name) => `function ${name}(records: string[]) {
    const values = records.map(record => record.trim()).filter(value => value.length > 0)
    return values.map(value => '${label}: ' + value).join(', ')
  }`
  const common = [sample('managed'), sample('mixed')]
  const canonical = [...common, sample('changed', 'canonical')].join('\n')
  const divergent = [...common, sample('changed', 'other')].join('\n')
  mkdirSync(join(cwd, 'shared/host/presets'), { recursive: true })
  writeFileSync(join(cwd, source), canonical)
  for (const copy of copies) {
    mkdirSync(dirname(join(cwd, copy)), { recursive: true })
    writeFileSync(join(cwd, copy), renderCopy(divergent, 'sync.ts', source))
  }
  // A generated header cannot register a file as a managed copy.
  writeFileSync(join(cwd, independent), renderCopy(sample('mixed'), 'sync.ts', source))

  const script = fileURLToPath(new URL('./architecture-map.mjs', import.meta.url))
  const report = JSON.parse(execFileSync(process.execPath, [script], {
    cwd, input: JSON.stringify([{ path: cwd }]), encoding: 'utf8',
  }))
  assert.deepEqual(report.duplicateFunctions, [
    { name: 'managed', files: [...copies, source] },
    { name: 'mixed', files: [...copies, source, independent] },
    { name: 'changed', files: copies },
  ])
  assert.deepEqual(report.mirroredDuplicateFunctions, [
    { name: 'managed', source, files: copies },
    { name: 'mixed', source, files: copies },
  ])
  assert.deepEqual(report.independentDuplicateFunctions, [
    { name: 'mixed', files: [source, independent] },
    { name: 'changed', files: copies },
  ])
})

test('workspace imports follow the installed link and exclude registry copies with the same name', t => {
  const cwd = mkdtempSync(join(tmpdir(), 'dsh-workspace-imports-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const settings = join(cwd, 'packages/settings')
  const theme = join(cwd, 'packages/theme')
  const desktop = join(cwd, 'apps/desktop')
  const registry = join(cwd, 'node_modules', '.pnpm', 'theme@1.0.0', 'node_modules', '@example', 'theme')
  for (const [directory, name] of [[settings, 'settings'], [theme, 'theme'], [desktop, 'desktop'], [registry, 'theme']]) {
    mkdirSync(join(directory, 'src'), { recursive: true })
    writeFileSync(join(directory, 'package.json'), JSON.stringify({
      name: '@example/' + name,
      exports: {
        '.': { types: './lib/index.d.ts', default: './dist/index.js' },
        './runtime': './dist/index.js',
        './src/*': './src/*',
        './redirect': './redirect/index.d.ts',
      },
    }))
    writeFileSync(join(directory, 'src/index.ts'), 'export const value = 1\n')
    mkdirSync(join(directory, 'lib'))
    mkdirSync(join(directory, 'dist'))
    writeFileSync(join(directory, 'lib/index.d.ts'), 'export declare const value: number\n')
    writeFileSync(join(directory, 'dist/index.js'), 'export const value = 1\n')
  }
  function linkDependency(importer, name, installedPackage) {
    const scope = join(importer, 'node_modules', '@example')
    mkdirSync(scope, { recursive: true })
    symlinkSync(installedPackage, join(scope, name), 'junction')
  }
  linkDependency(settings, 'theme', theme)
  linkDependency(theme, 'settings', settings)
  linkDependency(desktop, 'theme', registry)
  // A registry package can point an export at a workspace artifact, and vice versa.
  symlinkSync(join(theme, 'lib'), join(registry, 'redirect'), 'junction')
  symlinkSync(join(registry, 'lib'), join(theme, 'redirect'), 'junction')
  const consumer = [
    "export { value } from '@example/theme/src/index.ts'",
    "export type { value as Compiled } from '@example/theme'",
    "export const load = () => import('@example/theme/runtime')",
    "export type { value as Redirected } from '@example/theme/redirect'",
  ].join('\n')
  writeFileSync(join(settings, 'src/index.ts'), consumer)
  writeFileSync(join(desktop, 'src/index.ts'), consumer)
  writeFileSync(join(theme, 'src/index.ts'), [
    "export { value } from '@example/theme'",
    "export { value as relativeValue } from '../dist/index.js'",
  ].join('\n'))
  writeFileSync(join(cwd, '.gitignore'), 'node_modules/\n')
  execFileSync('git', ['init', '--quiet'], { cwd })
  const script = fileURLToPath(new URL('./architecture-map.mjs', import.meta.url))
  const options = { cwd, input: JSON.stringify([settings, theme, desktop].map(path => ({ path }))), encoding: 'utf8' }
  const report = JSON.parse(execFileSync(process.execPath, [script], options))
  assert.deepEqual(report.localImports, [
    { file: 'packages/settings/src/index.ts', target: 'packages/theme/src/index.ts', kind: 'static' },
  ])
  assert.deepEqual(report.workspaceArtifactImports, [
    { file: 'packages/settings/src/index.ts', specifier: '@example/theme', packageName: '@example/theme', target: 'packages/theme/lib/index.d.ts', kind: 'type' },
    { file: 'packages/settings/src/index.ts', specifier: '@example/theme/runtime', packageName: '@example/theme', target: 'packages/theme/dist/index.js', kind: 'dynamic' },
    { file: 'packages/theme/src/index.ts', specifier: '@example/theme', packageName: '@example/theme', target: 'packages/theme/lib/index.d.ts', kind: 'static' },
  ])
  execFileSync(process.execPath, [script, '--check'], options)
  writeFileSync(join(theme, 'src/index.ts'), "export type { value } from '@example/settings/src/index.ts'\n")
  const cycle = spawnSync(process.execPath, [script, '--check'], options)
  assert.equal(cycle.status, 1)
  assert.match(cycle.stderr, /packages\/settings\/src\/index\.ts -> packages\/theme\/src\/index\.ts -> packages\/settings\/src\/index\.ts/u)
})

test('plugin runtime layers stay separate through unclassified helpers and lazy loads', t => {
  const fixture = mkdtempSync(join(tmpdir(), 'dsh-runtime-layers-'))
  t.after(() => rmSync(fixture, { recursive: true, force: true }))
  const cwd = join(fixture, 'repository')
  const alias = join(fixture, 'aliased-repository')
  mkdirSync(cwd)
  symlinkSync(cwd, alias, 'junction')
  const plugin = join(cwd, 'packages/example')
  const src = join(plugin, 'src')
  for (const layer of ['host', 'core', 'client']) mkdirSync(join(src, layer), { recursive: true })
  writeFileSync(join(plugin, 'package.json'), JSON.stringify({ name: 'example', dsh: { bundle: { patch: './cordis.patch.yml' } } }))
  execFileSync('git', ['init', '--quiet'], { cwd })
  const script = fileURLToPath(new URL('./architecture-map.mjs', import.meta.url))
  const options = { cwd, input: JSON.stringify([{ path: join(alias, 'packages/example') }]), encoding: 'utf8' }
  const check = () => spawnSync(process.execPath, [script, '--check'], options)
  writeFileSync(join(src, 'index.ts'), 'export type Config = string')
  writeFileSync(join(src, 'client/view.ts'), "export { load } from '../helper.ts'")
  writeFileSync(join(src, 'helper.ts'), "export const load = () => import('./index.ts')")
  let result = check()
  assert.equal(result.status, 1)
  assert.match(result.stderr, /client\/view.ts -> packages\/example\/src\/helper.ts -> packages\/example\/src\/index.ts/u)

  writeFileSync(join(src, 'helper.ts'), "export type Config = import('./index.ts').Config; export const load = 1")
  writeFileSync(join(src, 'host/worker.ts'), "const view = require('../client/view.ts')")
  result = check()
  assert.equal(result.status, 1)
  assert.match(result.stderr, /host\/worker.ts -> packages\/example\/src\/client\/view.ts/u)
  writeFileSync(join(src, 'host/worker.ts'), 'export const worker = 1')
  writeFileSync(join(src, 'core/policy.ts'), "export { worker } from '../host/worker.ts'")
  assert.equal(check().status, 1)
  writeFileSync(join(src, 'core/policy.ts'), 'export const policy = 1')
  assert.equal(check().status, 0)
})
