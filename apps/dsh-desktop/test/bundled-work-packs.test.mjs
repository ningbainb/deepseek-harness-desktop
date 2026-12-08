import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { discoverSkills } from '../src/extensions/skills.mjs'
import { PresetService } from '../src/presets/preset-service.mjs'
import { DshRuntimeProvider } from '../src/runtime-provider.mjs'

const required = ['runtime.lifecycle', 'profile.paths']
const expected = new Map([
  ['release-review', 'developer'],
  ['expense-reconciliation', 'office'],
  ['source-study', 'study'],
  ['content-review', 'creator'],
])

async function profile(t) {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-bundled-work-packs-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const runtimeProvider = new DshRuntimeProvider({
    controller: { start() {}, stop() {}, on() {}, off() {} },
    ensureProfile: async () => {}, dshHome, desktopVersion: '6.2.3', upstreamVersion: '0.2.3-alpha.2',
  })
  let capabilities
  const service = new PresetService({
    dshHome, desktopVersion: '6.2.3', runtimeVersion: '0.2.3-alpha.2',
    runtimeProvider: { probe: () => capabilities === undefined
      ? runtimeProvider.probe()
      : { capabilities: capabilities.map(id => ({ id, status: 'available' })) } },
    pluginManager: {
      inventory: async () => assert.fail('bundled work packs do not need to refresh the plugin inventory'),
      portablePackages: async () => [],
      inspect: async () => assert.fail('bundled work packs must never query registry packages'),
    },
  })
  return { dshHome, service, capabilities: next => { capabilities = next } }
}

test('the four bundled work packs are portable archives with distinct, discoverable human-invocable skills', async t => {
  const { dshHome, service } = await profile(t)
  const catalog = service.listBundledWorkPacks()
  assert.deepEqual(catalog.map(({ id, category }) => [id, category]), [...expected])
  const skills = new Set()
  for (const pack of catalog) {
    assert.equal(pack.capabilities.every(({ available }) => available), true)
    assert.ok(pack.starter.startsWith(`/${pack.skill} `))
    assert.equal(skills.has(pack.skill), false, 'each workflow has its own official slash entry')
    skills.add(pack.skill)

    const plan = await service.previewBundledWorkPack(pack.id)
    assert.equal(plan.workPack.id, pack.id)
    assert.equal(plan.trust.integrityVerified, true)
    assert.deepEqual(plan.skills, [{ name: pack.skill, status: 'install' }])
    assert.deepEqual([plan.packages, plan.requiredSecrets, plan.settings, plan.taskTemplates], [[], [], [], 0])
    const record = service.resolvePlan(plan.id)
    assert.match(record.parsed.readme, /评测样例/u)
    assert.match(record.parsed.readme, /模型/u)
    assert.match(record.parsed.readme, /预算/u)
    assert.match(record.parsed.readme, /权限/u)
    assert.match(record.parsed.skills.get(pack.skill).get('SKILL.md').toString('utf8'), /disable-model-invocation: true/u)
    const staged = await service.stageConfig(record)
    await staged.apply()
    await staged.commit()
  }
  const discovered = await discoverSkills({ roots: [{ rank: 400, source: 'user-dsh', path: join(dshHome, 'skills') }] })
  assert.deepEqual(new Set(discovered.skills.map(({ name }) => name)), skills)
})

test('bundled work-pack capability checks are based on host availability at preview and apply', async t => {
  const { service, capabilities } = await profile(t)
  await assert.rejects(service.previewBundledWorkPack('../local.dshpack'), /unknown bundled work pack/u)
  capabilities(['runtime.lifecycle'])
  assert.deepEqual(service.listBundledWorkPacks()[0].capabilities.find(({ id }) => id === 'profile.paths'),
    { id: 'profile.paths', available: false })
  const blocked = await service.previewBundledWorkPack('release-review')
  assert.throws(() => service.resolvePlan(blocked.id), /requires runtime capabilities/u)
  capabilities(required)
  const ready = await service.previewBundledWorkPack('release-review')
  assert.deepEqual(service.resolvePlan(ready.id).parsed.manifest.requiredCapabilities, required)
  capabilities(['runtime.lifecycle'])
  assert.throws(() => service.resolvePlan(ready.id), /requires runtime capabilities/u)
})

test('a reviewed work pack reuses the existing rollback transaction and keeps previous template and settings bytes', async t => {
  const { dshHome, service } = await profile(t)
  const [pack] = service.listBundledWorkPacks()
  const existingSettings = '# 保留格式\nlanguage: zh-CN\n'
  const existingTemplates = '[{"id":"private-template"}]\n'
  const settingsPath = join(dshHome, 'settings.yaml')
  const templatePath = join(dshHome, 'task-templates.json')
  const skillRoot = join(dshHome, 'skills', pack.skill)
  const skillPath = join(skillRoot, 'SKILL.md')
  await mkdir(skillRoot, { recursive: true })
  await writeFile(skillPath, 'locally authored workflow')
  await writeFile(settingsPath, existingSettings)
  await writeFile(templatePath, existingTemplates)
  const plan = await service.previewBundledWorkPack(pack.id)
  assert.deepEqual(plan.skills, [{ name: pack.skill, status: 'conflict' }])
  const record = service.resolvePlan(plan.id)
  await assert.rejects(service.stageConfig(record), /conflict choice/u)
  const staged = await service.stageConfig(record, { settings: 'preset', taskTemplates: 'preset', skills: { [pack.skill]: 'preset' } })
  await staged.apply()
  assert.match(await readFile(skillPath, 'utf8'), /disable-model-invocation: true/u)
  assert.equal(await readFile(settingsPath, 'utf8'), existingSettings)
  assert.equal(await readFile(templatePath, 'utf8'), existingTemplates)
  await staged.rollback()
  assert.equal(await readFile(skillPath, 'utf8'), 'locally authored workflow')
  assert.equal(await readFile(settingsPath, 'utf8'), existingSettings)
  assert.equal(await readFile(templatePath, 'utf8'), existingTemplates)
})
