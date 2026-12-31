import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fsPromises, { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import test from 'node:test'
import { parse, stringify } from 'yaml'
import * as installerAcceptance from '../scripts/verify-release-installer.mjs'
import { waitForInstalledUpdate } from '../scripts/installed-update-download-fixture.mjs'
import { assertDisposableInstallerRunner, previousInstallerVersion, verifyPreviousInstallerChecksum } from '../scripts/verify-release-installer.mjs'

test('real updater acceptance waits across asynchronous non-terminal download states', async () => {
  const responses = [{ phase: 'idle' }, { phase: 'downloading' }, { phase: 'ready', version: '6.1.0' }]
  const observed = []
  const page = { async evaluate() {
    const result = responses.shift()
    observed.push(result.phase)
    return result
  } }
  assert.deepEqual(await waitForInstalledUpdate(page, { timeoutMs: 1_000, pollingMs: 1 }), { phase: 'ready', version: '6.1.0' })
  assert.deepEqual(observed, ['idle', 'downloading', 'ready'])
})

test('installed updater acceptance reports terminal failures and incomplete downloads', async () => {
  for (const phase of ['error', 'unavailable']) {
    const status = { phase, version: '6.1.0' }
    assert.equal(await waitForInstalledUpdate({ async evaluate() { return status } }), status)
  }
  const unfinished = { async evaluate() { return { phase: 'downloading' } } }
  await assert.rejects(waitForInstalledUpdate(unfinished, { timeoutMs: 0 }), /did not finish, last phase: downloading/u)
})

test('production Setup retains legacy upgrades and permits exact newer release coverage', () => {
  assert.equal(previousInstallerVersion({}), '4.3.0')
  assert.equal(previousInstallerVersion({ DSH_DESKTOP_PREVIOUS_RELEASE_VERSION: '5.0.0' }), '5.0.0')
  for (const version of ['', '../5.0.0', '05.0.0', '5.0.1-beta.1', 'desktop-v5.0.0']) {
    assert.throws(() => previousInstallerVersion({ DSH_DESKTOP_PREVIOUS_RELEASE_VERSION: version }))
  }
})

test('real Setup acceptance refuses local accounts and non-Windows runners', () => {
  const runner = { GITHUB_ACTIONS: 'true', RUNNER_TEMP: 'C:\\runner\\temp' }
  assert.doesNotThrow(() => assertDisposableInstallerRunner('win32', runner))
  assert.throws(() => assertDisposableInstallerRunner('linux', runner))
  assert.throws(() => assertDisposableInstallerRunner('win32', {}))
  assert.throws(() => assertDisposableInstallerRunner('win32', { ...runner, GITHUB_ACTIONS: 'false' }))
  assert.throws(() => assertDisposableInstallerRunner('win32', { ...runner, RUNNER_TEMP: 'relative' }))
})

test('previous Setup receipt requires exactly one matching filename and streams the installer', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-previous-installer-digest-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const bytes = Buffer.alloc(2 * 1024 * 1024 + 3, 7)
  const digest = createHash('sha256').update(bytes).digest('hex')
  const file = 'DeepSeek-Harness-Desktop-Setup-4.3.0-x64.exe'
  const path = join(directory, file)
  await writeFile(path, bytes)
  const receipt = `${digest}  ${file}\r\n`
  const realRead = fsPromises.readFile
  const reader = t.mock.method(fsPromises, 'readFile', (target, options) => {
    assert.notEqual(target, path, 'installer must be read in bounded chunks')
    return realRead(target, options)
  })
  syncBuiltinESMExports()
  try {
    assert.equal(await verifyPreviousInstallerChecksum(path, receipt), digest)
    assert.equal(await verifyPreviousInstallerChecksum(path, `${digest.toUpperCase()} *${file}\n`), digest)
    await assert.rejects(verifyPreviousInstallerChecksum(path, `${digest}  ${file} \n`), /one exact installer checksum/u)
    await assert.rejects(verifyPreviousInstallerChecksum(path, receipt.replace(file, `${file}.blockmap`)), /one exact installer checksum/u)
    await assert.rejects(verifyPreviousInstallerChecksum(path, receipt.repeat(2)), /one exact installer checksum/u)
    await writeFile(path, 'modified')
    await assert.rejects(verifyPreviousInstallerChecksum(path, receipt), /downloaded installer must match its release receipt/u)
  } finally {
    reader.mock.restore()
    syncBuiltinESMExports()
  }
})

