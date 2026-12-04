import assert from 'node:assert/strict'
import { mkdirSync, renameSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { parse } from 'yaml'
import { withFileLock } from '../src/atomic-write-adapter.mjs'
import { applyQqBotProfileEnabled } from '../src/extensions/qqbot-profile-patch.mjs'

import {
  QQBOT_PATCH_END,
  QQBOT_PATCH_START,
  QqBotBindingService,
  QqBotCredentialStore,
  maskAppId,
  mergeQqBotPatch,
  readQqBotPatchEnabled,
  setQqBotProfileEnabled,
} from '../src/extensions/qqbot.mjs'

const tick = () => new Promise((resolve) => setImmediate(resolve))

function createBindingService({ setProfileEnabled, ...options }) {
  options.applyProfileEnabled ??= async enabled => {
    if (await setProfileEnabled(enabled)) return () => setProfileEnabled(!enabled)
  }
  const store = options.credentialStore
  if (store.runMutation) return new QqBotBindingService(options)
  let stored = options.initialCredentials
  async function write(next) {
    if (next === undefined) await store.clear()
    else await store.save(next)
    stored = next
  }
  return new QqBotBindingService({
    ...options,
    credentialStore: {
      runMutation: perform => perform(async next => {
        const previous = stored
        await write(next)
        return () => write(previous)
      }),
    },
  })
}

test('QQ Bot patch state is isolated and preserves every other managed section', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-desktop-qqbot-patch-'))
  const profileDir = join(root, 'profiles', 'desktop')
  const patchPath = join(profileDir, 'cordis.patch.yml')
  const original = '# --- dsh-desktop managed (auto-generated; do not edit) ---\n- id: desktop\n# --- end dsh-desktop managed ---\n\n- id: community\n'
  try {
    await mkdir(profileDir, { recursive: true })
    await writeFile(patchPath, original)
    await setQqBotProfileEnabled({ profileDir, enabled: false })
    let content = await readFile(patchPath, 'utf8')
    assert.match(content, /id: im-qqbot\n  disabled: true/u)
    assert.equal(readQqBotPatchEnabled(content), false)
    assert.match(content, /id: community/u)
    await setQqBotProfileEnabled({ profileDir, enabled: true })
    content = await readFile(patchPath, 'utf8')
    assert.match(content, /id: im-qqbot\n  disabled: false/u)
    assert.equal(readQqBotPatchEnabled(content), true)
    assert.equal(content.split(QQBOT_PATCH_START).length - 1, 1)
    assert.equal(mergeQqBotPatch(content, true), content)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('QQ Bot waits for another patch writer and merges its committed settings', async t => {
  const profileDir = await mkdtemp(join(tmpdir(), 'dsh-desktop-qqbot-patch-lock-'))
  t.after(() => rm(profileDir, { recursive: true, force: true }))
  const patchPath = join(profileDir, 'cordis.patch.yml')
  await writeFile(patchPath, '- id: original-plugin\n')
  let binding
  await withFileLock(patchPath, async () => {
    binding = setQqBotProfileEnabled({ profileDir, enabled: true })
    const publishedEarly = await Promise.race([binding.then(() => true), delay(100, false)])
    await writeFile(patchPath, '- id: original-plugin\n- id: migrated-plugin\n')
    assert.equal(publishedEarly, false)
  })
  assert.equal(await binding, true)
  const patch = await readFile(patchPath, 'utf8')
  assert.equal(readQqBotPatchEnabled(patch), true)
  assert.match(patch, /id: migrated-plugin/u)
})

async function failingBindingWithProfile(t, original, editDuringRestart) {
  const profileDir = await mkdtemp(join(tmpdir(), 'dsh-qqbot-profile-rollback-'))
  t.after(() => rm(profileDir, { recursive: true, force: true }))
  const patchPath = join(profileDir, 'cordis.patch.yml')
  if (original !== undefined) await writeFile(patchPath, original)
  let connector
  let restarts = 0
  const failure = Promise.withResolvers()
  const service = createBindingService({
    credentialStore: { save: async () => {}, clear: async () => {} },
    startQrConnect: value => { connector = value; return () => {} },
    applyProfileEnabled: enabled => applyQqBotProfileEnabled({ profileDir, enabled }),
    setRuntimeCredentials: () => {},
    restartRuntime: async () => {
      if (++restarts !== 1) return
      await editDuringRestart?.(patchPath)
      throw new Error('synthetic runtime restart failed')
    },
  })
  service.on('event', event => { if (event.type === 'error') failure.resolve(event.error) })
  service.start()
  connector.onSuccess([{ appId: 'fixture', appSecret: 'synthetic' }])
  const error = await failure.promise
  assert.match(error, /synthetic runtime restart failed/u)
  return { patchPath, error }
}

test('a failed bind restores the exact existing QQ patch even when it was already enabled', async t => {
  const original = [QQBOT_PATCH_START, '- id: im-qqbot', '  disabled: false # existing enablement',
    QQBOT_PATCH_END, '- id: community', ''].join('\r\n')
  const { patchPath } = await failingBindingWithProfile(t, original)
  assert.equal(await readFile(patchPath, 'utf8'), original)
})

test('a failed bind removes the QQ patch file it created when there was no previous file', async t => {
  const { patchPath } = await failingBindingWithProfile(t, undefined)
  await assert.rejects(readFile(patchPath), { code: 'ENOENT' })
})

test('QQ patch rollback preserves a concurrent change to an unrelated plugin', async t => {
  const original = [QQBOT_PATCH_START, '- id: im-qqbot', '  disabled: true # retain original',
    QQBOT_PATCH_END, '- id: community', '  config:', '    value: old', ''].join('\n')
  const originalWithLaterChange = original.replace('value: old', 'value: new')
  const { patchPath } = await failingBindingWithProfile(t, original, async path => {
    const current = await readFile(path, 'utf8')
    await writeFile(path, current.replace('value: old', 'value: new'))
  })
  assert.equal(await readFile(patchPath, 'utf8'), originalWithLaterChange)
})

test('QQ patch rollback accepts the separator its own publication added', async t => {
  const original = '- id: first-plugin'
  const { patchPath } = await failingBindingWithProfile(t, original, async path => {
    const current = await readFile(path, 'utf8')
    await writeFile(path, current.replace('first-plugin', 'renamed-plugin'))
  })
  const saved = await readFile(patchPath, 'utf8')
  assert.deepEqual(parse(saved), [{ id: 'renamed-plugin' }])
  assert.equal(readQqBotPatchEnabled(saved), undefined)
})

test('QQ patch publication leaves shared anchors before existing YAML aliases', async t => {
  const profileDir = await mkdtemp(join(tmpdir(), 'dsh-qqbot-patch-alias-'))
  t.after(() => rm(profileDir, { recursive: true, force: true }))
  const patchPath = join(profileDir, 'cordis.patch.yml')
  const original = [QQBOT_PATCH_START, '- id: im-qqbot', '  disabled: true', '  config:',
    '    attributes: &shared { role: existing }', QQBOT_PATCH_END, '- id: dependent',
    '  config: *shared', ''].join('\n')
  await writeFile(patchPath, original)
  const rollback = await applyQqBotProfileEnabled({ profileDir, enabled: true })
  const published = await readFile(patchPath, 'utf8')
  assert.equal(readQqBotPatchEnabled(published), true)
  assert.deepEqual(parse(published).find(row => row.id === 'dependent').config, { role: 'existing' })
  await rollback()
  assert.equal(await readFile(patchPath, 'utf8'), original)
})

test('QQ patch rollback restores the original BOM without discarding a later edit', async t => {
  const original = '\uFEFF' + [QQBOT_PATCH_START, '- id: im-qqbot', '  disabled: true',
    QQBOT_PATCH_END, '- id: original-plugin', ''].join('\n')
  const { patchPath } = await failingBindingWithProfile(t, original, async path => {
    const current = await readFile(path, 'utf8')
    await writeFile(path, current.replace('original-plugin', 'later-plugin'))
  })
  assert.equal(await readFile(patchPath, 'utf8'), original.replace('original-plugin', 'later-plugin'))
})

test('QQ patch publication preserves an enabled flag shared by an unrelated alias', async t => {
  const profileDir = await mkdtemp(join(tmpdir(), 'dsh-qqbot-patch-shared-flag-'))
  t.after(() => rm(profileDir, { recursive: true, force: true }))
  const patchPath = join(profileDir, 'cordis.patch.yml')
  const original = [QQBOT_PATCH_START, '- id: im-qqbot', '  disabled: &shared true',
    QQBOT_PATCH_END, '- id: dependent', '  disabled: *shared', ''].join('\n')
  await writeFile(patchPath, original)
  await assert.rejects(applyQqBotProfileEnabled({ profileDir, enabled: true }), /flag is shared/u)
  assert.equal(await readFile(patchPath, 'utf8'), original)
})

test('QQ patch publication rejects a malformed row outside an anchored QQ section', async t => {
  const profileDir = await mkdtemp(join(tmpdir(), 'dsh-qqbot-invalid-anchored-patch-'))
  t.after(() => rm(profileDir, { recursive: true, force: true }))
  const patchPath = join(profileDir, 'cordis.patch.yml')
  const original = [QQBOT_PATCH_START, '- id: im-qqbot', '  disabled: true',
    '  config: &shared { source: fixture }', QQBOT_PATCH_END, '- id: dependent', '  config: *shared',
    '- id: broken', '  config: [', ''].join('\n')
  await writeFile(patchPath, original)
  await assert.rejects(applyQqBotProfileEnabled({ profileDir, enabled: true }), /valid YAML sequence/u)
  assert.equal(await readFile(patchPath, 'utf8'), original)
})

test('QQ patch publication declines to change an alias of the whole QQ row', async t => {
  const profileDir = await mkdtemp(join(tmpdir(), 'dsh-qqbot-shared-row-'))
  t.after(() => rm(profileDir, { recursive: true, force: true }))
  const patchPath = join(profileDir, 'cordis.patch.yml')
  const original = [QQBOT_PATCH_START, '- &shared', '  id: im-qqbot', '  disabled: true',
    QQBOT_PATCH_END, '- id: dependent', '  config: *shared', ''].join('\n')
  await writeFile(patchPath, original)
  await assert.rejects(applyQqBotProfileEnabled({ profileDir, enabled: true }), /flag is shared/u)
  assert.equal(await readFile(patchPath, 'utf8'), original)
})

test('QQ patch publication preserves a chained alias of the QQ flag', async t => {
  const profileDir = await mkdtemp(join(tmpdir(), 'dsh-qqbot-chained-alias-'))
  t.after(() => rm(profileDir, { recursive: true, force: true }))
  const patchPath = join(profileDir, 'cordis.patch.yml')
  const original = [QQBOT_PATCH_START, '- id: im-qqbot', '  disabled: &flag true',
    '  config: &settings', '    enabled: *flag', QQBOT_PATCH_END, '- id: dependent',
    '  config: *settings', ''].join('\n')
  await writeFile(patchPath, original)
  await assert.rejects(applyQqBotProfileEnabled({ profileDir, enabled: true }), /flag is shared/u)
  assert.equal(await readFile(patchPath, 'utf8'), original)
})

test('QQ patch rollback refuses to overwrite a newer edit within the owned section', async t => {
  const original = [QQBOT_PATCH_START, '- id: im-qqbot', '  disabled: true', QQBOT_PATCH_END,
    '- id: community', ''].join('\n')
  let edited
  const { patchPath, error } = await failingBindingWithProfile(t, original, async path => {
    const current = await readFile(path, 'utf8')
    edited = current.replace('  disabled: false\n', '  disabled: false\n  config:\n    keep: later-edit\n')
    assert.notEqual(edited, current)
    await writeFile(path, edited)
  })
  assert.equal(await readFile(patchPath, 'utf8'), edited)
  assert.match(error, /QQ Bot profile patch changed after activation/u)
})

test('QQ patch rollback preserves edits when the former block position is ambiguous', async t => {
  const original = ['- id: before', QQBOT_PATCH_START, '- id: im-qqbot', '  disabled: true',
    QQBOT_PATCH_END, '- id: after', ''].join('\n')
  let edited
  const { patchPath, error } = await failingBindingWithProfile(t, original, async path => {
    const current = await readFile(path, 'utf8')
    edited = current.replace('- id: after\n', '- id: inserted\n- id: after\n')
    await writeFile(path, edited)
  })
  assert.equal(await readFile(patchPath, 'utf8'), edited)
  assert.match(error, /QQ Bot profile patch changed after activation/u)
})

test('QQ patch rollback preserves a new YAML alias into the published section', async t => {
  const original = [QQBOT_PATCH_START, '- id: im-qqbot', '  disabled: true', '  config:',
    '    attributes: &qq_attributes { label: demo }', QQBOT_PATCH_END, '- id: other', ''].join('\n')
  let edited
  const { patchPath, error } = await failingBindingWithProfile(t, original, async path => {
    edited = await readFile(path, 'utf8') + '- id: later\n  config: *qq_attributes\n'
    await writeFile(path, edited)
  })
  assert.equal(await readFile(patchPath, 'utf8'), edited)
  assert.match(error, /QQ Bot profile patch changed after activation/u)
})

test('credential store encrypts the complete payload and never persists plaintext', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-desktop-qqbot-store-'))
  const path = join(root, 'qqbot.json')
  const safeStorage = {
    isEncryptionAvailable: () => true,
    encryptString: (value) => Buffer.from(`protected:${Buffer.from(value).toString('base64')}`),
    decryptString: (value) => Buffer.from(value.toString().slice('protected:'.length), 'base64').toString(),
  }
  const store = new QqBotCredentialStore({ path, safeStorage })
  try {
    await store.save({ appId: '123456789', appSecret: 'top-secret-value' })
    const disk = await readFile(path, 'utf8')
    const legacyPayload = safeStorage.encryptString('{"appId":"123456789","appSecret":"top-secret-value"}').toString('base64')
    assert.equal(disk, JSON.stringify({ version: 1, payload: legacyPayload }, null, 2) + '\n')
    assert.doesNotMatch(disk, /123456789|top-secret-value/u)
    assert.deepEqual(await store.load(), { appId: '123456789', appSecret: 'top-secret-value' })
    await store.clear()
    assert.equal(await store.load(), undefined)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('QQ credential-store errors omit corrupted decrypted content', async t => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-qqbot-credential-error-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const path = join(root, 'qqbot.json')
  await writeFile(path, '{"version":1,"payload":"Zml4dHVyZQ=="}')
  const store = new QqBotCredentialStore({ path, safeStorage: {
    isEncryptionAvailable: () => true,
    decryptString: () => { throw new Error('synthetic-unparseable-private-value') },
  } })
  await assert.rejects(store.load(), error =>
    /QQ Bot credential store is invalid/u.test(error.message)
    && !String(error.stack).includes('synthetic-unparseable-private-value')
    && error.cause === undefined)
})

test('QQ credential save and clear wait for the shared file writer in request order', async t => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-qqbot-credential-lock-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const path = join(root, 'qqbot.json')
  const safeStorage = {
    isEncryptionAvailable: () => true,
    encryptString: value => Buffer.from(value),
  }
  const one = new QqBotCredentialStore({ path, safeStorage })
  const two = new QqBotCredentialStore({ path, safeStorage })
  let operations
  let early
  await withFileLock(path, async () => {
    operations = [
      one.save({ appId: 'fixture', appSecret: 'synthetic' }),
      two.clear(),
    ]
    early = await Promise.race([Promise.all(operations).then(() => true), delay(100, false)])
  })
  await Promise.all(operations)
  assert.equal(early, false)
  await assert.rejects(readFile(path), { code: 'ENOENT' })
})

test('a queued QQ credential save snapshots its caller arguments', async t => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-qqbot-credential-input-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const path = join(root, 'qqbot.json')
  const store = new QqBotCredentialStore({ path, safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: value => Buffer.from(value),
    decryptString: value => value.toString(),
  } })
  const submitted = { appId: 'original', appSecret: 'synthetic-original' }
  const saving = store.save(submitted)
  submitted.appId = 'changed'
  submitted.appSecret = 'synthetic-changed'
  await saving
  assert.deepEqual(await store.load(), { appId: 'original', appSecret: 'synthetic-original' })
})

test('a committed QQ credential save stays successful if removing its write lock fails', async t => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-qqbot-credential-lock-release-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const path = join(root, 'qqbot.json')
  const store = new QqBotCredentialStore({ path, safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString(value) {
      renameSync(path + '.lock', path + '.held')
      mkdirSync(path + '.lock')
      return Buffer.from(value)
    },
    decryptString: value => value.toString(),
  } })
  const credentials = { appId: 'fixture', appSecret: 'synthetic' }
  await store.save(credentials)
  assert.deepEqual(await store.load(), credentials)
})

