import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, parse } from 'node:path'
import test from 'node:test'
import { createDesktopDataMigration } from '../src/desktop-data-migration.mjs'
import { DESKTOP_DATA_LOCATION_FILE, resolveDesktopDataLocation } from '../src/desktop-data-location.mjs'

async function fixture(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'dsh-migration-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  const userData = join(root, 'config')
  const home = join(root, 'old')
  const target = join(root, 'new')
  const program = join(root, 'program')
  await Promise.all([userData, target, program, join(home, 'cache')].map(path => mkdir(path, { recursive: true })))
  const payload = Buffer.from([0, 128, 255, 1])
  await writeFile(join(home, 'cache', 'session'), payload)
  const location = { home, source: 'existing-default', cachePath: join(home, 'cache') }
  const calls = []
  const options = {
    userData, forbidden: [program], choose: async () => target,
    confirm: async () => true, stop: async () => { calls.push('stop') },
    restart: async () => { calls.push('restart') }, relaunch: async () => { calls.push('relaunch') },
  }
  const execute = async migration => {
    await migration.choose(location)
    assert.equal((await migration.preflight(location)).bytes, payload.length)
    return migration.execute(location)
  }
  const resolve = () => resolveDesktopDataLocation({ userData, defaultHome: home, env: {} })
  return { root, home, target, program, location, calls, options, execute, resolve, payload }
}

test('copies and verifies bytes, records the new home and retains the old directory', async t => {
  const f = await fixture(t)
  const transaction = createDesktopDataMigration(f.options)
  assert.deepEqual(await f.execute(transaction), { accepted: true })
  assert.deepEqual(f.calls, ['stop', 'relaunch'])
  assert.deepEqual(await readFile(join(f.target, 'cache', 'session')), f.payload)
  assert.deepEqual(await readFile(join(f.home, 'cache', 'session')), f.payload)
  assert.equal((await f.resolve()).home, f.target)
  const startup = createDesktopDataMigration(f.options)
  assert.equal(await startup.prepareBoot({}), true)
  await startup.finishBoot('ready-full')
  assert.equal((await startup.status(await f.resolve())).phase, 'complete')
})

test('a full Runtime that only reaches fallback readiness restores the previous location', async t => {
  const f = await fixture(t)
  await f.execute(createDesktopDataMigration(f.options))
  const startup = createDesktopDataMigration(f.options)
  assert.equal(await startup.prepareBoot({}), true)
  await startup.finishBoot('ready-builtins')
  assert.equal((await f.resolve()).home, f.home)
  assert.equal((await startup.status(f.location)).phase, 'rolled-back')
  await assert.rejects(readFile(join(f.target, 'cache', 'session')), { code: 'ENOENT' })
  assert.deepEqual(f.calls, ['stop', 'relaunch', 'stop', 'relaunch'])
})

test('restart rolls back when a published selection has an unsupported schema', async t => {
  const f = await fixture(t)
  const selected = join(f.options.userData, DESKTOP_DATA_LOCATION_FILE)
  const previous = Buffer.from(JSON.stringify({
    schemaVersion: 1, owner: 'deepseek-harness-community-desktop', home: f.home,
  }) + '\r\n')
  await writeFile(selected, previous)
  await f.execute(createDesktopDataMigration(f.options))
  const pending = JSON.parse(await readFile(selected, 'utf8'))
  await writeFile(selected, JSON.stringify({ ...pending, schemaVersion: 2 }))

  const recovery = createDesktopDataMigration(f.options)
  assert.equal(await recovery.prepareBoot({}), false)
  assert.deepEqual(await readFile(selected), previous)
  assert.equal((await f.resolve()).home, f.home)
  assert.equal((await recovery.status(f.location)).phase, 'rolled-back')
  assert.deepEqual(await readFile(join(f.home, 'cache', 'session')), f.payload)
})

test('an interrupted verification is rolled back at the next launch', async t => {
  const f = await fixture(t)
  await f.execute(createDesktopDataMigration(f.options))
  assert.equal(await createDesktopDataMigration(f.options).prepareBoot({}), true)
  assert.equal(await createDesktopDataMigration(f.options).prepareBoot({}), false)
  assert.equal((await f.resolve()).home, f.home)
})

for (const change of ['edited session', 'new file']) {
  test('interrupted verification retains destination data: ' + change, async t => {
    const f = await fixture(t)
    await f.execute(createDesktopDataMigration(f.options))
    assert.equal(await createDesktopDataMigration(f.options).prepareBoot({}), true)
    const path = join(f.target, 'cache', change === 'edited session' ? 'session' : 'after-copy')
    const latest = Buffer.from([4, 3, 2, 1])
    await writeFile(path, latest)
    const recovery = createDesktopDataMigration(f.options)
    assert.equal(await recovery.prepareBoot({}), false)
    assert.equal((await f.resolve()).home, f.home)
    assert.deepEqual(await readFile(join(f.home, 'cache', 'session')), f.payload)
    assert.deepEqual(await readFile(path), latest)
    assert.equal((await recovery.status(f.location)).cleanupIncomplete, true)
  })
}

test('resumes interrupted rollback without overwriting files created at the destination', async t => {
  const f = await fixture(t)
  await f.execute(createDesktopDataMigration(f.options))
  assert.equal(await createDesktopDataMigration(f.options).prepareBoot({}), true)
  const record = JSON.parse(await readFile(join(f.options.userData, 'desktop-data-migration.json')))
  const parked = join(f.root, '.dsh-rollback-' + record.id)
  await writeFile(join(f.target, 'cache', 'session'), 'first boot')
  await rename(f.target, parked)
  await mkdir(f.target)
  await writeFile(join(f.target, 'external'), 'keep')
  const recovery = createDesktopDataMigration(f.options)
  assert.equal(await recovery.prepareBoot({}), false)
  assert.equal((await f.resolve()).home, f.home)
  assert.equal(await readFile(join(f.target, 'external'), 'utf8'), 'keep')
  assert.equal(await readFile(join(parked, 'cache', 'session'), 'utf8'), 'first boot')
  assert.equal((await recovery.status(f.location)).cleanupIncomplete, true)
})

