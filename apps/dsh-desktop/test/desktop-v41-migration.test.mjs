import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import { mkdtemp, mkdir, readFile, rm, rmdir, writeFile } from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { parse } from 'yaml'
import { createDesktopStartupMigrations } from '../src/desktop-migration-backup.mjs'
import { DesktopV42Migration, DesktopV53Migration } from '../src/desktop-v42-migration.mjs'
import { DesktopV41Migration, migrateDesktopV41Settings } from '../src/desktop-v41-migration.mjs'

test('4.1 settings migration preserves custom endpoints and pins the exact legacy official endpoint to chat protocol', () => {
  const input = {
    'llm-deepseek': { baseURL: 'https://api.deepseek.com/' },
    'llm-pi-ai': { providers: { custom: { baseURL: 'https://gateway.example/v1' } } },
    'sandbox-e2b': { apiKeyEnv: 'E2B_API_KEY' },
  }
  const result = migrateDesktopV41Settings(input)
  assert.equal(result.document['llm-deepseek'].protocol, 'chat-completions')
  assert.equal(result.document['llm-pi-ai'].providers.custom.baseURL, 'https://gateway.example/v1')
  assert.equal(result.document['sandbox-e2b'], undefined)
  assert.equal(result.e2bRetired, true)
})

test('4.1 migration backs up changed files, is idempotent, and rolls back without touching sessions', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'desktop-v41-migration-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  await mkdir(join(root, 'profiles', 'desktop'), { recursive: true })
  await mkdir(join(root, 'sessions'), { recursive: true })
  await writeFile(join(root, 'settings.yaml'), 'llm-deepseek:\n  baseURL: https://api.deepseek.com\nsandbox-e2b:\n  apiKeyEnv: E2B_API_KEY\n')
  await writeFile(join(root, 'profiles', 'desktop', 'package.json'), '{"name":"legacy"}\n')
  await writeFile(join(root, 'sessions', 'keep.jsonl'), 'unchanged\n')
  const migration = new DesktopV41Migration({ dshHome: root })

  const prepared = await migration.prepare()
  assert.equal(prepared.state, 'PREPARED')
  assert.equal((await migration.prepare()).sourceFingerprint, prepared.sourceFingerprint)
  const settings = parse(await readFile(join(root, 'settings.yaml'), 'utf8'))
  assert.equal(settings['llm-deepseek'].protocol, 'chat-completions')
  assert.equal(settings['sandbox-e2b'], undefined)

  await writeFile(join(root, 'profiles', 'desktop', 'package.json'), '{"name":"new"}\n')
  const rolledBack = await migration.rollback('test')
  assert.equal(rolledBack.state, 'ROLLED_BACK')
  assert.equal(await readFile(join(root, 'profiles', 'desktop', 'package.json'), 'utf8'), '{"name":"legacy"}\n')
  assert.equal(await readFile(join(root, 'sessions', 'keep.jsonl'), 'utf8'), 'unchanged\n')
})

test('4.1 migration commits only after a prepared transaction', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'desktop-v41-commit-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const migration = new DesktopV41Migration({ dshHome: root, desktopVersion: '4.1.0' })
  await assert.rejects(migration.commitHealthy(), /not prepared/u)
  await migration.prepare()
  assert.equal((await migration.commitHealthy()).state, 'COMMITTED')
  assert.equal((await migration.prepare()).state, 'COMMITTED')
})

for (const damage of ['missing', 'wrong bytes', 'missing empty file']) {
  test('4.1 migration refuses a damaged backup before changing any live file: ' + damage, async t => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-v41-integrity-'))
    t.after(() => rm(root, { recursive: true, force: true }))
    const relative = 'desktop-control-center.json'
    await writeFile(join(root, 'settings.yaml'), 'model: original\n')
    await writeFile(join(root, relative), damage === 'missing empty file' ? '' : 'original')
    const migration = new DesktopV41Migration({ dshHome: root })
    const marker = await migration.prepare()
    const backup = join(root, 'community', 'backups', marker.migration, marker.backupId, relative)
    if (damage === 'wrong bytes') await writeFile(backup, 'replaced')
    else await rm(backup)
    await writeFile(join(root, 'settings.yaml'), 'model: live\n')
    await writeFile(join(root, relative), 'live')
    await assert.rejects(migration.rollback(), /backup/u)
    await assert.rejects(migration.commitHealthy(), /backup/u)
    await assert.rejects(new DesktopV41Migration({ dshHome: root }).prepare(), /backup/u)
    assert.equal(await readFile(join(root, 'settings.yaml'), 'utf8'), 'model: live\n')
    assert.equal(await readFile(join(root, relative), 'utf8'), 'live')
    assert.equal((await migration.readMarker()).state, 'PREPARED')
  })
}