test('binding service publishes a QR image, saves credentials, enables the profile, and restarts', async () => {
  let callbacks
  const calls = []
  const events = []
  const service = createBindingService({
    credentialStore: { save: async (value) => calls.push(['save', value]), clear: async () => {} },
    startQrConnect: (value, options) => {
      callbacks = value
      assert.equal(options.displayQrCodeToConsole, false)
      return () => calls.push(['stop'])
    },
    renderQr: async (url) => `data:image/png;base64,${Buffer.from(url).toString('base64')}`,
    setProfileEnabled: async (enabled) => calls.push(['profile', enabled]),
    setRuntimeCredentials: (value) => calls.push(['runtime', value]),
    restartRuntime: async () => calls.push(['restart']),
  })
  service.on('event', (event) => events.push(event))

  assert.equal(service.start().binding, true)
  callbacks.onQrDisplayed('https://example.test/qr')
  await tick()
  assert.match(service.status().qrImage, /^data:image\/png;base64,/u)
  callbacks.onSuccess([{ appId: '123456789', appSecret: 'never-rendered' }])
  await tick()
  await tick()

  assert.deepEqual(service.status(), { bound: true, binding: false, pending: false, appId: '12*****89', qrImage: undefined })
  assert.deepEqual(calls.map(([name]) => name), ['save', 'profile', 'runtime', 'restart'])
  assert.equal(events.some((event) => JSON.stringify(event).includes('never-rendered')), false)
  assert.equal(events.at(-1).type, 'bound')
})

