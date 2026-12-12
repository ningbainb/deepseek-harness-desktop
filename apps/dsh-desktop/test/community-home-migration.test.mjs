import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'

import {
  classifyLegacyHome,
  CommunityHomeMigration,
  COMMUNITY_HOME_MARKER,
} from '../src/community-home-migration.mjs'
import { resolveDesktopDataLocation, writeDesktopDataLocation } from '../src/desktop-data-location.mjs'

test('legacy classification ignores malformed ownership JSON and still considers the official marker', async t => {
  const { source } = await fixture(t)
  await mkdir(source, { recursive: true })
  await writeFile(join(source, COMMUNITY_HOME_MARKER), '{')
  await writeFile(join(source, '.official-install'), '')
  assert.equal(await classifyLegacyHome(source), 'official')
})

async function fixture(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'community-home-migration-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  return {
    root,
    source: join(root, 'legacy', '.dsh'),
    target: join(root, 'current', 'community-home'),
    journal: join(root, 'current', 'migration-v4.json'),
  }
}

async function writeCommunitySource(source) {
  await mkdir(join(source, 'profiles', 'desktop', 'node_modules', 'ignored'), { recursive: true })
  await mkdir(join(source, 'sessions'), { recursive: true })
  await mkdir(join(source, 'profiles', 'desktop', 'state', 'task-board'), { recursive: true })
  await writeFile(join(source, 'profiles', 'desktop', 'package.json'), JSON.stringify({
    dependencies: { '@linxin666/dsh-web-ui-all': '0.2.5' },
  }))
  await writeFile(join(source, 'profiles', 'desktop', 'pnpm-lock.yaml'), 'ignored')
  await writeFile(join(source, 'profiles', 'desktop', 'cordis.patch.yml'), '- name: "@linxin666/dsh-web-ui-all"\n')
  await writeFile(join(source, 'profiles', 'desktop', 'node_modules', 'ignored', 'index.js'), 'ignored')
  await writeFile(join(source, 'sessions', 'one.jsonl'), '{"type":"session"}\n')
  await writeFile(join(source, 'profiles', 'desktop', 'state', 'task-board', 'tasks-v3.json'), JSON.stringify({
    schemaVersion: 3,
    revision: 1,
    updatedAt: 1,
    projects: [],
    tasks: [
      { id: 'scheduled-task', schedule: { enabled: true, cron: '0 9 * * *', lease: { ownerId: 'old' } } },
      { id: 'pinned-task', pinnedWorkspace: 'work', schedule: { enabled: false, cron: '30 9 * * *', workspaceActivation: 'work', queuedAt: 1 } },
    ],
    evidences: [],
  }))
}

test('migration classifies only evidenced community ownership for automatic import', async (t) => {
  const { root, source } = await fixture(t)
  assert.equal(await classifyLegacyHome(source), 'absent')
  await writeCommunitySource(source)
  assert.equal(await classifyLegacyHome(source), 'legacy-community')
  await writeFile(join(source, '.official-install'), '')
  assert.equal(await classifyLegacyHome(source), 'mixed')
  await rm(source, { recursive: true, force: true })
  await mkdir(join(root, 'official', 'profiles', 'web'), { recursive: true })
  assert.equal(await classifyLegacyHome(join(root, 'official')), 'official')
})