async function upgradeFixture(context) {
  const root = await mkdtemp(join(tmpdir(), 'dsh-setup-preservation-'))
  context.after(() => rm(root, { recursive: true, force: true }))
  const dshHome = join(root, 'old-home')
  const snapshotDirectory = join(root, 'old-home-snapshot')
  const profile = join(dshHome, 'profiles', 'desktop')
  const existingProvider = { apiKey: 'synthetic-existing-key', baseURL: 'https://existing.invalid/v1/' }
  await mkdir(profile, { recursive: true })
  await writeFile(join(profile, 'package.json'), JSON.stringify({ name: 'old-profile', private: true, dependencies: { retained: '1.0.0' } }))
  await writeFile(join(profile, 'cordis.patch.yml'), stringify([
    { id: 'llm-pi-ai', config: { providers: { 'existing-provider': existingProvider } } },
  ]))
  await writeFile(join(dshHome, 'settings.yaml'), stringify({ 'llm-pi-ai': { providers: { 'existing-provider': existingProvider } } }))
  return { root, dshHome, snapshotDirectory, profile, existingProvider }
}

async function uninstallFixture(context) {
  const fixture = await upgradeFixture(context)
  const { snapshot } = await installerAcceptance.verifyInstallerUpgrade({
    ...fixture, install: async () => {}, launch: async () => ({ elapsedMs: 1 }),
  })
  const session = snapshot.files.find(file => /^sessions[\\/]/u.test(file.path))
  assert.ok(session, 'fixture has an actual persisted session')
  const installDirectory = join(fixture.root, 'installed-desktop')
  const paths = [
    join(installDirectory, 'DeepSeek Harness Desktop.exe'),
    join(installDirectory, 'resources', 'app.asar'),
    join(installDirectory, 'Uninstall DeepSeek Harness Desktop.exe'),
  ]
  await mkdir(dirname(paths[1]), { recursive: true })
  for (const file of paths) await writeFile(file, 'synthetic installed payload')
  const settings = join(fixture.dshHome, 'settings.yaml')
  const sentinel = join(fixture.root, 'user-data-sentinel.json')
  const userDataBytes = Buffer.from('user-data-sentinel')
  await writeFile(sentinel, userDataBytes)
  return { ...fixture, hasRegistration: async () => false, installDirectory, paths, settings, session: join(fixture.dshHome, session.path), sentinel, userDataBytes }
}