test('binding cancellation ignores the connector failure callback and unbind clears state', async () => {
  let callbacks
  let stopped = false
  const calls = []
  const service = createBindingService({
    initialCredentials: undefined,
    credentialStore: { save: async () => {}, clear: async () => calls.push('clear') },
    startQrConnect: (value) => {
      callbacks = value
      return () => {
        stopped = true
        callbacks.onFailure(new Error('canceled by connector'))
      }
    },
    renderQr: async () => 'data:image/png;base64,qr',
    setProfileEnabled: async (enabled) => calls.push(`profile:${enabled}`),
    setRuntimeCredentials: (value) => calls.push(`runtime:${String(value)}`),
    restartRuntime: async () => calls.push('restart'),
  })
  service.start()
  assert.equal(service.cancel().binding, false)
  assert.equal(stopped, true)

  const boundService = new QqBotBindingService({
    initialCredentials: { appId: 'abcd1234', appSecret: 'secret' },
    credentialStore: service.credentialStore,
    startQrConnect: service.startQrConnect,
    applyProfileEnabled: service.applyProfileEnabled,
    setRuntimeCredentials: service.setRuntimeCredentials,
    restartRuntime: service.restartRuntime,
  })
  assert.equal((await boundService.unbind()).bound, false)
  assert.deepEqual(calls, ['clear', 'profile:false', 'runtime:undefined', 'restart'])
  assert.equal(maskAppId('abcd1234'), 'ab****34')
})