test('an already prepared legacy 4.1 backup restores known bytes and preserves ambiguous files', async t => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-v41-legacy-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const migration = new DesktopV41Migration({ dshHome: root })
  const sourceFingerprint = '83dc5619d0ce76e307752130c7b72de6f274c01d8a598539dd9aad1c615c3de3'
  const backupId = sourceFingerprint.slice(0, 20)
  const backup = join(root, 'community', 'backups', 'desktop-v4.1.0', backupId)
  await mkdir(backup, { recursive: true })
  await mkdir(join(root, 'community', 'migrations'), { recursive: true })
  await writeFile(migration.markerPath, JSON.stringify({ migration: 'desktop-v4.1.0', state: 'PREPARED', backupId, sourceFingerprint }))
  await writeFile(join(root, 'desktop-control-center.json'), 'newer state')
  await assert.rejects(migration.prepare(), /backup/u)
  await writeFile(join(backup, 'settings.yaml'), 'model: original\n')
  assert.equal((await migration.prepare()).backupId, backupId)
  assert.equal((await migration.rollback()).state, 'ROLLED_BACK')
  assert.equal(await readFile(join(root, 'settings.yaml'), 'utf8'), 'model: original\n')
  assert.equal(await readFile(join(root, 'desktop-control-center.json'), 'utf8'), 'newer state')
})

test('4.1 migration leaves live settings alone if it cannot record its backup', async t => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-v41-journal-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const settings = 'llm-deepseek:\n  baseURL: https://api.deepseek.com\n'
  await writeFile(join(root, 'settings.yaml'), settings)
  const migration = new DesktopV41Migration({ dshHome: root })
  const read = migration.readMarker.bind(migration)
  const failure = t.mock.method(migration, 'readMarker', async () => {
    const current = await read()
    await mkdir(migration.markerPath, { recursive: true })
    return current
  })
  await assert.rejects(migration.prepare())
  assert.equal(await readFile(join(root, 'settings.yaml'), 'utf8'), settings)
  failure.mock.restore()
  await rmdir(migration.markerPath)
  await migration.prepare()
  await migration.rollback()
  assert.equal(await readFile(join(root, 'settings.yaml'), 'utf8'), settings)
})

test('4.1 migration never replaces unreadable transaction history with a fresh snapshot', async t => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-v41-journal-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const migration = new DesktopV41Migration({ dshHome: root })
  await mkdir(join(root, 'community', 'migrations'), { recursive: true })
  await writeFile(migration.markerPath, '{"migration":')
  await assert.rejects(migration.prepare(), SyntaxError)
  assert.equal(await readFile(migration.markerPath, 'utf8'), '{"migration":')
})

for (const stage of ['before settings write', 'after settings write', 'external edit']) {
  test('4.1 migration resumes its original snapshot after interruption: ' + stage, async t => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-v41-resume-'))
    t.after(() => rm(root, { recursive: true, force: true }))
    const path = join(root, 'settings.yaml')
    const original = 'llm-deepseek:\n  baseURL: https://api.deepseek.com\n'
    await writeFile(path, original)
    const initial = new DesktopV41Migration({ dshHome: root })
    const marker = await initial.prepare()
    await writeFile(initial.markerPath, JSON.stringify({ ...marker, state: 'PREPARING' }))
    if (stage === 'before settings write') await writeFile(path, original)
    const restart = new DesktopV41Migration({ dshHome: root })
    if (stage === 'external edit') {
      await writeFile(path, 'model: newer\n')
      await assert.rejects(restart.prepare(), /settings changed/u)
      assert.equal(await readFile(path, 'utf8'), 'model: newer\n')
      assert.equal((await restart.readMarker()).state, 'PREPARING')
      return
    }
    assert.equal((await restart.prepare()).backupId, marker.backupId)
    assert.equal(parse(await readFile(path, 'utf8'))['llm-deepseek'].protocol, 'chat-completions')
    await restart.rollback()
    assert.equal(await readFile(path, 'utf8'), original)
  })
}