test('uninstall acceptance waits for detached cleanup of the full application payload', async context => {
  const fixture = await uninstallFixture(context)
  let cleanup
  try {
    const result = await installerAcceptance.verifyInstallerUninstall({
      ...fixture, timeoutMs: 1_000, pollingMs: 2,
      runUninstaller: async () => {
        await rm(fixture.paths[0])
        cleanup = delay(25).then(async () => {
          await Promise.all(fixture.paths.slice(1).map(path => rm(path)))
        })
      },
    })
    assert.equal(result.removedFiles, 3)
    assert.ok(result.preservedHomeFiles.some(file => file.path === 'settings.yaml'))
    assert.ok(result.preservedHomeFiles.some(file => /^sessions\//u.test(file.path)))
    assert.ok(result.preservedHomeFiles.every(file => /^[a-f0-9]{64}$/u.test(file.sha256)))
  } finally {
    await cleanup
  }
})

test('uninstall waits for a delete-pending archive and registration cleanup after the files disappear', async context => {
  const fixture = await uninstallFixture(context)
  const stat = fsPromises.lstat
  let locked = true
  const probe = context.mock.method(fsPromises, 'lstat', async (file, ...args) => {
    if (file === fixture.paths[1] && locked) {
      locked = false
      throw Object.assign(new Error('delete pending'), { code: 'EPERM' })
    }
    return stat(file, ...args)
  })
  syncBuiltinESMExports()
  let checks = 0
  try {
    const result = await installerAcceptance.verifyInstallerUninstall({
      ...fixture, timeoutMs: 2_000, pollingMs: 2,
      runUninstaller: () => Promise.all(fixture.paths.map(file => rm(file))),
      hasRegistration: async () => ++checks === 1,
    })
    assert.equal(locked, false)
    assert.equal(result.removedFiles, 3)
    assert.ok(checks >= 2, 'the next installer must not start while NSIS is clearing registration')
  } finally {
    probe.mock.restore()
    syncBuiltinESMExports()
  }
})

test('uninstall rejects residual registration even with the whole payload removed', async context => {
  const fixture = await uninstallFixture(context)
  await assert.rejects(installerAcceptance.verifyInstallerUninstall({
    ...fixture, timeoutMs: 0, hasRegistration: async () => true,
    runUninstaller: () => Promise.all(fixture.paths.map(file => rm(file))),
  }), /registration remains/iu)
})

test('uninstall acceptance rejects residual payload after the desktop executable is removed', async context => {
  const fixture = await uninstallFixture(context)
  await assert.rejects(installerAcceptance.verifyInstallerUninstall({
    ...fixture, timeoutMs: 0,
    runUninstaller: () => rm(fixture.paths[0]),
  }), /payload remains.*app\.asar/iu)
})

test('uninstall acceptance rejects changes to the current Home or desktop data sentinel', async context => {
  for (const key of ['settings', 'session', 'sentinel']) {
    const fixture = await uninstallFixture(context)
    await assert.rejects(installerAcceptance.verifyInstallerUninstall({
      ...fixture,
      runUninstaller: async () => {
        await Promise.all(fixture.paths.map(path => rm(path)))
        await writeFile(fixture[key], 'unexpected replacement')
      },
    }), /Uninstall must preserve/iu)
  }
})

for (const phase of ['install', 'startup']) {
  for (const lost of ['settings', 'session']) {
    test(`real Setup upgrade acceptance rejects ${lost} loss during ${phase}`, async context => {
      assert.equal(typeof installerAcceptance.verifyInstallerUpgrade, 'function', 'upgrade acceptance must verify the old Home, not only a new profile')
      const fixture = await upgradeFixture(context)
      let launches = 0
      const destroy = async () => {
        if (lost === 'settings') {
          await rm(join(fixture.dshHome, 'settings.yaml'))
          await rm(join(fixture.profile, 'cordis.patch.yml'))
        } else await rm(join(fixture.dshHome, 'sessions'), { recursive: true })
      }
      await assert.rejects(installerAcceptance.verifyInstallerUpgrade({
        ...fixture,
        install: async () => { if (phase === 'install') await destroy() },
        launch: async () => { launches++; if (phase === 'startup') await destroy(); return { elapsedMs: 1 } },
      }), /preserv|missing|ENOENT/iu)
      assert.equal(launches, phase === 'install' ? 0 : 1, 'an installer data loss must fail before a new runtime can recreate the Home')
    })
  }
}

test('upgrade acceptance snapshots actual old Home files and permits semantic settings and session migration', async context => {
  assert.equal(typeof installerAcceptance.verifyInstallerUpgrade, 'function')
  const fixture = await upgradeFixture(context)
  const result = await installerAcceptance.verifyInstallerUpgrade({
    ...fixture,
    install: async () => {
      assert.deepEqual(await readFile(join(fixture.snapshotDirectory, 'profiles', 'desktop', 'package.json')), await readFile(join(fixture.profile, 'package.json')))
      assert.deepEqual(await readFile(join(fixture.snapshotDirectory, 'settings.yaml')), await readFile(join(fixture.dshHome, 'settings.yaml')))
    },
    launch: async () => {
      const legacy = await readFile(join(fixture.dshHome, 'settings.yaml'))
      await writeFile(join(fixture.dshHome, 'settings.yaml.imported'), legacy)
      await writeFile(join(fixture.dshHome, 'settings.yaml'), '# regenerated SDK settings\n{}\n')
      const patch = parse(await readFile(join(fixture.profile, 'cordis.patch.yml'), 'utf8'))
      const custom = patch.find(row => row.config?.providers?.['setup-upgrade-fixture'])
      custom.config.providers['setup-upgrade-fixture'].models[0].input = ['text']
      await writeFile(join(fixture.profile, 'cordis.patch.yml'), `# rewritten by the new SDK\n${stringify(patch)}`)
      await writeFile(join(fixture.profile, 'package.json'), JSON.stringify({ name: 'new-profile', private: true, dependencies: { retained: '2.0.0' } }))
      const logs = (await readdir(join(fixture.dshHome, 'sessions'), { recursive: true })).filter(name => name.endsWith('.jsonl.zstd'))
      assert.equal(logs.length, 1)
      const { readSessionLogText } = await import('../scripts/session-log-fixture.mjs')
      const rows = (await readSessionLogText(join(fixture.dshHome, 'sessions', logs[0]))).trim().split('\n').map(row => JSON.parse(row))
      const { createRequire } = await import('node:module')
      const { pathToFileURL } = await import('node:url')
      const require = createRequire(new URL('../package.json', import.meta.url))
      const base = createRequire(require.resolve('@deepseek-ai/dsh-base/package.json'))
      const { createSessionFormatCatalogWithChildren } = await import(pathToFileURL(base.resolve('@deepseek-ai/dsh-session-format-catalog')).href)
      const catalog = createSessionFormatCatalogWithChildren([])
      const restore = catalog.createRestore(rows[0], { recovery: 'strict', validation: 'current' })
      for (const row of rows.slice(1)) restore.decodeRow(row)
      const migrated = restore.finish()
      const { zstdCompressSync } = await import('node:zlib')
      const sourcePath = join(fixture.dshHome, 'sessions', logs[0])
      const encoded = [catalog.encodeCurrentHeader(migrated.header, migrated.inheritedEventCount), ...migrated.events.map(event => catalog.encodeCurrentEvent(event))]
      await writeFile(join(dirname(sourcePath), 'session.v4.jsonl.zstd'), zstdCompressSync(Buffer.from(encoded.map(row => JSON.stringify(row)).join('\n') + '\n')))
      await rm(sourcePath)
      return { elapsedMs: 17 }
    },
  })
  assert.equal(result.first.elapsedMs, 17)
  assert.equal(result.preservation.installationBytesPreserved, true)
  assert.equal(result.preservation.runtimeDataPreserved, true)
  assert.ok(result.preservation.files.some(file => file.path === 'settings.yaml'))
  assert.equal(result.preservation.sessions.length, 1)
  assert.deepEqual(result.preservation.providerIds.sort(), ['existing-provider', 'setup-upgrade-fixture'])
})

test('a retained imported settings backup cannot hide lost active provider configuration', async context => {
  assert.equal(typeof installerAcceptance.verifyInstallerUpgrade, 'function')
  const fixture = await upgradeFixture(context)
  await assert.rejects(installerAcceptance.verifyInstallerUpgrade({
    ...fixture,
    install: async () => {},
    launch: async () => {
      await writeFile(join(fixture.dshHome, 'settings.yaml.imported'), await readFile(join(fixture.dshHome, 'settings.yaml')))
      await writeFile(join(fixture.dshHome, 'settings.yaml'), '{}\n')
      await writeFile(join(fixture.profile, 'cordis.patch.yml'), '[]\n')
      return { elapsedMs: 1 }
    },
  }), /provider.*preserv|preserv.*provider/iu)
})

test('an installer rewrite is rejected even when provider values remain unchanged', async context => {
  const fixture = await upgradeFixture(context)
  let launched = false
  await assert.rejects(installerAcceptance.verifyInstallerUpgrade({
    ...fixture,
    install: async () => {
      const path = join(fixture.dshHome, 'settings.yaml')
      await writeFile(path, `# installer must not rewrite settings\n${await readFile(path, 'utf8')}`)
    },
    launch: async () => { launched = true; return { elapsedMs: 1 } },
  }), /Setup must preserve old Home bytes/u)
  assert.equal(launched, false)
})

test('startup cannot silently change an existing provider while retaining the verification provider', async context => {
  const fixture = await upgradeFixture(context)
  await assert.rejects(installerAcceptance.verifyInstallerUpgrade({
    ...fixture,
    install: async () => {},
    launch: async () => {
      const path = join(fixture.profile, 'cordis.patch.yml')
      const rows = parse(await readFile(path, 'utf8'))
      rows.push({ id: 'llm-pi-ai', config: { providers: { 'existing-provider': { baseURL: 'https://replaced.invalid/v1/' } } } })
      await writeFile(path, stringify(rows))
      return { elapsedMs: 1 }
    },
  }), /provider existing-provider.baseURL must be preserved/u)
})

test('startup cannot truncate a conversation while retaining its session and message ids', async context => {
  const fixture = await upgradeFixture(context)
  await assert.rejects(installerAcceptance.verifyInstallerUpgrade({
    ...fixture,
    install: async () => {},
    launch: async () => {
      const { readSessionLogText } = await import('../scripts/session-log-fixture.mjs')
      const { zstdCompressSync } = await import('node:zlib')
      const root = join(fixture.dshHome, 'sessions')
      const name = (await readdir(root, { recursive: true })).find(value => value.endsWith('.jsonl.zstd'))
      const path = join(root, name)
      const rows = (await readSessionLogText(path)).trim().split('\n').map(row => JSON.parse(row))
      rows.find(row => row.type === 'user/message').data.content[0].text = 'truncated'
      await writeFile(path, zstdCompressSync(Buffer.from(rows.map(row => JSON.stringify(row)).join('\n') + '\n')))
      return { elapsedMs: 1 }
    },
  }), /session message order and full contents must be preserved/u)
})

function witnessedOldHome() {
  const providerId = 'old-program-provider', credentialRef = 'OLD_PROGRAM_TEST_KEY'
  const sessions = ['A', 'B'].map(letter => ({ id: `old-${letter}`, cwd: '/isolated/project', messages: [
    { type: 'user/message', message: { id: `user-${letter}`, content: [{ type: 'text', text: `Old ${letter}\n完整内容` }] } },
    { type: 'assistant/message', message: { id: `reply-${letter}`, content: [{ type: 'text', text: `Authenticated old reply ${letter}` }] } },
  ] }))
  const snapshot = { providers: { [providerId]: { apiKeyEnv: credentialRef } }, credentials: { refs: { [credentialRef]: 'synthetic-file-key' } }, sessions }
  const witness = { kind: 'installed-runtime', version: '5.1.0', providerId, credentialRef, credentialSource: 'file',
    authenticatedChat: true, readBack: true, workspace: '/isolated/project', sessions: sessions.map((session, index) => ({
      id: session.id, userText: session.messages[0].message.content[0].text,
      replyText: session.messages[1].message.content[0].text, title: `Old ${index}`,
    })) }
  return { snapshot, witness }
}

test('production upgrade requires nonempty authenticated state read back from the exact old executable version', () => {
  assert.equal(typeof installerAcceptance.assertPreviousRuntimeWitness, 'function')
  const { snapshot, witness } = witnessedOldHome()
  assert.doesNotThrow(() => installerAcceptance.assertPreviousRuntimeWitness(witness, snapshot, '5.1.0'))
  for (const invalid of [undefined, { ...witness, version: '5.0.1' }, { ...witness, authenticatedChat: false },
    { ...witness, readBack: false }, { ...witness, credentialSource: 'environment' }, { ...witness, sessions: [] }]) {
    assert.throws(() => installerAcceptance.assertPreviousRuntimeWitness(invalid, snapshot, '5.1.0'))
  }
})

test('old-program proof cannot name invented, empty or different-workspace sessions or missing file credentials', () => {
  assert.equal(typeof installerAcceptance.assertPreviousRuntimeWitness, 'function')
  const { snapshot, witness } = witnessedOldHome()
  for (const invalid of [
    { ...snapshot, sessions: [] },
    { ...snapshot, sessions: snapshot.sessions.map(session => ({ ...session, messages: [] })) },
    { ...snapshot, sessions: snapshot.sessions.map(session => ({ ...session, cwd: '/another-project' })) },
    { ...snapshot, credentials: { refs: {} } },
    { ...snapshot, providers: {} },
    { ...snapshot, sessions: [...snapshot.sessions, { ...snapshot.sessions[0], id: 'unrelated-duplicated-history' }] },
  ]) assert.throws(() => installerAcceptance.assertPreviousRuntimeWitness(witness, invalid, '5.1.0'))
})

test('a missing old-program witness fails before synthetic fixture seeding or current Setup execution', async context => {
  const fixture = await upgradeFixture(context)
  const original = await readFile(join(fixture.profile, 'cordis.patch.yml'))
  let installs = 0
  await assert.rejects(installerAcceptance.verifyInstallerUpgrade({ ...fixture, requirePreviousRuntime: true,
    previousVersion: '5.1.0', install: async () => { installs++ }, launch: async () => ({ elapsedMs: 1 }),
  }), /old|witness|previous/iu)
  assert.equal(installs, 0)
  assert.deepEqual(await readFile(join(fixture.profile, 'cordis.patch.yml')), original)
})

for (const phase of ['install', 'startup']) {
  test(`stored third-party Key deletion during ${phase} fails production upgrade preservation`, async context => {
    const fixture = await upgradeFixture(context)
    const keyPath = join(fixture.dshHome, '.credentials.yaml')
    await writeFile(keyPath, stringify({ version: 1, records: {}, refs: { OLD_PROVIDER_KEY: 'synthetic-retained-key' } }))
    let launches = 0
    await assert.rejects(installerAcceptance.verifyInstallerUpgrade({ ...fixture,
      install: async () => { if (phase === 'install') await rm(keyPath) },
      launch: async () => { launches++; if (phase === 'startup') await rm(keyPath); return { elapsedMs: 1 } },
    }), /credential|preserv|ENOENT/iu)
    assert.equal(launches, phase === 'install' ? 0 : 1)
  })
}

test('old SDK providers stored only in active Home settings participate in the pre-upgrade witness', async context => {
  const fixture = await upgradeFixture(context)
  await writeFile(join(fixture.profile, 'cordis.patch.yml'), '[]\n')
  assert.equal(typeof installerAcceptance.snapshotInstalledUpgradeHome, 'function')
  const snapshot = await installerAcceptance.snapshotInstalledUpgradeHome(fixture.dshHome)
  assert.deepEqual(snapshot.providers['existing-provider'], fixture.existingProvider)
})

test('an imported backup alone is never evidence that an old provider is active', async context => {
  const fixture = await upgradeFixture(context)
  await writeFile(join(fixture.dshHome, 'settings.yaml.imported'), await readFile(join(fixture.dshHome, 'settings.yaml')))
  await writeFile(join(fixture.dshHome, 'settings.yaml'), '{}\n')
  await writeFile(join(fixture.profile, 'cordis.patch.yml'), '[]\n')
  assert.equal(typeof installerAcceptance.snapshotInstalledUpgradeHome, 'function')
  assert.deepEqual((await installerAcceptance.snapshotInstalledUpgradeHome(fixture.dshHome)).providers, {})
})

test('an active Home Cordis provider is captured without manufacturing a profile entry', async context => {
  const fixture = await upgradeFixture(context)
  await writeFile(join(fixture.dshHome, 'settings.yaml'), '{}\n')
  await writeFile(join(fixture.profile, 'cordis.patch.yml'), '[]\n')
  await writeFile(join(fixture.dshHome, 'cordis.patch.yml'), stringify([{ id: 'llm-pi-ai', config: { providers: {
    'root-provider': { apiKeyEnv: 'ROOT_FILE_KEY', baseURL: 'http://127.0.0.1:9/v1' },
  } } }]))
  const snapshot = await installerAcceptance.snapshotInstalledUpgradeHome(fixture.dshHome)
  assert.equal(snapshot.providers['root-provider']?.apiKeyEnv, 'ROOT_FILE_KEY')
})