test('binding cancellation stops a connector that finishes loading later', async () => {
  let releaseConnector
  let stopped = 0
  const service = createBindingService({
    credentialStore: { save: async () => {}, clear: async () => {} },
    startQrConnect: async () => {
      await new Promise((resolve) => { releaseConnector = resolve })
      return () => { stopped += 1 }
    },
    setProfileEnabled: async () => {},
    setRuntimeCredentials: () => {},
    restartRuntime: async () => {},
  })

  assert.equal(service.start().binding, true)
  assert.equal(service.cancel().binding, false)
  releaseConnector()
  await tick()

  assert.equal(stopped, 1)
  assert.deepEqual(service.status(), {
    bound: false,
    binding: false,
    pending: false,
    appId: undefined,
    qrImage: undefined,
  })
})

test('an asynchronously loaded connector still publishes QR state', async () => {
  let callbacks
  const service = createBindingService({
    credentialStore: { save: async () => {}, clear: async () => {} },
    startQrConnect: async (value) => {
      await tick()
      callbacks = value
      return () => {}
    },
    renderQr: async () => 'data:image/png;base64,lazy',
    setProfileEnabled: async () => {},
    setRuntimeCredentials: () => {},
    restartRuntime: async () => {},
  })

  assert.equal(service.start().binding, true)
  await tick()
  await tick()
  callbacks.onQrDisplayed('https://example.test/lazy-qr')
  await tick()

  assert.equal(service.status().qrImage, 'data:image/png;base64,lazy')
  service.cancel()
})