for (const scenario of ['interrupted external edit', 'corrupt backup', 'incomplete journal', 'ordinary fallback']) {
  test('overlapping startup migrations preserve rollback boundaries: ' + scenario, async t => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-layered-migration-'))
    t.after(() => rm(root, { recursive: true, force: true }))
    const settings = join(root, 'settings.yaml')
    const original = 'llm-deepseek:\n  baseURL: https://api.deepseek.com\n'
    const edited = 'model: external-edit\n'
    await writeFile(settings, original)
    const layers = () => [DesktopV53Migration, DesktopV41Migration, DesktopV42Migration].map(Migration => new Migration({ dshHome: root }))
    const [outer, inner] = layers()
    await outer.prepare()
    const marker = await inner.prepare()
    const migrations = createDesktopStartupMigrations(layers())
    if (scenario === 'interrupted external edit') {
      await writeFile(inner.markerPath, JSON.stringify({ ...marker, state: 'PREPARING' }))
      await writeFile(settings, edited)
      await assert.rejects(migrations.prepare(), /settings changed/u)
      await assert.rejects(migrations.commitHealthy(), /incomplete/u)
    } else {
      await migrations.prepare()
      if (scenario === 'corrupt backup') {
        await writeFile(join(root, 'community', 'backups', marker.migration, marker.backupId, 'settings.yaml'), 'damaged')
      }
      if (scenario === 'incomplete journal') {
        await writeFile(inner.markerPath, JSON.stringify({ ...marker, state: 'PREPARING' }))
      }
      await writeFile(settings, scenario === 'ordinary fallback' ? 'model: profile-bootstrap\n' : edited)
    }
    const restored = await migrations.rollback()
    const healthy = scenario === 'ordinary fallback'
    assert.equal(await readFile(settings, 'utf8'), healthy ? original : edited)
    assert.equal(restored, healthy)
    assert.equal((await outer.readMarker()).state, healthy ? 'ROLLED_BACK' : 'PREPARED')
    if (scenario === 'interrupted external edit' || scenario === 'incomplete journal') assert.equal((await inner.readMarker()).state, 'PREPARING')
  })
}

test('an invalid historical journal cannot be replaced by a fresh outer snapshot', async t => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-layered-migration-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const outer = new DesktopV53Migration({ dshHome: root })
  const original = await outer.prepare()
  const journal = JSON.stringify({ ...original, state: 'PREPARING' })
  await writeFile(outer.markerPath, journal)
  const migrations = createDesktopStartupMigrations([outer])
  await assert.rejects(migrations.prepare(), /marker is invalid/u)
  assert.equal(await migrations.rollback(), false)
  assert.equal(await readFile(outer.markerPath, 'utf8'), journal)
})

for (const Migration of [DesktopV41Migration, DesktopV42Migration, DesktopV53Migration]) {
  test(`${Migration.name} does not apply a stale rollback after health was committed`, async t => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-stale-migration-'))
    t.after(() => rm(root, { recursive: true, force: true }))
    const settings = join(root, 'settings.yaml')
    await writeFile(settings, 'model: original\n')
    const migration = new Migration({ dshHome: root })
    const prepared = await migration.prepare()
    const restore = await migration.prepareRollback(prepared)
    const committed = await new Migration({ dshHome: root }).commitHealthy()
    await writeFile(settings, 'model: newer\n')

    await assert.rejects(restore('runtime-startup-failed'), /journal changed/u)
    assert.equal(await readFile(settings, 'utf8'), 'model: newer\n')
    assert.deepEqual(await migration.readMarker(), committed)
  })
}

test('old health verification and rollback cannot apply to a new attempt for the same backup', async t => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-health-migration-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const migration = new DesktopV53Migration({ dshHome: root })
  const startup = createDesktopStartupMigrations([migration])
  t.mock.timers.enable({ apis: ['Date'], now: 1000 })
  await startup.prepare()
  const prior = await migration.readMarker()
  const restore = await migration.prepareRollback({ sourceFingerprint: prior.sourceFingerprint })
  await migration.rollback()
  const replacement = await migration.prepare()
  assert.equal(replacement.sourceFingerprint, prior.sourceFingerprint)
  assert.equal(replacement.preparedAt, prior.preparedAt)
  assert.notEqual(replacement.attemptId, prior.attemptId)

  await assert.rejects(startup.commitHealthy(), /journal changed/u)
  await assert.rejects(restore('runtime-startup-failed'), /journal changed/u)
  assert.deepEqual(await migration.readMarker(), replacement)
  const committed = await migration.commitHealthy(replacement)
  await assert.rejects(migration.commitHealthy(prior), /journal changed/u)
  assert.deepEqual(await migration.readMarker(), committed)
})

