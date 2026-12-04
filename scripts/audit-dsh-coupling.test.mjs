import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { canonicalText, createCouplingAudit, findCouplingLocations, renderCouplingAuditMarkdown } from './audit-dsh-coupling.mjs'
import { createBoundaryBaseline } from './dsh-import-boundary.mjs'

test('coupling evidence is stable across Windows line endings', () => {
  const lf = 'inject = [slots, locale]\nregisterHostService(remote)\n'
  const crlf = lf.replaceAll('\n', '\r\n')
  assert.equal(canonicalText(crlf), lf)
})

test('DSH coupling audit classifies every import and required seam category', async () => {
  const [audit, concurrentAudit] = await Promise.all([
    createCouplingAudit(),
    createCouplingAudit(),
  ])
  assert.equal(audit.schemaVersion, 2)
  assert.match(audit.upstreamVersion, /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u)
  assert.match(audit.lockfileSha256, /^[a-f0-9]{64}$/u)
  assert.equal(audit.imports.length > 0, true)
  assert.deepEqual(audit.policy.controlledImportPrefixes, createBoundaryBaseline([]).controlledPrefixes)
  assert.ok(audit.imports.some(item => item.path === 'packages/dsh-desktop-pipe-webserver/lib/index.mjs'
    && item.specifier === '@deepseek-ai/dsh-host-webserver' && item.controlled && !item.typeOnly))
  assert.ok(audit.imports.some(item => item.path === 'packages/dsh-web-ui-settings/src/custom-provider-key-sdk-adapter.ts'
    && item.specifier === '@deepseek-ai/dsh-credentials' && item.controlled && !item.typeOnly))
  assert.equal(audit.seams.some((item) => (
    item.path.startsWith('.cache/') || item.path.startsWith('.patch-work/') || item.path.startsWith('.pnpm_patches/')
  )), false)
  assert.equal(audit.imports.every((item) => [
    'public-stable',
    'public-experimental',
    'compatibility-patch',
    'private-high-risk',
  ].includes(item.classification)), true)
  for (const category of ['slot', 'host-service', 'runtime-lifecycle', 'profile-home', 'workspace', 'session']) {
    assert.equal(audit.seams.some((item) => item.category === category), true, `missing ${category} evidence`)
  }
  assert.deepEqual(concurrentAudit.seams, audit.seams)
  const markdown = renderCouplingAuditMarkdown(audit)
  assert.match(markdown, /Capability discovery is compatibility evidence only/u)
  assert.match(markdown, /Direct imports, dynamic imports, and requires/u)
})

const lifecycleCall = ['controller', 'start()'].join('.')
const slotCall = ['slots', "inject('fixture.example')"].join('.')

async function auditFixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'dsh-coupling-audit-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  execFileSync('git', ['init', '--quiet'], { cwd: root, windowsHide: true })
  await mkdir(join(root, 'apps', 'dsh-desktop'), { recursive: true })
  await mkdir(join(root, 'packages', 'fixture'), { recursive: true })
  await writeFile(join(root, 'apps', 'dsh-desktop', 'package.json'), JSON.stringify({
    version: '6.2.0', dependencies: { '@deepseek-ai/dsh': '0.2.3-alpha.2' },
  }))
  await writeFile(join(root, 'pnpm-lock.yaml'), 'lockfileVersion: 9\n')
  return { root, path: join(root, 'packages', 'fixture', 'seams.ts') }
}

test('coupling evidence is unchanged when only source locations move', async t => {
  const { root, path } = await auditFixture(t)
  const source = [
    "import type { Session } from '@deepseek-ai/dsh-session'",
    lifecycleCall,
    slotCall,
    lifecycleCall,
    '',
  ].join('\n')
  await writeFile(path, source)
  const baseline = await createCouplingAudit(root)
  const relocated = '\n// unrelated source heading\n\n' + source.replaceAll('\n', '\r\n')
  await writeFile(path, relocated)
  const current = await createCouplingAudit(root)
  assert.deepEqual(current, baseline)
  assert.equal(renderCouplingAuditMarkdown(current), renderCouplingAuditMarkdown(baseline))
  const locations = await findCouplingLocations(root, String.raw`.\packages\fixture`)
  assert.deepEqual(locations, await findCouplingLocations(root, '.'))
  assert.deepEqual(locations, [
    'packages/fixture/seams.ts:4 type static-import @deepseek-ai/dsh-session',
    'packages/fixture/seams.ts:5 runtime-lifecycle start',
    'packages/fixture/seams.ts:7 runtime-lifecycle start',
    'packages/fixture/seams.ts:6 slot fixture.example',
  ])
})

test('coupling evidence retains type classification, path and exact multiplicity', async t => {
  const { root, path } = await auditFixture(t)
  await writeFile(path, [
    "import type { Session } from '@deepseek-ai/dsh-session'",
    "import { Session as OtherSession } from '@deepseek-ai/dsh-session'",
    "import { Session as ThirdSession } from '@deepseek-ai/dsh-session'",
    lifecycleCall,
    lifecycleCall,
    '',
  ].join('\n'))
  const audit = await createCouplingAudit(root)
  assert.deepEqual(audit.imports.map(({ path, kind, typeOnly, count }) => ({ path, kind, typeOnly, count })), [
    { path: 'packages/fixture/seams.ts', kind: 'static-import', typeOnly: false, count: 2 },
    { path: 'packages/fixture/seams.ts', kind: 'static-import', typeOnly: true, count: 1 },
  ])
  assert.deepEqual(audit.seams, [
    { category: 'runtime-lifecycle', path: 'packages/fixture/seams.ts', operation: 'start', count: 2 },
  ])
  assert.match(renderCouplingAuditMarkdown(audit), /\| public-stable \| 3 \|/u)
  await writeFile(join(root, 'packages', 'fixture', 'another.ts'), lifecycleCall + '\n')
  const changed = await createCouplingAudit(root)
  assert.equal(changed.seams[0].path, 'packages/fixture/another.ts')
  assert.equal(changed.seams[0].count, 1)
  assert.equal(changed.seams[1].count, 2)
})