test('a connector that fails synchronously cannot publish waiting after the error', () => {
  let stopped = 0
  const events = []
  const service = createBindingService({
    credentialStore: { save: async () => {}, clear: async () => {} },
    startQrConnect: (callbacks) => {
      callbacks.onFailure(new Error('connector startup failed'))
      return () => { stopped += 1 }
    },
    setProfileEnabled: async () => {},
    setRuntimeCredentials: () => {},
    restartRuntime: async () => {},
  })
  service.on('event', (event) => events.push(event))

  assert.equal(service.start().binding, false)
  assert.equal(stopped, 1)
  assert.equal(events.at(-1).type, 'error')
  assert.match(events.at(-1).error, /connector startup failed/u)
})

test('unbind is serialized after an in-flight credential save', async () => {
  let callbacks
  let releaseSave
  let connectorStarts = 0
  let pendingDuringUnbind
  const calls = []
  const service = createBindingService({
    credentialStore: {
      save: async () => {
        calls.push('save')
        await new Promise((resolve) => { releaseSave = resolve })
      },
      clear: async () => calls.push('clear'),
    },
    startQrConnect: (value) => {
      connectorStarts += 1
      callbacks = value
      return () => {}
    },
    setProfileEnabled: async (enabled) => {
      if (!enabled) pendingDuringUnbind = service.status().pending
      return calls.push(`profile:${enabled}`)
    },
    setRuntimeCredentials: (value) => calls.push(`runtime:${value ? 'set' : 'clear'}`),
    restartRuntime: async () => calls.push('restart'),
  })

  service.start()
  callbacks.onSuccess([{ appId: '123456789', appSecret: 'secret' }])
  assert.equal(service.status().pending, true)
  service.start()
  assert.equal(connectorStarts, 1)
  const unbinding = service.unbind()
  await tick()
  assert.deepEqual(calls, ['save'])
  releaseSave()
  assert.equal((await unbinding).bound, false)
  assert.equal(pendingDuringUnbind, true)
  assert.deepEqual(calls, [
    'save',
    'profile:true',
    'runtime:set',
    'restart',
    'clear',
    'profile:false',
    'runtime:clear',
    'restart',
  ])
})