test('two startup checks can commit the same prepared attempt idempotently', async t => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-shared-migration-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const first = new DesktopV53Migration({ dshHome: root })
  const second = new DesktopV53Migration({ dshHome: root })
  const prepared = await first.prepare()
  assert.deepEqual(await second.prepare(), prepared)
  const [left, right] = await Promise.all([first.commitHealthy(prepared), second.commitHealthy(prepared)])
  assert.equal(left.state, 'COMMITTED')
  assert.deepEqual(right, left)
})

test('damaged backup in a later health commit leaves every migration prepared', async t => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-health-preflight-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const settings = join(root, 'settings.yaml')
  await writeFile(settings, 'model: original\n')
  const migrations = [DesktopV53Migration, DesktopV41Migration, DesktopV42Migration]
    .map(Migration => new Migration({ dshHome: root }))
  const startup = createDesktopStartupMigrations(migrations)
  await startup.prepare()
  const originals = await Promise.all(migrations.map(migration => migration.readMarker()))
  const { migration, backupId } = originals[0]
  await writeFile(join(root, 'community', 'backups', migration, backupId, 'settings.yaml'), 'damaged')

  await assert.rejects(startup.commitHealthy(), /checksum mismatch/u)
  assert.deepEqual(await Promise.all(migrations.map(item => item.readMarker())), originals)
  assert.equal(await readFile(settings, 'utf8'), 'model: original\n')
})

test('after a partial health commit, a new startup preserves settings and finishes the same attempts', async t => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-health-resume-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const settings = join(root, 'settings.yaml')
  await writeFile(settings, 'model: original\n')
  const layers = () => [DesktopV53Migration, DesktopV41Migration, DesktopV42Migration]
    .map(Migration => new Migration({ dshHome: root }))
  const migrations = layers()
  const startup = createDesktopStartupMigrations(migrations)
  await startup.prepare()
  const originals = await Promise.all(migrations.map(migration => migration.readMarker()))
  await writeFile(settings, 'model: verified-runtime\n')
  t.mock.method(migrations[1], 'writeMarker', async () => { throw new Error('fixture write failed') })

  assert.equal(await startup.commitHealthy(), false)
  const decisionPath = join(root, 'community', 'migrations', 'startup-health-commit.json')
  assert.deepEqual(JSON.parse(await readFile(decisionPath, 'utf8')).markers, [...originals].reverse())
  const partial = await Promise.all(migrations.map(migration => migration.readMarker()))
  assert.deepEqual(partial.map(marker => marker.state), ['PREPARED', 'PREPARED', 'COMMITTED'])

  const next = layers()
  const restarted = createDesktopStartupMigrations(next)
  assert.equal(await restarted.rollback(), false)
  assert.equal(await readFile(settings, 'utf8'), 'model: verified-runtime\n')
  await restarted.prepare()
  assert.equal(await restarted.rollback(), false)
  assert.notEqual(await restarted.commitHealthy(), false)
  const committed = await Promise.all(next.map(migration => migration.readMarker()))
  assert.deepEqual(committed.map(marker => marker.state), ['COMMITTED', 'COMMITTED', 'COMMITTED'])
  assert.deepEqual(committed.map(marker => marker.attemptId), originals.map(marker => marker.attemptId))
  assert.equal(committed[2].committedAt, partial[2].committedAt)
  assert.equal(await readFile(settings, 'utf8'), 'model: verified-runtime\n')
  await assert.rejects(readFile(decisionPath), { code: 'ENOENT' })
})

test('an unreadable health commit record blocks fallback recovery without overwriting files', async t => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-health-record-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const settings = join(root, 'settings.yaml')
  await writeFile(settings, 'model: original\n')
  const migration = new DesktopV53Migration({ dshHome: root })
  const prepared = await migration.prepare()
  const decisionPath = join(root, 'community', 'migrations', 'startup-health-commit.json')
  await writeFile(decisionPath, '{"version":1,"markers":')
  await writeFile(settings, 'model: preserve-live\n')
  const startup = createDesktopStartupMigrations([migration])

  assert.equal(await startup.rollback(), false)
  await assert.rejects(startup.prepare(), SyntaxError)
  assert.equal(await readFile(decisionPath, 'utf8'), '{"version":1,"markers":')
  assert.equal(await readFile(settings, 'utf8'), 'model: preserve-live\n')
  assert.deepEqual(await migration.readMarker(), prepared)
})

