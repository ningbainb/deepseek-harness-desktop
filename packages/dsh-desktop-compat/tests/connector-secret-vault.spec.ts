import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { ConnectorSecretVault } from '../src/connectors/secret-vault.ts'

describe('ConnectorSecretVault persistence', () => {
  const homes: string[] = []
  async function fixture() {
    const home = await mkdtemp(join(tmpdir(), 'dsh-connector-vault-'))
    homes.push(home)
    return { home, vaultPath: join(home, 'connectors', 'secrets.enc.json'), keyPath: join(home, 'connectors', '.vault.key') }
  }
  afterEach(async () => {
    await Promise.all(homes.splice(0).map(home => rm(home, { recursive: true, force: true })))
  })

  it('concurrent first saves share a key and preserve both encrypted records', async () => {
    const { home, vaultPath, keyPath } = await fixture()
    const first = new ConnectorSecretVault(home)
    const second = new ConnectorSecretVault(home)
    await Promise.all([
      first.setSecret('tencent-docs', 'default', 'token', 'first-fixture'),
      second.setSecret('yuque', 'other', 'token', 'second-fixture'),
    ])
    const reopened = new ConnectorSecretVault(home)
    expect(await reopened.getSecret('tencent-docs', 'default', 'token')).toBe('first-fixture')
    expect(await reopened.getSecret('yuque', 'other', 'token')).toBe('second-fixture')
    expect(await readFile(keyPath, 'utf8')).toMatch(/^[a-f0-9]{64}\n$/u)
    const stored = await readFile(vaultPath, 'utf8')
    expect(JSON.parse(stored).version).toBe(1)
    expect(stored).not.toMatch(/first-fixture|second-fixture/u)
  })

  it('a long-lived vault observes deletion and cannot reinstate the deleted record on the next save', async () => {
    const { home } = await fixture()
    const first = new ConnectorSecretVault(home)
    const second = new ConnectorSecretVault(home)
    await first.setSecret('tencent-docs', 'default', 'token', 'removed-fixture')
    expect(await first.hasSecret('tencent-docs', 'default', 'token')).toBe(true)
    await second.deleteConnectorSecrets('tencent-docs')
    expect(await first.getSecret('tencent-docs', 'default', 'token')).toBeUndefined()
    await first.setSecret('yuque', 'default', 'token', 'retained-fixture')
    const reopened = new ConnectorSecretVault(home)
    expect(await reopened.hasSecret('tencent-docs', 'default', 'token')).toBe(false)
    expect(await reopened.getSecret('yuque', 'default', 'token')).toBe('retained-fixture')
  })

  it('round-trips credential identifiers that overlap JavaScript property names', async () => {
    const { home } = await fixture()
    const vault = new ConnectorSecretVault(home)
    await vault.setSecret('constructor', 'toString', 'constructor', 'synthetic-property-fixture')
    await vault.setSecret('constructor', 'default', '__proto__', 'synthetic-profile-fixture')
    expect(await vault.listPresentKeys('constructor', 'toString')).toEqual({ constructor: true })
    expect(await vault.getSecret('constructor', 'toString', 'constructor')).toBe('synthetic-property-fixture')
    expect(await vault.getSecret('constructor', 'default', '__proto__')).toBe('synthetic-profile-fixture')
    expect(await vault.hasSecret('constructor', 'toString', '__proto__')).toBe(false)
    await vault.deleteConnectorSecrets('constructor')
    expect(await vault.listPresentKeys('constructor', 'toString')).toEqual({})
  })

  it('keeps existing ciphertext intact when its local key disappears', async () => {
    const { home, vaultPath, keyPath } = await fixture()
    await new ConnectorSecretVault(home).setSecret('yuque', 'default', 'token', 'retained-fixture')
    const previous = await readFile(vaultPath)
    await rm(keyPath)
    const reopened = new ConnectorSecretVault(home)
    expect(await reopened.getSecret('yuque', 'default', 'token')).toBeUndefined()
    await expect(access(keyPath)).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(reopened.setSecret('yuque', 'default', 'token', 'next-fixture')).rejects.toThrow(/key/u)
    expect(await readFile(vaultPath)).toEqual(previous)
  })

  it('rejects mutations to malformed vault data and preserves the original bytes', async () => {
    const { home, vaultPath } = await fixture()
    await mkdir(join(home, 'connectors'))
    const original = '{invalid fixture'
    await writeFile(vaultPath, original)
    const vault = new ConnectorSecretVault(home)
    expect(await vault.hasSecret('yuque', 'default', 'token')).toBe(false)
    await expect(vault.setSecret('yuque', 'default', 'token', 'next-fixture')).rejects.toThrow(/invalid/u)
    expect(await readFile(vaultPath, 'utf8')).toBe(original)
  })

  it('keeps healthy records readable but preserves the file when another record is malformed', async () => {
    const { home, vaultPath } = await fixture()
    const vault = new ConnectorSecretVault(home)
    await vault.setSecret('yuque', 'default', 'token', 'healthy-fixture')
    const file = JSON.parse(await readFile(vaultPath, 'utf8'))
    file.entries['tencent-docs/default/token'] = { iv: 'fixture-without-tag' }
    const original = JSON.stringify(file)
    await writeFile(vaultPath, original)
    expect(await vault.getSecret('yuque', 'default', 'token')).toBe('healthy-fixture')
    expect(await vault.listPresentKeys('tencent-docs', 'default')).toEqual({})
    await expect(vault.deleteConnectorSecrets('tencent-docs')).rejects.toThrow(/invalid/u)
    expect(await readFile(vaultPath, 'utf8')).toBe(original)
  })

  it('does not create a connector directory when deleting from an untouched Home', async () => {
    const { home } = await fixture()
    await new ConnectorSecretVault(home).deleteConnectorSecrets('yuque')
    await expect(access(join(home, 'connectors'))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('uses the supplied cipher without a local key and projects only requested profile presence', async () => {
    const { home, keyPath } = await fixture()
    const vault = new ConnectorSecretVault(home, {
      encrypt: text => ({ iv: '', tag: '', data: Buffer.from(text).toString('base64') }),
      decrypt: blob => Buffer.from(blob.data, 'base64').toString('utf8'),
    })
    await vault.setSecret('yuque', 'team', 'token', 'current-fixture')
    expect(await vault.listPresentKeysFor([
      { connectorId: 'yuque', profileId: 'default' },
      { connectorId: 'yuque', profileId: 'team' },
    ])).toEqual([{}, { token: true }])
    expect(await vault.resolveTemplates({
      Authorization: 'Bearer ${credential:connector/yuque/team/token}',
      Unavailable: '${credential:connector/yuque/default/missing}',
    }, 'yuque', 'team')).toEqual({ Authorization: 'Bearer current-fixture' })
    await expect(access(keyPath)).rejects.toMatchObject({ code: 'ENOENT' })
  })
})