test('a successful QQ connector callback snapshots its submitted credentials', async () => {
  let callbacks
  let saved
  const service = createBindingService({
    credentialStore: { save: async value => { saved = value }, clear: async () => {} },
    startQrConnect: value => { callbacks = value; return () => {} },
    setProfileEnabled: async () => true,
    setRuntimeCredentials: () => {},
    restartRuntime: async () => {},
  })
  const result = Promise.withResolvers()
  service.on('event', event => {
    if (event.type === 'bound' || event.type === 'error') result.resolve(event.type)
  })
  service.start()
  const submitted = [{ appId: 'original', appSecret: 'synthetic-original' }]
  callbacks.onSuccess(submitted)
  submitted[0].appSecret = 'synthetic-changed'
  submitted.length = 0
  assert.equal(await result.promise, 'bound')
  assert.deepEqual(saved, { appId: 'original', appSecret: 'synthetic-original' })
})

test('an unbind requested during the saving event queues behind the binding', async () => {
  const calls = []
  let callbacks
  let unbinding
  const service = createBindingService({
    credentialStore: { save: async () => calls.push('save'), clear: async () => calls.push('clear') },
    startQrConnect: value => { callbacks = value; return () => {} },
    setProfileEnabled: async enabled => calls.push(`profile:${enabled}`),
    setRuntimeCredentials: () => {},
    restartRuntime: async () => {},
  })
  service.on('event', event => {
    if (event.type === 'saving') unbinding = service.unbind()
  })
  service.start()
  callbacks.onSuccess([{ appId: 'fixture', appSecret: 'synthetic' }])
  assert.equal((await unbinding).bound, false)
  assert.deepEqual(calls, ['save', 'profile:true', 'clear', 'profile:false'])
})

test('binding restart failure rolls back credentials, profile state, and runtime environment', async () => {
  let callbacks
  let restarts = 0
  const calls = []
  const events = []
  const service = createBindingService({
    credentialStore: {
      save: async (value) => calls.push(['save', value]),
      clear: async () => calls.push(['clear']),
    },
    startQrConnect: (value) => { callbacks = value; return () => {} },
    setProfileEnabled: async (enabled) => { calls.push(['profile', enabled]); return true },
    setRuntimeCredentials: (value) => calls.push(['runtime', value]),
    restartRuntime: async () => {
      restarts += 1
      calls.push(['restart', restarts])
      if (restarts === 1) throw new Error('new runtime failed')
    },
  })
  service.on('event', (event) => events.push(event))

  service.start()
  callbacks.onSuccess([{ appId: '123456789', appSecret: 'secret' }])
  await tick()
  await tick()
  await tick()

  assert.deepEqual(calls.map(([name, value]) => [name, name === 'runtime' ? Boolean(value) : value]), [
    ['save', { appId: '123456789', appSecret: 'secret' }],
    ['profile', true],
    ['runtime', true],
    ['restart', 1],
    ['runtime', false],
    ['profile', false],
    ['clear', undefined],
    ['restart', 2],
  ])
  assert.equal(service.status().bound, false)
  assert.equal(service.status().pending, false)
  assert.equal(events.at(-1).type, 'error')
  assert.match(events.at(-1).error, /new runtime failed/u)
})

