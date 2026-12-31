import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync, readdirSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'
import { parse } from 'yaml'
import { resolveSourceElectronPath } from '../scripts/source-electron-path.mjs'
import { verifyRuntimePeerIdentity } from '../scripts/packaged-runtime-sdk-identity.mjs'

const root = resolve(import.meta.dirname, '../../..')
const readJson = path => JSON.parse(readFileSync(join(root, path), 'utf8'))
const desktop = readJson('apps/dsh-desktop/package.json')
const version = desktop.dependencies['@deepseek-ai/dsh']
const workspace = parse(readFileSync(join(root, 'pnpm-workspace.yaml'), 'utf8'))

test('Desktop and workspace builds use one exact official DSH SDK cohort', () => {
  assert.match(version, /^\d+\.\d+\.\d+(?:-[\w.-]+)?$/u)
  const manifests = ['apps/dsh-desktop/package.json', 'shared/package.json']
  for (const directory of ['packages', 'packages/skins']) {
    for (const entry of readdirSync(join(root, directory), { withFileTypes: true })) {
      if (entry.isDirectory() && entry.name !== 'skins') manifests.push(`${directory}/${entry.name}/package.json`)
    }
  }
  for (const path of manifests) {
    const manifest = readJson(path)
    for (const section of ['dependencies', 'devDependencies', 'optionalDependencies']) {
      for (const [name, selected] of Object.entries(manifest[section] ?? {})) {
        if (name === '@deepseek-ai/dsh' || name.startsWith('@deepseek-ai/dsh-')) {
          assert.equal(selected, version, `${path}: ${section}.${name}`)
        }
        if (name === '@deepseek-ai/schemastery') {
          assert.equal(selected, workspace.overrides[name], `${path}: ${section}.${name}`)
        }
      }
    }
  }
  assert.equal(readJson('apps/dsh-desktop/runtime-support/builtin-plugin-adaptation.json').runtimeVersion, version)
})

test('only the five retired workflow leaves may remain outside the active SDK cohort', () => {
  const retired = [
    'client-ui-workflow-run', 'tool-ralph', 'tool-workflow', 'workflow', 'workflow-ptc',
  ]
  const aliases = Object.keys(desktop.dependencies).filter(name => name.startsWith('dsh-legacy-')).sort()
  assert.deepEqual(aliases, retired.map(suffix => `dsh-legacy-${suffix}`))
  const allowed = new Set()
  for (const suffix of retired) {
    const name = `@deepseek-ai/dsh-${suffix}`
    const alias = `dsh-legacy-${suffix}`
    const spec = `${name}@0.3.0-rc.2`
    assert.equal(desktop.dependencies[alias], `npm:${spec}`)
    const installed = readJson(`apps/dsh-desktop/node_modules/${alias}/package.json`)
    assert.equal(`${installed.name}@${installed.version}`, spec)
    allowed.add(spec)
  }
  const lock = parse(readFileSync(join(root, 'pnpm-lock.yaml'), 'utf8'))
  const official = Object.keys(lock.packages).filter(key => /^@deepseek-ai\/dsh(?:-|@)/u.test(key))
  assert.ok(official.includes(`@deepseek-ai/dsh@${version}`))
  assert.deepEqual(new Set(official.filter(key => !key.endsWith(`@${version}`))), allowed)
})

test('transport, computer control, native tools, agent and all three search consumers share the Desktop SDK peers', async () => {
  const manifest = join(root, 'apps/dsh-desktop/package.json')
  assert.equal(desktop.dependencies['@deepseek-ai/dsh-session-search'], version)
  assert.equal(await verifyRuntimePeerIdentity(manifest, version), 7)
  await assert.rejects(verifyRuntimePeerIdentity(manifest, '0.3.0-rc.2'), /SDK peer mismatch/u)
})

test('the pinned Electron carrier can install the official DSH package resolver', async t => {
  const home = await mkdtemp(join(tmpdir(), 'dsh-carrier-probe-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const electron = resolveSourceElectronPath(createRequire(import.meta.url)('electron'))
  const probe = join(import.meta.dirname, 'fixtures/runtime-carrier-probe.mjs')
  const evidence = execFileSync(electron, [probe], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', DSH_HOME: home },
    encoding: 'utf8', timeout: 20_000, windowsHide: true,
  })
  assert.deepEqual(JSON.parse(evidence), { electron: desktop.devDependencies.electron, dsh: version })
})

test('runtime identity overrides match the reviewed official SDK cohort', () => {
  assert.equal(workspace.overrides['@deepseek-ai/dsh-client-ui-theme'], version)
  assert.match(workspace.overrides['@deepseek-ai/schemastery'], /^\d+\.\d+\.\d+(?:-[\w.-]+)?$/u)
  const store = workspace.packageExtensions[`@deepseek-ai/dsh-client-store@${version}`]
  assert.ok(store.dependencies.immer)
  assert.ok(store.dependencies.zustand)
  const primitives = workspace.packageExtensions[`@deepseek-ai/dsh-client-ui-primitives@${version}`]
  for (const name of ['@deepseek-ai/dsh-client-store', '@deepseek-ai/dsh-util-code-language', '@deepseek-ai/dsh-util-workspace-path']) {
    assert.equal(primitives.dependencies[name], version, name)
  }
  for (const name of ['@shikijs/langs', 'shiki', 'katex', 'diff', 'mdast-util-to-markdown']) assert.ok(primitives.dependencies[name], name)
})