test('migration commits only after package rebuild and Runtime health, while retaining source', async (t) => {
  const { source, target, journal } = await fixture(t)
  await writeCommunitySource(source)
  const migration = new CommunityHomeMigration({
    sourceHome: source,
    targetHome: target,
    journalPath: journal,
    desktopVersion: '4.0.0',
  })
  const result = await migration.prepare()

  assert.deepEqual(result, {
    state: 'TARGET_PREPARED',
    transactionId: result.transactionId,
    migrated: true,
    classification: 'legacy-community',
    sourceRetained: true,
    manualRecoveryRequired: false,
    usable: true,
  })
  assert.equal((await readFile(join(target, 'sessions', 'one.jsonl'), 'utf8')).includes('session'), true)
  assert.equal((await readFile(join(target, 'profiles', 'desktop', 'cordis.patch.yml'), 'utf8')).includes('@linxin666/dsh-web-ui-all'), true)
  await assert.rejects(stat(join(target, 'profiles', 'desktop', 'package.json')), { code: 'ENOENT' })
  await assert.rejects(stat(join(target, 'profiles', 'desktop', 'node_modules')), { code: 'ENOENT' })
  assert.equal((await readFile(join(source, 'sessions', 'one.jsonl'), 'utf8')).includes('session'), true)
  const migratedTasks = JSON.parse(await readFile(join(target, 'profiles', 'desktop', 'state', 'task-board', 'tasks-v3.json'), 'utf8'))
  assert.equal(migratedTasks.tasks[0].schedule.enabled, false)
  assert.equal('lease' in migratedTasks.tasks[0].schedule, false)
  assert.deepEqual(migratedTasks.tasks[1].schedule, { enabled: false, cron: '30 9 * * *' })
  const takeover = JSON.parse(await readFile(join(target, 'community', 'migrations', `automation-takeover-${result.transactionId}.json`), 'utf8'))
  assert.equal(takeover.state, 'confirmation-required')
  assert.equal(takeover.schedules[0].taskId, 'scheduled-task')
  assert.equal(takeover.schedules[1].taskId, 'pinned-task')
  assert.equal(takeover.schedules[1].schedule.workspaceActivation, 'work')
  assert.equal(JSON.parse(await readFile(join(target, COMMUNITY_HOME_MARKER), 'utf8')).health, 'pending')
  const resumed = await migration.prepare()
  assert.equal(resumed.resumed, true)
  assert.equal(resumed.transactionId, result.transactionId)
  await migration.markPackagesValidated(result.transactionId)
  await migration.commitHealthy(result.transactionId)
  assert.equal(JSON.parse(await readFile(join(target, COMMUNITY_HOME_MARKER), 'utf8')).health, 'verified')
  const states = JSON.parse(await readFile(journal, 'utf8')).history.map((entry) => entry.state)
  assert.deepEqual(states, [
    'DISCOVERED', 'PREFLIGHT_OK', 'SOURCE_QUIESCENT', 'SNAPSHOT_READY',
    'INTENT_EXTRACTED', 'TARGET_PREPARED', 'PACKAGES_VALIDATED',
    'DATA_VALIDATED', 'TARGET_HEALTHY', 'COMMITTED', 'CLEANUP_PENDING',
  ])
  assert.equal((await migration.prepare()).migrated, false)
})

async function committedHome(t) {
  const { source, target, journal } = await fixture(t)
  await writeCommunitySource(source)
  const migration = new CommunityHomeMigration({ sourceHome: source, targetHome: target, journalPath: journal, desktopVersion: '6.0.0' })
  const { transactionId } = await migration.prepare()
  await migration.markPackagesValidated(transactionId)
  await migration.commitHealthy(transactionId)
  const marker = join(target, COMMUNITY_HOME_MARKER)
  return { source, target, journal, migration, marker, healthy: await readFile(marker) }
}

test('a restart restores the committed marker after a power loss in the same Home', async t => {
  const { migration, marker, healthy } = await committedHome(t)
  await writeFile(marker, Buffer.alloc(32))
  assert.equal((await migration.prepare()).usable, true)
  assert.deepEqual(await readFile(marker), healthy)
})

test('startup restores ownership before classifying existing default and persisted Homes with a Web profile', async t => {
  for (const selection of ['existing-default', 'persisted']) {
    const { migration, marker, target, journal, healthy } = await committedHome(t)
    const userData = dirname(journal)
    await mkdir(join(target, 'profiles', 'web'), { recursive: true })
    await writeFile(join(target, 'profiles', 'desktop', 'package.json'), Buffer.alloc(16))
    await writeFile(marker, Buffer.alloc(32))
    if (selection === 'persisted') await writeDesktopDataLocation(userData, target)
    const location = await resolveDesktopDataLocation({
      env: {}, defaultHome: target, userData,
      recoverExistingHome: home => { assert.equal(home, target); return migration.recoverVerifiedMarker() },
    })
    assert.equal(location.source, selection)
    assert.deepEqual(await readFile(marker), healthy)
  }
})

test('restart finishes a verified marker whose healthy transaction stopped before recording commitment', async t => {
  const { migration, marker, journal, healthy } = await committedHome(t)
  const transaction = JSON.parse(await readFile(journal))
  transaction.state = 'TARGET_HEALTHY'
  transaction.history = transaction.history.slice(0, transaction.history.findIndex(entry => entry.state === 'COMMITTED'))
  delete transaction.verifiedMarker
  await writeFile(journal, JSON.stringify(transaction))
  await rm(journal + '.verified-marker')
  const results = await Promise.all([migration.prepare(), migration.prepare()])
  assert.ok(results.every(result => result.usable))
  const completed = JSON.parse(await readFile(journal))
  assert.deepEqual(completed.history.slice(-2).map(entry => entry.state), ['COMMITTED', 'CLEANUP_PENDING'])
  assert.equal(completed.history.filter(entry => entry.state === 'COMMITTED').length, 1)
  assert.equal((await migration.prepare()).usable, true)
  assert.deepEqual(JSON.parse(await readFile(journal)), completed)
  await writeFile(marker, Buffer.alloc(32))
  assert.equal((await migration.prepare()).usable, true)
  assert.deepEqual(await readFile(marker), healthy)
})