test('unbind restart failure restores the previous bound state', async () => {
  const credentials = { appId: 'abcd1234', appSecret: 'secret' }
  let restarts = 0
  const calls = []
  const service = createBindingService({
    initialCredentials: credentials,
    credentialStore: {
      save: async (value) => calls.push(['save', value]),
      clear: async () => calls.push(['clear']),
    },
    startQrConnect: () => () => {},
    setProfileEnabled: async (enabled) => { calls.push(['profile', enabled]); return true },
    setRuntimeCredentials: (value) => calls.push(['runtime', value]),
    restartRuntime: async () => {
      restarts += 1
      calls.push(['restart', restarts])
      if (restarts === 1) throw new Error('unbind runtime failed')
    },
  })

  await assert.rejects(service.unbind(), /unbind runtime failed/u)
  assert.deepEqual(service.status(), {
    bound: true,
    binding: false,
    pending: false,
    appId: 'ab****34',
    qrImage: undefined,
  })
  assert.deepEqual(calls.map(([name, value]) => [name, name === 'runtime' ? Boolean(value) : value]), [
    ['clear', undefined],
    ['profile', false],
    ['runtime', false],
    ['restart', 1],
    ['runtime', true],
    ['profile', true],
    ['save', credentials],
    ['restart', 2],
  ])
})

test('binding reports both the original failure and a rollback failure', async () => {
  let callbacks
  const service = createBindingService({
    credentialStore: {
      save: async () => {},
      clear: async () => { throw new Error('credential rollback failed') },
    },
    startQrConnect: (value) => { callbacks = value; return () => {} },
    setProfileEnabled: async () => { throw new Error('profile enable failed') },
    setRuntimeCredentials: () => {},
    restartRuntime: async () => {},
  })
  const events = []
  service.on('event', (event) => events.push(event))

  service.start()
  callbacks.onSuccess([{ appId: '123456789', appSecret: 'secret' }])
  await tick()
  await tick()

  assert.equal(events.at(-1).type, 'error')
  assert.match(events.at(-1).error, /profile enable failed/u)
  assert.match(events.at(-1).error, /credential rollback failed/u)
})

test('a renderer event delivery failure cannot roll back a committed binding', async () => {
  let callbacks
  const reported = []
  const delivered = []
  const service = createBindingService({
    credentialStore: { save: async () => {}, clear: async () => {} },
    startQrConnect: (value) => { callbacks = value; return () => {} },
    setProfileEnabled: async () => true,
    setRuntimeCredentials: () => {},
    restartRuntime: async () => {},
    onEventError: (error) => reported.push(error.message),
  })
  service.on('event', (event) => {
    if (event.type === 'bound') throw new Error('extension window closed')
  })
  service.on('event', (event) => delivered.push(event.type))

  service.start()
  callbacks.onSuccess([{ appId: '123456789', appSecret: 'secret' }])
  await tick()
  await tick()

  assert.equal(service.status().bound, true)
  assert.deepEqual(reported, ['extension window closed'])
  assert.ok(delivered.includes('bound'))
})