for (const failurePoint of ['decision write', 'lock acquisition']) {
  test(`health ${failurePoint} failure delays commit and prevents fallback on the same startup`, async t => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-health-record-write-'))
    t.after(() => rm(root, { recursive: true, force: true }))
    const settings = join(root, 'settings.yaml')
    await writeFile(settings, 'model: original\n')
    const migration = new DesktopV53Migration({ dshHome: root })
    const startup = createDesktopStartupMigrations([migration])
    await startup.prepare()
    const prepared = await migration.readMarker()
    await writeFile(settings, 'model: verified-runtime\n')
    const decisionPath = join(root, 'community', 'migrations', 'startup-health-commit.json')
    const method = failurePoint === 'decision write' ? 'rename' : 'writeFile'
    const operation = fs[method]
    const failure = t.mock.method(fs, method, async (...args) => {
      const matches = method === 'rename' ? args[1] === decisionPath : args[0] === `${decisionPath}.lock`
      if (matches) throw Object.assign(new Error('fixture health commit I/O failed'), { code: 'EIO' })
      return operation(...args)
    })
    syncBuiltinESMExports()
    try {
      assert.equal(await startup.commitHealthy(), false)
      assert.equal(await startup.rollback(), false)
      assert.deepEqual(await migration.readMarker(), prepared)
      assert.equal(await readFile(settings, 'utf8'), 'model: verified-runtime\n')
    } finally {
      failure.mock.restore()
      syncBuiltinESMExports()
    }
    await startup.commitHealthy()
    assert.equal((await migration.readMarker()).state, 'COMMITTED')
  })
}

test('builtins startup reports unresolved migration when the coordinator lock cannot be created', async t => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-health-directory-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  await mkdir(join(root, 'community'))
  const blocked = join(root, 'community', 'migrations')
  await writeFile(blocked, 'preserve conflicting file')
  const startup = createDesktopStartupMigrations([new DesktopV53Migration({ dshHome: root })])
  assert.equal(await startup.rollback(), false)
  assert.equal(await readFile(blocked, 'utf8'), 'preserve conflicting file')
})

for (const mode of ['full', 'builtins']) {
  test(`a ${mode} restart completes an interrupted rollback before using partial settings`, async t => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-rollback-resume-'))
    t.after(() => rm(root, { recursive: true, force: true }))
    const settings = join(root, 'settings.yaml')
    const original = 'llm-deepseek:\n  baseURL: https://api.deepseek.com\n'
    await writeFile(settings, original)
    const layers = () => [DesktopV53Migration, DesktopV41Migration, DesktopV42Migration]
      .map(Migration => new Migration({ dshHome: root }))
    const migrations = layers()
    const startup = createDesktopStartupMigrations(migrations)
    await startup.prepare()
    const prepared = await Promise.all(migrations.map(migration => migration.readMarker()))
    const prepareRollback = migrations[1].prepareRollback.bind(migrations[1])
    t.mock.method(migrations[1], 'prepareRollback', async (...args) => {
      await prepareRollback(...args)
      return async () => { throw new Error('fixture interrupted the second restore') }
    })
    assert.equal(await startup.rollback(), false)
    const partial = await Promise.all(migrations.map(migration => migration.readMarker()))
    assert.deepEqual(partial.map(marker => marker.state), ['PREPARED', 'PREPARED', 'ROLLED_BACK'])
    assert.notEqual(await readFile(settings, 'utf8'), original)
    const decisionPath = join(root, 'community', 'migrations', 'startup-rollback.json')
    assert.deepEqual(JSON.parse(await readFile(decisionPath, 'utf8')).markers, [...prepared].reverse())

    const next = layers()
    const restarted = createDesktopStartupMigrations(next)
    if (mode === 'full') {
      const prepare = next[0].prepare.bind(next[0])
      t.mock.method(next[0], 'prepare', async () => {
        assert.deepEqual((await Promise.all(next.map(migration => migration.readMarker())))
          .map(marker => marker.state), ['ROLLED_BACK', 'ROLLED_BACK', 'ROLLED_BACK'])
        assert.equal(await readFile(settings, 'utf8'), original)
        return prepare()
      })
      await restarted.prepare()
      assert.notEqual((await next[0].readMarker()).attemptId, prepared[0].attemptId)
    } else {
      const { migration, backupId } = partial[2]
      const completedBackup = join(root, 'community', 'backups', migration, backupId, 'settings.yaml')
      await writeFile(completedBackup, 'unavailable original snapshot')
      assert.equal(await restarted.rollback({ resumeOnly: true }), true)
      const restored = await Promise.all(next.map(migration => migration.readMarker()))
      assert.deepEqual(restored.map(marker => marker.state), ['ROLLED_BACK', 'ROLLED_BACK', 'ROLLED_BACK'])
      assert.deepEqual(restored.map(marker => marker.attemptId), prepared.map(marker => marker.attemptId))
      assert.equal(restored[2].rolledBackAt, partial[2].rolledBackAt)
      assert.equal(await readFile(settings, 'utf8'), original)
      assert.equal(await restarted.rollback(), true)
    }
    await assert.rejects(readFile(decisionPath), { code: 'ENOENT' })
  })
}