test('a failure after stopping restarts the original Runtime', async t => {
  const f = await fixture(t)
  const migration = createDesktopDataMigration({ ...f.options, relaunch: async () => { throw Error('launch failed') } })
  await assert.rejects(f.execute(migration), /launch failed/)
  assert.equal((await f.resolve()).home, f.home)
  assert.deepEqual(f.calls, ['stop', 'restart'])
  await assert.rejects(readFile(join(f.target, 'cache', 'session')), { code: 'ENOENT' })
})

test('rejects environment overrides and unsafe targets', async t => {
  const f = await fixture(t)
  const locked = { ...f.location, source: 'environment' }
  const migration = createDesktopDataMigration(f.options)
  assert.equal((await migration.status(locked)).canMigrate, false)
  assert.equal(await migration.choose(locked), null)
  await assert.rejects(migration.preflight(locked), /DSH_HOME/)
  const alias = join(f.root, 'linked')
  await symlink(f.target, alias, 'junction')
  await writeFile(join(f.target, 'unrelated'), 'keep me')
  const badTargets = [f.home, join(f.home, 'nested'), parse(f.root).root, f.program, 'relative', alias, f.target]
  for (const path of badTargets) {
    const migration = createDesktopDataMigration({ ...f.options, choose: async () => path })
    await migration.choose(f.location)
    await assert.rejects(migration.preflight(f.location))
  }
  assert.deepEqual(f.calls, [])
  assert.equal(await readFile(join(f.target, 'unrelated'), 'utf8'), 'keep me')
})

test('recreates profile junctions without copying the linked directory', async t => {
  const f = await fixture(t)
  const outside = join(f.root, 'sdk')
  await mkdir(outside)
  await writeFile(join(outside, 'module'), 'linked runtime')
  await symlink(outside, join(f.home, 'profile-dependency'), 'junction')
  await symlink(join(f.home, 'cache'), join(f.home, 'linked-cache'), 'junction')
  await f.execute(createDesktopDataMigration(f.options))
  assert.equal(await readFile(join(f.target, 'profile-dependency', 'module'), 'utf8'), 'linked runtime')
  await writeFile(join(f.target, 'cache', 'session'), 'new data')
  assert.equal(await readFile(join(f.target, 'linked-cache', 'session'), 'utf8'), 'new data')
  assert.deepEqual(await readFile(join(f.home, 'cache', 'session')), f.payload)
})

test('rollback cleans an unchanged copy with relocated junctions and leaves linked files intact', async t => {
  const f = await fixture(t)
  await symlink(join(f.home, 'cache'), join(f.home, 'linked-cache'), 'junction')
  await symlink(f.program, join(f.home, 'external-directory'), 'junction')
  await writeFile(join(f.program, 'external-file'), 'unchanged')
  await f.execute(createDesktopDataMigration(f.options))
  const startup = createDesktopDataMigration(f.options)
  assert.equal(await startup.prepareBoot({}), true)
  await startup.finishBoot('failed')
  assert.equal((await startup.status(f.location)).cleanupIncomplete, false)
  await assert.rejects(readFile(join(f.target, 'cache', 'session')), { code: 'ENOENT' })
  assert.deepEqual(await readFile(join(f.home, 'linked-cache', 'session')), f.payload)
  assert.equal(await readFile(join(f.program, 'external-file'), 'utf8'), 'unchanged')
})

test('quarantines truncated or NUL-filled migration journal during prepareBoot without throwing', async t => {
  const f = await fixture(t)
  await writeFile(join(f.options.userData, 'desktop-data-migration.json'), Buffer.alloc(64, 0))
  const startup = createDesktopDataMigration(f.options)
  assert.equal(await startup.prepareBoot({}), false)
  const { readdir } = await import('node:fs/promises')
  const files = await readdir(f.options.userData)
  assert.ok(files.some(name => name.startsWith('desktop-data-migration.json.corrupt-')))
})

for (const damage of ['missing target', 'unreadable previous selection']) {
  test('restart preserves the active Home when migration history is incomplete: ' + damage, async t => {
    const f = await fixture(t)
    const selected = join(f.options.userData, 'desktop-data-location.json')
    const previous = JSON.stringify({ schemaVersion: 1, owner: 'deepseek-harness-community-desktop', home: f.home })
    await writeFile(selected, previous)
    await f.execute(createDesktopDataMigration(f.options))
    const saved = await readFile(selected)
    const journal = join(f.options.userData, 'desktop-data-migration.json')
    const record = JSON.parse(await readFile(journal))
    record.phase = 'booting'
    if (damage === 'missing target') delete record.target
    else record.previous = Buffer.from('{"schemaVersion":').toString('base64')
    await writeFile(journal, JSON.stringify(record))
    assert.equal(await createDesktopDataMigration(f.options).prepareBoot({}), false)
    assert.deepEqual(await readFile(selected), saved)
    assert.equal((await f.resolve()).home, f.target)
    assert.deepEqual(await readFile(join(f.home, 'cache', 'session')), f.payload)
    assert.deepEqual(await readFile(join(f.target, 'cache', 'session')), f.payload)
    await assert.rejects(readFile(journal), { code: 'ENOENT' })
  })
}