for (const operation of ['bind', 'unbind']) {
  test(`a failed QQ ${operation} completes rollback before a later credential writer`, async t => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-qqbot-binding-transaction-'))
    t.after(() => rm(root, { recursive: true, force: true }))
    const path = join(root, 'qqbot.json')
    const safeStorage = {
      isEncryptionAvailable: () => true,
      encryptString: value => Buffer.from(value),
      decryptString: value => value.toString(),
    }
    const primary = new QqBotCredentialStore({ path, safeStorage })
    const later = new QqBotCredentialStore({ path, safeStorage })
    const old = { appId: 'original', appSecret: 'synthetic-old' }
    const fresh = { appId: 'next', appSecret: 'synthetic-next' }
    if (operation === 'unbind') await primary.save(old)
    const restarting = Promise.withResolvers()
    const releaseRestart = Promise.withResolvers()
    let callbacks
    let restarts = 0
    const service = createBindingService({
      initialCredentials: operation === 'unbind' ? old : undefined,
      credentialStore: primary,
      startQrConnect: value => { callbacks = value; return () => {} },
      setProfileEnabled: async () => true,
      setRuntimeCredentials: () => {},
      restartRuntime: async () => {
        if (++restarts === 1) {
          restarting.resolve()
          await releaseRestart.promise
          throw new Error('synthetic restart failure')
        }
      },
    })
    const failed = operation === 'unbind'
      ? assert.rejects(service.unbind(), /synthetic restart failure/u)
      : new Promise(resolve => {
        service.on('event', event => { if (event.type === 'error') resolve(event) })
        service.start()
        callbacks.onSuccess([old])
      })
    await restarting.promise
    const laterWrite = later.save(fresh)
    const overtook = await Promise.race([laterWrite.then(() => true), delay(100, false)])
    releaseRestart.resolve()
    await failed
    await laterWrite
    assert.deepEqual(await primary.load(), fresh)
    assert.equal(overtook, false)
  })
}

test('failed QQ binding restores the exact pre-existing credential file', async t => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-qqbot-binding-snapshot-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const path = join(root, 'qqbot.json')
  const damaged = Buffer.from('fixture prior bytes\r\n')
  await writeFile(path, damaged)
  const credentialStore = new QqBotCredentialStore({ path, safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: value => Buffer.from(value),
  } })
  let callbacks
  const service = createBindingService({
    credentialStore,
    startQrConnect: value => { callbacks = value; return () => {} },
    setProfileEnabled: async () => { throw new Error('synthetic profile failure') },
    setRuntimeCredentials: () => {},
    restartRuntime: async () => {},
  })
  const failure = new Promise(resolve => {
    service.on('event', event => { if (event.type === 'error') resolve(event) })
  })
  service.start()
  callbacks.onSuccess([{ appId: 'fixture', appSecret: 'synthetic' }])
  assert.match((await failure).error, /synthetic profile failure/u)
  assert.deepEqual(await readFile(path), damaged)
})

test('QQ binding reports the original error when the lock fails to release after rollback', async t => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-qqbot-binding-rollback-release-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const path = join(root, 'qqbot.json')
  const credentialStore = new QqBotCredentialStore({ path, safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString(value) {
      renameSync(path + '.lock', path + '.held')
      mkdirSync(path + '.lock')
      return Buffer.from(value)
    },
  } })
  let callbacks
  const service = createBindingService({
    credentialStore,
    startQrConnect: value => { callbacks = value; return () => {} },
    setProfileEnabled: async () => { throw new Error('synthetic profile failure') },
    setRuntimeCredentials: () => {},
    restartRuntime: async () => {},
  })
  const failure = Promise.withResolvers()
  service.on('event', event => { if (event.type === 'error') failure.resolve(event) })
  service.start()
  callbacks.onSuccess([{ appId: 'fixture', appSecret: 'synthetic' }])
  assert.match((await failure.promise).error, /synthetic profile failure/u)
  await assert.rejects(readFile(path), { code: 'ENOENT' })
})

test('quiescing a settling bind rolls back and prevents a late runtime restart', async () => {
  let callbacks
  let releaseSave
  const saveBarrier = new Promise((resolve) => { releaseSave = resolve })
  const calls = []
  const service = createBindingService({
    credentialStore: {
      save: async () => {
        calls.push('save')
        await saveBarrier
      },
      clear: async () => { calls.push('clear') },
    },
    startQrConnect: (value) => { callbacks = value; return () => {} },
    setProfileEnabled: async (enabled) => { calls.push(`profile:${enabled}`) },
    setRuntimeCredentials: (value) => { calls.push(`runtime:${value ? 'set' : 'clear'}`) },
    restartRuntime: async () => { calls.push('restart') },
  })

  service.start()
  callbacks.onSuccess([{ appId: '123456789', appSecret: 'secret' }])
  await tick()
  const quiescing = service.quiesce()
  releaseSave()
  await quiescing

  assert.deepEqual(calls, ['save', 'clear'])
  assert.deepEqual(service.status(), {
    bound: false,
    binding: false,
    pending: false,
    appId: undefined,
    qrImage: undefined,
  })
})
