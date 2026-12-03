import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { resolveRuntimePackages } from '../src/profile.mjs'
import { verifyWorkspaceOrigins } from '../scripts/verify-workspace-origins.mjs'

const name = '@ningbainb/dsh-example'
const alias = '@linxin666/dsh-example'
const aggregate = '@linxin666/dsh-web-all'
const published = '@linxin666/dsh-pet'

function fixture(t, { foreignRuntime = false, foreignAlias = false, aliasSpecifier = 'workspace:' + name + '@*' } = {}) {
  const temp = realpathSync(mkdtempSync(join(tmpdir(), 'dsh-workspace-origins-')))
  t.after(() => rmSync(temp, { recursive: true, force: true }))
  const workspace = join(temp, 'current')
  const appDir = join(workspace, 'apps/desktop')
  function manifest(root, pkg) {
    mkdirSync(root, { recursive: true })
    writeFileSync(join(root, 'package.json'), JSON.stringify({ version: '1.0.0', ...pkg }))
    return root
  }
  function link(root, id, source) {
    const dest = join(root, 'node_modules', id)
    mkdirSync(dirname(dest), { recursive: true })
    symlinkSync(source, dest, 'junction')
  }
  manifest(workspace, { name: 'workspace-fixture', private: true })
  manifest(appDir, { name: 'desktop', dependencies: {
    [name]: 'workspace:*', [alias]: aliasSpecifier, [aggregate]: '1.0.0', [published]: '1.0.0',
  } })
  writeFileSync(join(workspace, 'pnpm-workspace.yaml'), 'packages: ["apps/*", "packages/*"]\n')
  const current = manifest(join(workspace, 'packages/example'), { name })
  const other = manifest(join(temp, 'other-tree/packages/example'), { name })
  const carrier = manifest(join(temp, 'registry/aggregate'), { name: aggregate })
  link(appDir, aggregate, carrier)
  link(appDir, published, manifest(join(temp, 'registry/pet'), { name: published }))
  link(appDir, name, current)
  link(appDir, alias, foreignAlias ? other : current)
  link(carrier, name, foreignRuntime ? other : current)
  // Keep the actual ordered aggregate/direct lookup. The fixture only reduces
  // the number of packages needed to resolve the complete synthetic graph.
  return { appDir, current, other, runtimeRoots: anchor => resolveRuntimePackages([aggregate, name, published], anchor) }
}

test('an aggregate resolving the same package version from another checkout blocks source validation', t => {
  const options = fixture(t, { foreignRuntime: true })
  assert.throws(() => verifyWorkspaceOrigins({ ...options, packages: [alias] }), error =>
    error.message.includes(name + ' (runtime)') && error.message.includes(options.current) && error.message.includes(options.other))
})

test('a foreign legacy alias blocks validation even when the runtime and direct canonical dependency use this checkout', t => {
  const options = fixture(t, { foreignAlias: true })
  assert.throws(() => verifyWorkspaceOrigins({ ...options, packages: [name] }), error =>
    error.message.includes(alias + ' (Desktop dependency)') && error.message.includes(options.other))
})

test('an alias linked to a workspace package is verified through the same runtime and Desktop origins', t => {
  const aliasSpecifier = 'link:../../packages/example'
  const current = fixture(t, { aliasSpecifier })
  assert.equal(verifyWorkspaceOrigins({ ...current, packages: [alias] }), 1)
  const foreign = fixture(t, { aliasSpecifier, foreignAlias: true })
  assert.throws(() => verifyWorkspaceOrigins({ ...foreign, packages: [alias] }), error =>
    error.message.includes(alias + ' (Desktop dependency)') && error.message.includes(foreign.other))
})

test('Windows dependency paths resolve to the selected workspace despite differences in path casing', {
  skip: process.platform !== 'win32',
}, t => {
  for (const protocol of ['link:', 'workspace:']) {
    const options = fixture(t, { aliasSpecifier: protocol + '../../PACKAGES/EXAMPLE' })
    assert.equal(verifyWorkspaceOrigins({ ...options, packages: [alias] }), 1)
  }
})

test('this checkout passes with canonical and alias links and registry-pinned packages outside the checkout', t => {
  const options = fixture(t)
  assert.equal(verifyWorkspaceOrigins(options), 1)
  assert.equal(verifyWorkspaceOrigins({ ...options, packages: [alias] }), 1)
  assert.throws(() => verifyWorkspaceOrigins({ ...options, packages: ['not-a-workspace-package'] }), /Not a declared Desktop workspace dependency/u)
})

test('source verification honors workspace exclusions and relative aliases', t => {
  const options = fixture(t)
  const workspace = join(options.appDir, '../..')
  const excluded = join(workspace, 'packages/example-copy')
  mkdirSync(excluded)
  writeFileSync(join(excluded, 'package.json'), JSON.stringify({ name: name, version: '1.0.0' }))
  writeFileSync(join(workspace, 'pnpm-workspace.yaml'), 'packages: ["apps/*", "packages/*", "!packages/example-copy"]\n')
  writeFileSync(join(options.appDir, 'package.json'), JSON.stringify({
    name: 'desktop', version: '1.0.0',
    dependencies: { [name]: 'workspace:*', [alias]: 'workspace:../../packages/example', [aggregate]: '1.0.0', [published]: '1.0.0' },
  }))
  assert.equal(verifyWorkspaceOrigins({ ...options, packages: [alias] }), 1)
})
