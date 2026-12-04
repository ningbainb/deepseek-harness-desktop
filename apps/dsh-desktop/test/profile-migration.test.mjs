import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import YAML from 'yaml'

import { WebProfileMigrationService } from '../src/profile-migration.mjs'

test('web profile preview distinguishes an absent manifest from invalid JSON', async t => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-web-profile-manifest-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const web = join(dshHome, 'profiles', 'web')
  const service = new WebProfileMigrationService({ dshHome, pluginManager: { inspect() {} } })
  assert.equal((await service.preview()).available, false)
  await mkdir(web, { recursive: true })
  const path = join(web, 'package.json')
  await writeFile(path, '{')
  await assert.rejects(service.preview(), error =>
    error.message === `web profile manifest is invalid: ${path}` && error.cause instanceof SyntaxError)
})

test('web profile migration previews selectable, incompatible, missing, and managed plugins', async () => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-web-profile-migration-'))
  const web = join(dshHome, 'profiles', 'web')
  try {
    await mkdir(web, { recursive: true })
    await writeFile(join(web, 'package.json'), JSON.stringify({
      dependencies: {
        '@community/compatible': '2.0.0',
        '@community/unknown': '1.0.0',
        '@community/incompatible': '3.0.0',
        '@community/missing': '4.0.0',
        '@deepseek-ai/dsh': '0.1.0-rc.6',
        '@community/ranged': '^1.0.0',
      },
    }))
    const compatibleRoot = join(web, 'node_modules', '@community', 'compatible')
    await mkdir(compatibleRoot, { recursive: true })
    await writeFile(join(compatibleRoot, 'package.json'), JSON.stringify({
      name: '@community/compatible',
      version: '2.0.0',
      dsh: { bundle: { patch: './cordis.patch.yml' } },
    }))
    await writeFile(join(compatibleRoot, 'cordis.patch.yml'), '- id: compatible-config\n')
    await writeFile(join(web, 'cordis.patch.yml'), [
      '- insert:',
      '    - id: compatible-entry',
      "      name: '@community/compatible'",
      '      config:',
      '        enabled: true',
      '- id: compatible-config',
      '  config:',
      '    theme: dark',
      '- id: compatible-config',
      '  config:',
      '    apiToken: must-not-migrate',
      '- id: unrelated',
      '  config:',
      '    enabled: true',
      '',
    ].join('\n'))
    const manager = {
      inventory: async () => [{ name: '@community/compatible', version: '1.0.0' }],
      inspect: async (spec) => {
        if (spec.startsWith('@community/missing@')) throw new Error('registry package missing')
        const name = spec.slice(0, spec.lastIndexOf('@'))
        if (name === '@deepseek-ai/dsh') return { name, status: 'managed' }
        const status = name.endsWith('/incompatible') ? 'incompatible' : name.endsWith('/unknown') ? 'unknown' : 'compatible'
        return {
          name,
          status,
          version: spec.slice(spec.lastIndexOf('@') + 1),
          spec,
          bundle: true,
          compatibility: { status, reasons: status === 'incompatible' ? [{ code: 'desktop-range' }] : [] },
        }
      },
    }
    const service = new WebProfileMigrationService({ dshHome, pluginManager: manager })
    const preview = await service.preview()
    assert.deepEqual(preview.configuration, { fragments: 2, skipped: 1 })
    const statuses = Object.fromEntries(preview.items.map((item) => [item.name, item.status]))
    assert.deepEqual(statuses, {
      '@community/compatible': 'update',
      '@community/incompatible': 'incompatible',
      '@community/missing': 'missing',
      '@community/ranged': 'incompatible',
      '@community/unknown': 'unknown',
      '@deepseek-ai/dsh': 'managed',
    })
    assert.deepEqual(
      service.selectedSpecs(preview.id, ['@community/compatible']),
      ['@community/compatible@2.0.0'],
    )
    assert.throws(
      () => service.selectedSpecs(preview.id, ['@community/unknown']),
      /unknown Desktop compatibility/u,
    )
    assert.deepEqual(
      service.selectedSpecs(preview.id, ['@community/unknown'], { allowUnknown: true }),
      ['@community/unknown@1.0.0'],
    )
    assert.throws(
      () => service.selectedSpecs(preview.id, ['@community/missing']),
      /cannot be migrated/u,
    )
    const desktopPatch = join(dshHome, 'profiles', 'desktop', 'cordis.patch.yml')
    await mkdir(join(dshHome, 'profiles', 'desktop'), { recursive: true })
    await writeFile(desktopPatch, '- id: retained-desktop-row\n')
    const selection = service.resolveSelection(preview.id, ['@community/compatible'])
    const configTransaction = await service.stageConfig(selection.record, selection.names)
    assert.equal(configTransaction.fragments, 2)
    await configTransaction.apply()
    const migrated = await readFile(desktopPatch, 'utf8')
    assert.match(migrated, /retained-desktop-row/u)
    assert.match(migrated, /compatible-entry/u)
    assert.match(migrated, /compatible-config/u)
    assert.doesNotMatch(migrated, /apiToken|must-not-migrate|unrelated/u)
    await configTransaction.rollback()
    assert.equal(await readFile(desktopPatch, 'utf8'), '- id: retained-desktop-row\n')
  } finally {
    await rm(dshHome, { recursive: true, force: true })
  }
})