test('an unfinished layer can retry after its settings were restored but its marker was not written', async t => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-rollback-layer-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const settings = join(root, 'settings.yaml')
  await writeFile(settings, 'model: original\n')
  const migration = new DesktopV53Migration({ dshHome: root })
  const startup = createDesktopStartupMigrations([migration])
  await startup.prepare()
  await writeFile(settings, 'model: from-failed-runtime\n')
  const prepared = await migration.readMarker()
  const failure = t.mock.method(migration, 'writeMarker', async () => { throw new Error('fixture write failed') })
  assert.equal(await startup.rollback(), false)
  assert.equal(await readFile(settings, 'utf8'), 'model: original\n')
  assert.deepEqual(await migration.readMarker(), prepared)

  failure.mock.restore()
  assert.equal(await startup.rollback(), true)
  const restored = await migration.readMarker()
  assert.equal(restored.state, 'ROLLED_BACK')
  assert.equal(restored.attemptId, prepared.attemptId)
})

test('conflicting decisions leave journals and live files untouched', async t => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-rollback-conflict-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const settings = join(root, 'settings.yaml')
  await writeFile(settings, 'model: original\n')
  const migration = new DesktopV53Migration({ dshHome: root })
  const prepared = await migration.prepare()
  const directory = join(root, 'community', 'migrations')
  const names = ['startup-rollback.json', 'startup-health-commit.json']
  const decision = JSON.stringify({ version: 1, markers: [prepared] })
  for (const name of names) await writeFile(join(directory, name), decision)
  await writeFile(settings, 'model: preserve-live\n')

  const startup = createDesktopStartupMigrations([migration])
  assert.equal(await startup.rollback({ resumeOnly: true }), false)
  await assert.rejects(startup.prepare(), /decisions conflict/u)
  assert.equal(await readFile(settings, 'utf8'), 'model: preserve-live\n')
  assert.deepEqual(await migration.readMarker(), prepared)
  for (const name of names) assert.equal(await readFile(join(directory, name), 'utf8'), decision)
})

test('a rollback record with the wrong layer order cannot restore newer settings last', async t => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-rollback-order-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const settings = join(root, 'settings.yaml')
  const original = 'llm-deepseek:\n  baseURL: https://api.deepseek.com\n'
  await writeFile(settings, original)
  const migrations = [DesktopV53Migration, DesktopV41Migration, DesktopV42Migration]
    .map(Migration => new Migration({ dshHome: root }))
  const startup = createDesktopStartupMigrations(migrations)
  await startup.prepare()
  const prepared = await Promise.all(migrations.map(migration => migration.readMarker()))
  const decision = JSON.stringify({ version: 1, markers: prepared })
  const path = join(root, 'community', 'migrations', 'startup-rollback.json')
  await writeFile(path, decision)
  await writeFile(settings, 'model: preserve-live\n')

  assert.equal(await startup.rollback({ resumeOnly: true }), false)
  await assert.rejects(startup.prepare(), /rollback record is invalid/u)
  assert.equal(await readFile(settings, 'utf8'), 'model: preserve-live\n')
  assert.deepEqual(await Promise.all(migrations.map(migration => migration.readMarker())), prepared)
  assert.equal(await readFile(path, 'utf8'), decision)
})
