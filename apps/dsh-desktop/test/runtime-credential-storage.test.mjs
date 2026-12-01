import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import test from 'node:test'
import {
  createDesktopCredentialHandoff,
  loadCredentialStorage,
  RUNTIME_CREDENTIAL_HANDOFF_ENV,
} from '../src/connectors/runtime-credential-storage.mjs'

function fakeSafeStorage({ available = true, backend } = {}) {
  return {
    isEncryptionAvailable: () => available,
    getSelectedStorageBackend: () => backend,
    encryptString: value => Buffer.from(value, 'utf8').reverse(),
    decryptString: value => Buffer.from(value).reverse().toString('utf8'),
  }
}

test('credential handoff is consumed once and key survives a Desktop restart', async t => {
  const home = await mkdtemp(join(tmpdir(), 'dsh-credential-handoff-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const safeStorage = fakeSafeStorage()
  const first = await createDesktopCredentialHandoff({ home, safeStorage })
  t.after(() => first.close())
  const ticket = first.issue()
  const environment = { [RUNTIME_CREDENTIAL_HANDOFF_ENV]: ticket.value }
  const storage = await loadCredentialStorage(environment)
  assert.equal(Object.hasOwn(environment, RUNTIME_CREDENTIAL_HANDOFF_ENV), false)
  const settings = { version: 1, secret: 'synthetic-only-credential' }
  const sealed = storage.seal('im-hub', settings)
  assert.equal(JSON.stringify(sealed).includes(settings.secret), false)
  assert.throws(() => storage.open('ssh', sealed), /could not be opened/i)
  const repeated = await loadCredentialStorage({ [RUNTIME_CREDENTIAL_HANDOFF_ENV]: ticket.value })
  assert.throws(() => repeated.open('im-hub', sealed), /unavailable/i)
  await first.close()

  const restarted = await createDesktopCredentialHandoff({ home, safeStorage })
  t.after(() => restarted.close())
  const reloaded = await loadCredentialStorage({ [RUNTIME_CREDENTIAL_HANDOFF_ENV]: restarted.issue().value })
  assert.equal(reloaded.open('im-hub', sealed).secret === settings.secret, true)
  assert.throws(() => reloaded.open('im-hub', { ...sealed, version: 99 }), /could not be opened/i)
  const badPayload = Buffer.from(sealed.payload, 'base64')
  badPayload[0] ^= 1
  assert.throws(() => reloaded.open('im-hub', { ...sealed, payload: badPayload.toString('base64') }), /could not be opened/i)

  await writeFile(join(home, 'im-hub.json'), JSON.stringify(sealed), 'utf8')
  await rm(join(home, 'desktop-credential-key.json'))
  const missingKey = await loadCredentialStorage({ [RUNTIME_CREDENTIAL_HANDOFF_ENV]: restarted.issue().value })
  assert.throws(() => missingKey.open('im-hub', sealed), /unavailable/i)
  await assert.rejects(readFile(join(home, 'desktop-credential-key.json')), { code: 'ENOENT' })
})

test('unavailable OS credential encryption cannot create a vault and a damaged vault is preserved', async t => {
  const home = await mkdtemp(join(tmpdir(), 'dsh-credential-unavailable-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const unavailable = await createDesktopCredentialHandoff({ home, safeStorage: fakeSafeStorage({ backend: 'basic_text' }), platform: 'linux' })
  t.after(() => unavailable.close())
  const storage = await loadCredentialStorage({ [RUNTIME_CREDENTIAL_HANDOFF_ENV]: unavailable.issue().value })
  assert.throws(() => storage.seal('ssh', {}), /unavailable/i)
  const path = join(home, 'desktop-credential-key.json')
  await assert.rejects(readFile(path), { code: 'ENOENT' })

  await writeFile(path, '{"version":99}', 'utf8')
  const available = await createDesktopCredentialHandoff({ home, safeStorage: fakeSafeStorage() })
  t.after(() => available.close())
  const locked = await loadCredentialStorage({ [RUNTIME_CREDENTIAL_HANDOFF_ENV]: available.issue().value })
  assert.throws(() => locked.seal('ssh', {}), /unavailable/i)
  assert.equal(await readFile(path, 'utf8'), '{"version":99}')
})