test('web profile migration reports no migration source when the fixed web profile is absent', async () => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-web-profile-absent-'))
  try {
    const service = new WebProfileMigrationService({
      dshHome,
      pluginManager: { inspect: async () => {}, inventory: async () => [] },
    })
    assert.deepEqual(await service.preview(), { available: false, items: [] })
  } finally {
    await rm(dshHome, { recursive: true, force: true })
  }
})

test('successive web migrations retain earlier and manual configuration and roll back byte-for-byte', async t => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-web-migration-batches-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const web = join(dshHome, 'profiles', 'web')
  const desktop = join(dshHome, 'profiles', 'desktop')
  const target = join(desktop, 'cordis.patch.yml')
  const alpha = '@community/alpha'
  const beta = '@community/beta'
  const empty = '@community/empty'
  const dependencies = { [alpha]: '1.0.0', [beta]: '1.0.0', [empty]: '1.0.0' }
  const versions = new Map()
  const service = new WebProfileMigrationService({
    dshHome,
    pluginManager: {
      inventory: async () => Array.from(versions, ([name, version]) => ({ name, version })),
      inspect: async spec => ({
        spec, version: spec.split('@').at(-1), bundle: true, compatibility: { status: 'compatible' },
      }),
    },
  })
  async function stage(name) {
    const preview = await service.preview()
    const selection = service.resolveSelection(preview.id, [name])
    return service.stageConfig(selection.record, selection.names)
  }
  await mkdir(web, { recursive: true })
  await mkdir(desktop, { recursive: true })
  const alphaRow = { insert: [{ name: alpha, config: { theme: 'dark' } }] }
  const betaRow = { name: beta, config: { size: 2 } }
  await writeFile(join(web, 'package.json'), JSON.stringify({ dependencies }))
  await writeFile(join(web, 'cordis.patch.yml'), YAML.stringify([alphaRow, betaRow]))
  const before = '- id: desktop-row\r\n# --- dsh-web-profile-migration managed (reviewed by Desktop) ---\r\n'
  const after = '# --- end dsh-web-profile-migration managed ---\r\n- id: last-desktop-row # keep\r\n'
  await writeFile(target, before + '- id: unmapped\r\n  config: {custom: true} # keep this setting\r\n' + after)
  const alphaTx = await stage(alpha)
  await alphaTx.apply()
  alphaTx.commit()
  versions.set(alpha, dependencies[alpha])
  const firstBatch = await readFile(target)
  const betaTx = await stage(beta)
  await betaTx.apply()
  const combined = await readFile(target, 'utf8')
  assert.deepEqual(YAML.parse(combined), [
    { id: 'desktop-row' }, { id: 'unmapped', config: { custom: true } }, alphaRow, betaRow, { id: 'last-desktop-row' },
  ])
  assert.ok(combined.startsWith(before) && combined.endsWith(after))
  assert.match(combined, /# keep this setting/u)
  await betaTx.rollback()
  assert.deepEqual(await readFile(target), firstBatch)
  const retry = await stage(beta)
  await retry.apply()
  retry.commit()
  versions.set(beta, dependencies[beta])
  assert.equal(await readFile(target, 'utf8'), combined)
  const noConfig = await stage(empty)
  assert.equal(noConfig.fragments, 0)
  await noConfig.apply()
  noConfig.commit()
  assert.equal(await readFile(target, 'utf8'), combined)

  dependencies[alpha] = '2.0.0'
  alphaRow.insert[0].config.theme = 'light'
  await writeFile(join(web, 'package.json'), JSON.stringify({ dependencies }))
  await writeFile(join(web, 'cordis.patch.yml'), YAML.stringify([alphaRow, betaRow]))
  const update = await stage(alpha)
  await update.apply()
  update.commit()
  const updated = YAML.parse(await readFile(target, 'utf8'))
  assert.deepEqual(updated.filter(row => row.insert), [alphaRow])
  assert.deepEqual(updated.filter(row => row.name === beta), [betaRow])
  assert.ok(updated.some(row => row.id === 'unmapped'))
})