test('a first-time directory choice and an explicit Home do not run committed-Home recovery', async t => {
  const { root, source, target } = await fixture(t)
  const supplied = join(root, 'choice')
  await mkdir(supplied)
  const options = {
    userData: join(root, 'user-data'), defaultHome: target, legacyHome: source, isPackaged: true,
    recoverExistingHome: () => assert.fail('a new selection must retain the normal ownership check'),
  }
  assert.equal((await resolveDesktopDataLocation({ ...options, env: { DSH_HOME: supplied } })).source, 'environment')
  assert.equal((await resolveDesktopDataLocation({ ...options, env: {}, chooseDirectory: () => supplied })).source, 'selected')
})

test('an interrupted health check without matching original evidence cannot register a recovery receipt', async t => {
  for (const mismatch of ['inventory', 'health-event', 'damaged-marker']) {
    const { migration, marker, journal, healthy } = await committedHome(t)
    const transaction = JSON.parse(await readFile(journal))
    transaction.state = 'TARGET_HEALTHY'
    transaction.history = transaction.history.slice(0, transaction.history.findIndex(entry => entry.state === 'COMMITTED'))
    delete transaction.verifiedMarker
    if (mismatch === 'health-event') transaction.history.at(-1).runtimeHealthVerified = false
    if (mismatch === 'inventory') transaction.sourceInventory.digest = 'different'
    const original = JSON.stringify(transaction)
    await writeFile(journal, original)
    await rm(journal + '.verified-marker')
    if (mismatch === 'damaged-marker') {
      await writeFile(marker, Buffer.alloc(16))
      await writeFile(marker + '.bak-old', healthy)
    }
    await migration.prepare()
    assert.equal(await readFile(journal, 'utf8'), original, mismatch)
    await assert.rejects(stat(journal + '.verified-marker'), { code: 'ENOENT' })
  }
})

test('an older healthy Home enrolls for recovery using its committed migration journal', async t => {
  const { migration, marker, journal, healthy } = await committedHome(t)
  const transaction = JSON.parse(await readFile(journal))
  delete transaction.verifiedMarker
  await writeFile(journal, JSON.stringify(transaction))
  await rm(journal + '.verified-marker')
  assert.equal((await migration.prepare()).usable, true)
  await rm(marker)
  assert.equal((await migration.prepare()).usable, true)
  assert.deepEqual(await readFile(marker), healthy)
})

test('a damaged historical Home without registered directory identity keeps the original journal and bytes', async t => {
  const { migration, marker, journal, healthy } = await committedHome(t)
  const transaction = JSON.parse(await readFile(journal))
  delete transaction.verifiedMarker
  const before = JSON.stringify(transaction)
  await writeFile(journal, before)
  await writeFile(marker + '.bak-previous', healthy)
  await writeFile(marker, Buffer.alloc(16))
  assert.equal((await migration.prepare()).usable, false)
  assert.deepEqual(await readFile(marker), Buffer.alloc(16))
  assert.equal(await readFile(journal, 'utf8'), before)
})

test('a verified backup and journal for a replaced directory cannot claim the new occupant', async t => {
  const { migration, marker, target, healthy } = await committedHome(t)
  await rename(target, target + '-original')
  await mkdir(target)
  const damaged = Buffer.alloc(32)
  await writeFile(marker, damaged)
  await writeFile(marker + '.bak-copied', healthy)
  assert.equal((await migration.prepare()).usable, false)
  assert.deepEqual(await readFile(marker), damaged)
})

test('a damaged backup leaves the original marker and committed evidence available to retry', async t => {
  const { migration, marker, journal, healthy } = await committedHome(t)
  const archive = journal + '.verified-marker'
  const transaction = await readFile(journal)
  const damaged = Buffer.alloc(24)
  await writeFile(marker, damaged)
  await writeFile(archive, JSON.stringify({ ...JSON.parse(healthy), sourceClassification: 'changed' }))
  assert.equal((await migration.prepare()).usable, false)
  assert.deepEqual(await readFile(marker), damaged)
  assert.deepEqual(await readFile(journal), transaction)
  await writeFile(archive, healthy)
  assert.equal((await migration.prepare()).usable, true)
})