test('updates keep the reviewed order and count of repeated operations on the same target', async t => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-web-migration-order-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const target = join(dshHome, 'profiles', 'desktop', 'cordis.patch.yml')
  const service = new WebProfileMigrationService({ dshHome, pluginManager: { inspect() {} } })
  const name = '@community/ordered'
  async function apply(values) {
    const items = values.map(theme => ({ packages: [name], value: { name, config: { theme } } }))
    const transaction = await service.stageConfig({ configuration: { items } }, [name])
    await transaction.apply()
    transaction.commit()
    return YAML.parse(await readFile(target, 'utf8')).map(row => row.config.theme)
  }
  assert.deepEqual(await apply(['light', 'dark']), ['light', 'dark'])
  assert.deepEqual(await apply(['dark', 'blue']), ['dark', 'blue'])
  assert.deepEqual(await apply(['dark']), ['dark'])
})

test('migration apply and rollback keep independent desktop patch edits', async t => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-web-migration-conflict-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const desktop = join(dshHome, 'profiles', 'desktop')
  const target = join(desktop, 'cordis.patch.yml')
  await mkdir(desktop, { recursive: true })
  const service = new WebProfileMigrationService({ dshHome, pluginManager: { inspect() {} } })
  const name = '@community/edited'
  const record = { configuration: { items: [{ packages: [name], value: { name } }] } }
  const staged = await service.stageConfig(record, [name])
  const manual = '- id: independent-edit\n'
  await writeFile(target, manual)
  await assert.rejects(staged.apply(), /changed/u)
  await staged.rollback()
  assert.equal(await readFile(target, 'utf8'), manual)
  const applied = await service.stageConfig(record, [name])
  await applied.apply()
  const existing = await readFile(target)
  const unchanged = await service.stageConfig(record, [name])
  await unchanged.apply()
  await unchanged.rollback()
  assert.deepEqual(await readFile(target), existing)
  const unchangedWithConflict = await service.stageConfig(record, [name])
  const edited = (await readFile(target, 'utf8')) + '- id: later-edit\n'
  await writeFile(target, edited)
  await assert.rejects(unchangedWithConflict.apply(), /changed/u)
  await unchangedWithConflict.rollback()
  await assert.rejects(applied.rollback(), /changed/u)
  assert.equal(await readFile(target, 'utf8'), edited)
})

test('shared legacy rows survive partial selection and manual YAML keeps its original bytes', async t => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-web-migration-shared-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const desktop = join(dshHome, 'profiles', 'desktop')
  const target = join(desktop, 'cordis.patch.yml')
  await mkdir(desktop, { recursive: true })
  const alpha = '@community/alpha'
  const beta = '@community/beta'
  const shared = { id: 'shared', config: { theme: 'dark' } }
  const items = [
    { packages: [alpha, beta], value: shared },
    { packages: [beta], value: { name: beta, config: { enabled: true } } },
  ]
  const record = { configuration: { items } }
  const service = new WebProfileMigrationService({ dshHome, pluginManager: { inspect() {} } })
  await writeFile(target, '[] # desktop notes\r\n')
  const first = await service.stageConfig(record, [alpha])
  await first.apply()
  first.commit()
  const original = await readFile(target, 'utf8')
  assert.match(original, /# desktop notes\r\n/u)
  const manual = '- id: handwritten\r\n  config: {serial: 9007199254740993} # exact integer\r\n'
  const end = '# --- end dsh-web-profile-migration managed ---'
  await writeFile(target, original.replace(end, manual + end))
  const second = await service.stageConfig(record, [beta])
  await second.apply()
  second.commit()
  const result = await readFile(target, 'utf8')
  assert.ok(result.includes(manual))
  assert.deepEqual(YAML.parse(result).filter(row => row.id === shared.id), [shared])
  assert.deepEqual(YAML.parse(result).filter(row => row.name === beta), [items[1].value])
})

test('web import keeps the BOM and reuses the existing managed section', async t => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-web-migration-bom-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const desktop = join(dshHome, 'profiles', 'desktop')
  await mkdir(desktop, { recursive: true })
  const target = join(desktop, 'cordis.patch.yml')
  const start = '# --- dsh-web-profile-migration managed (reviewed by Desktop) ---'
  const end = '# --- end dsh-web-profile-migration managed ---'
  const original = '\uFEFF' + [
    start,
    '- id: earlier-import # preserve',
    end,
    '- id: user-option',
    '',
  ].join('\r\n')
  await writeFile(target, original)

  const migration = new WebProfileMigrationService({ dshHome, pluginManager: { inspect() {} } })
  const name = '@community/web-option'
  const record = { configuration: { items: [{ packages: [name], value: { name, config: { active: true } } }] } }
  const operation = await migration.stageConfig(record, [name])
  await operation.apply()
  const updated = await readFile(target, 'utf8')
  assert.ok(updated.startsWith('\uFEFF' + start + '\r\n- id: earlier-import # preserve\r\n'))
  assert.ok(updated.endsWith(end + '\r\n- id: user-option\r\n'))
  assert.equal(updated.split(start).length, 2)
  assert.deepEqual(YAML.parse(updated).map(row => row.id ?? row.name), ['earlier-import', name, 'user-option'])
  await operation.rollback()
  assert.equal(await readFile(target, 'utf8'), original)
})