test('another transaction or a changed ownership marker cannot authorize recovery', async t => {
  for (const damage of ['different-transaction', 'different-target', 'rolled-back', 'missing-journal', 'official-marker', 'official-directory']) {
    const { migration, marker, journal, target } = await committedHome(t)
    const transaction = JSON.parse(await readFile(journal))
    if (damage === 'different-transaction') transaction.id = 'different-transaction'
    if (damage === 'different-target') transaction.targetHome += '-other'
    if (damage === 'rolled-back') transaction.state = 'PAUSED'
    if (damage === 'missing-journal') await rm(journal)
    else await writeFile(journal, JSON.stringify(transaction))
    const current = damage === 'official-marker'
      ? Buffer.from(JSON.stringify({ owner: 'deepseek-harness-official' }))
      : Buffer.alloc(32)
    await writeFile(marker, current)
    if (damage === 'official-directory') await writeFile(join(target, '.official-install'), '')
    assert.equal((await migration.prepare()).usable, false, damage)
    assert.deepEqual(await readFile(marker), current, damage)
  }
})

test('migration isolates unknown sources and refuses a pre-existing unowned target', async (t) => {
  const { root, source, target, journal } = await fixture(t)
  await mkdir(source, { recursive: true })
  const unknown = new CommunityHomeMigration({ sourceHome: source, targetHome: target, journalPath: journal, desktopVersion: '4.0.0' })
  const isolated = await unknown.prepare()
  assert.equal(isolated.state, 'TARGET_PREPARED')
  assert.equal(isolated.manualRecoveryRequired, true)
  assert.equal(isolated.usable, true)

  await rm(target, { recursive: true, force: true })
  await rm(source, { recursive: true, force: true })
  await writeCommunitySource(source)
  await mkdir(target, { recursive: true })
  await writeFile(join(target, 'foreign.txt'), 'do not overwrite')
  const occupied = new CommunityHomeMigration({
    sourceHome: source,
    targetHome: target,
    journalPath: join(root, 'occupied-journal.json'),
    desktopVersion: '4.0.0',
  })
  const result = await occupied.run()
  assert.equal(result.state, 'MANUAL_RECOVERY_REQUIRED')
  assert.equal(await readFile(join(target, 'foreign.txt'), 'utf8'), 'do not overwrite')
})

test('migration suspends active schedules in the SQLite task authority and preserves the source', async (t) => {
  const { source, target, journal } = await fixture(t)
  await writeCommunitySource(source)
  const { HostTaskStoreV3 } = await import('@ningbainb/dsh-client-ui-task-board/host-ledger')
  const ledgerPath = join('profiles', 'desktop', 'state', 'task-board', 'tasks-v3.json')
  const sourceStore = new HostTaskStoreV3({ path: join(source, ledgerPath), storage: 'sqlite' })
  try {
    await sourceStore.save({ projects: [], tasks: [{
      id: 'sqlite-alarm', title: 'Test alarm', description: '', prompt: 'Test command',
      status: 'todo', createdAt: 1, updatedAt: 1, executions: [],
      schedule: { enabled: true, cron: '0 9 * * *', queuedAt: 10 },
    }], evidences: [] })
  } finally {
    await sourceStore.close()
  }
  const migration = new CommunityHomeMigration({ sourceHome: source, targetHome: target, journalPath: journal, desktopVersion: '6.0.0' })
  const result = await migration.prepare()
  assert.equal(result.state, 'TARGET_PREPARED')
  const imported = new HostTaskStoreV3({ path: join(target, ledgerPath), storage: 'sqlite' })
  const retained = new HostTaskStoreV3({ path: join(source, ledgerPath), storage: 'sqlite' })
  try {
    const importedSchedule = (await imported.load()).tasks[0].schedule
    assert.equal(importedSchedule.enabled, false)
    assert.equal(importedSchedule.queuedAt, undefined)
    assert.equal((await retained.load()).tasks[0].schedule.enabled, true)
    const takeover = JSON.parse(await readFile(join(target, 'community', 'migrations', `automation-takeover-${result.transactionId}.json`), 'utf8'))
    assert.deepEqual(takeover.schedules.map(schedule => schedule.taskId), ['sqlite-alarm'])
  } finally {
    await imported.close()
    await retained.close()
  }
})

for (const legacyDesktopVersion of ['3.3.0', '3.4.0', '3.5.0']) {
  test(`migration preserves 3.x user data from ${legacyDesktopVersion}`, async (t) => {
    const { source, target, journal } = await fixture(t)
    await writeCommunitySource(source)
    await mkdir(join(source, 'memory'), { recursive: true })
    await mkdir(join(source, 'prompts'), { recursive: true })
    await writeFile(join(source, 'memory', 'facts.json'), JSON.stringify({ legacyDesktopVersion, fact: 'retained' }))
    await writeFile(join(source, 'prompts', 'personal.md'), `legacy=${legacyDesktopVersion}\n`)
    await writeFile(join(source, COMMUNITY_HOME_MARKER), JSON.stringify({
      schemaVersion: 1,
      owner: 'deepseek-harness-community',
      desktopVersion: legacyDesktopVersion,
    }))

    const migration = new CommunityHomeMigration({
      sourceHome: source,
      targetHome: target,
      journalPath: journal,
      desktopVersion: '4.0.0-rc.1',
    })
    const prepared = await migration.prepare()
    await migration.markPackagesValidated(prepared.transactionId)
    await migration.commitHealthy(prepared.transactionId)

    assert.equal(JSON.parse(await readFile(join(target, 'memory', 'facts.json'), 'utf8')).legacyDesktopVersion, legacyDesktopVersion)
    assert.equal(await readFile(join(target, 'prompts', 'personal.md'), 'utf8'), `legacy=${legacyDesktopVersion}\n`)
    assert.equal((await readFile(join(target, 'sessions', 'one.jsonl'), 'utf8')).includes('session'), true)
    assert.equal((await readFile(join(source, 'sessions', 'one.jsonl'), 'utf8')).includes('session'), true)
    assert.equal(JSON.parse(await readFile(join(target, COMMUNITY_HOME_MARKER), 'utf8')).health, 'verified')
  })
}

test('rollback removes only the pending target owned by the transaction', async (t) => {
  const { source, target, journal } = await fixture(t)
  await writeCommunitySource(source)
  const migration = new CommunityHomeMigration({ sourceHome: source, targetHome: target, journalPath: journal, desktopVersion: '4.0.0' })
  const prepared = await migration.prepare()
  await migration.rollback(prepared.transactionId, 'test-failure')
  await assert.rejects(stat(target), { code: 'ENOENT' })
  assert.equal((await readFile(join(source, 'sessions', 'one.jsonl'), 'utf8')).includes('session'), true)
  await assert.rejects(migration.rollback(prepared.transactionId), /does not own/u)
})

test('a restart resumes the committed v1 journal and rolls back a pending Home after failed validation', async t => {
  const { source, target, journal } = await fixture(t)
  const id = '65fc0a97-c7a7-4eca-8931-a437b424631c'
  const at = '2026-09-14T00:00:00.000Z'
  await writeCommunitySource(source)
  await mkdir(target, { recursive: true })
  const marker = join(target, COMMUNITY_HOME_MARKER)
  await writeFile(marker, JSON.stringify({ schemaVersion: 1, owner: 'deepseek-harness-community',
    health: 'pending', transactionId: id, desktopVersion: '4.0.0', sourceClassification: 'legacy-community' }))
  await writeFile(journal, JSON.stringify({ schemaVersion: 1, id, sourceHome: source, targetHome: target,
    classification: 'legacy-community', migrated: true, sourceRetained: true, desktopVersion: '4.0.0',
    createdAt: at, updatedAt: at, state: 'TARGET_PREPARED', history: [{ state: 'TARGET_PREPARED', at }] }))
  const interruptedWrite = journal + '.9d46d8c6-abb8-41af-8071-40af2f34fdcf.tmp'
  await writeFile(interruptedWrite, '{"state":"COMMITTED"')
  const restarted = new CommunityHomeMigration({ sourceHome: source, targetHome: target, journalPath: journal, desktopVersion: '5.7.0-test.1' })
  assert.equal((await restarted.prepare()).transactionId, id)
  await assert.rejects(restarted.commitHealthy(id), /before package and Runtime validation/u)
  await assert.rejects(restarted.rollback('another-transaction'), /does not own/u)
  assert.equal((await restarted.rollback(id, 'runtime-health-failed')).state, 'PAUSED')
  await assert.rejects(stat(target), { code: 'ENOENT' })
  assert.equal(await readFile(join(source, 'sessions', 'one.jsonl'), 'utf8'), '{"type":"session"}\n')
  const final = JSON.parse(await readFile(journal, 'utf8'))
  assert.deepEqual(final.history.map(entry => entry.state), ['TARGET_PREPARED', 'ROLLING_BACK', 'PAUSED'])
  assert.equal(await readFile(interruptedWrite, 'utf8'), '{"state":"COMMITTED"')
})
