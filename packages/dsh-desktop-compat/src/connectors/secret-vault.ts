import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto'
import { access, mkdir, readFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { runOrderedFileOperation } from '../ordered-file-operation.mjs'
import { isPlainRecord } from '../plain-record.mjs'
import { connectorConfigPath, isConnectorCredentialRevision, readConnectorCredentialRevision } from './connector-config-store.ts'
import { withConnectorFileLock } from './connector-file-lock.ts'

interface EncryptedBlob {
  iv: string
  tag: string
  data: string
}

type VaultEntries = Record<string, EncryptedBlob>

interface SecretVaultFile {
  version: 1
  entries: VaultEntries
  staged?: { revision: string; entries: VaultEntries }
}

export interface SecretCipherAdapter {
  encrypt(plaintext: string): EncryptedBlob
  decrypt(blob: EncryptedBlob): string
}

async function readIfPresent(path: string, label: string): Promise<string | undefined> {
  try {
    return await readFile(path, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return undefined
    throw new Error(`${label} could not be read`)
  }
}

function makeRecordKey(connectorId: string, profileId: string, fieldKey: string): string {
  return `${connectorId}/${profileId || 'default'}/${fieldKey}`
}

function isEncryptedBlob(value: unknown): value is EncryptedBlob {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const { iv, tag, data } = value as Partial<EncryptedBlob>
  return typeof iv === 'string' && typeof tag === 'string' && typeof data === 'string'
}

export class ConnectorSecretVault {
  private readonly vaultPath: string
  private readonly keyPath: string
  private readonly configPath: string

  constructor(
    homeDir: string,
    private readonly customCipher?: SecretCipherAdapter,
  ) {
    this.vaultPath = resolve(homeDir, 'connectors', 'secrets.enc.json')
    this.keyPath = resolve(homeDir, 'connectors', '.vault.key')
    this.configPath = connectorConfigPath(homeDir)
  }

  private async readKey(): Promise<Buffer | undefined> {
    const raw = await readIfPresent(this.keyPath, 'Connector credential key')
    if (raw === undefined) return undefined
    const key = raw.trim()
    if (!/^[a-f0-9]{64}$/iu.test(key)) throw new Error('Connector credential key is invalid')
    return Buffer.from(key, 'hex')
  }

  private async keyForWrite(entries: VaultEntries): Promise<Buffer> {
    const key = await this.readKey()
    if (key) return key
    if (Object.keys(entries).length > 0) throw new Error('Connector credential key is missing')
    const generated = randomBytes(32)
    await writeFileAtomic(this.keyPath, `${generated.toString('hex')}\n`, { mode: 0o600 })
    return generated
  }

  private async encryptValue(plaintext: string, entries: VaultEntries): Promise<EncryptedBlob> {
    if (this.customCipher) return this.customCipher.encrypt(plaintext)
    const key = await this.keyForWrite(entries)
    const iv = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', key, iv)
    const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()])
    return {
      iv: iv.toString('base64'),
      tag: cipher.getAuthTag().toString('base64'),
      data: encrypted.toString('base64'),
    }
  }

  private async decryptValue(blob: EncryptedBlob, readKey = () => this.readKey()): Promise<string | undefined> {
    if (this.customCipher) return this.customCipher.decrypt(blob)
    try {
      const key = await readKey()
      if (!key) return undefined
      const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(blob.iv, 'base64'))
      decipher.setAuthTag(Buffer.from(blob.tag, 'base64'))
      const decrypted = Buffer.concat([
        decipher.update(Buffer.from(blob.data, 'base64')),
        decipher.final(),
      ])
      return decrypted.toString('utf8')
    } catch {
      return undefined
    }
  }

  private async readVault({ forMutation = false } = {}): Promise<SecretVaultFile> {
    const raw = await readIfPresent(this.vaultPath, 'Connector credential file')
    if (raw === undefined) return { version: 1, entries: {} }
    try {
      const parsed = JSON.parse(raw) as Partial<SecretVaultFile> | null
      if (parsed?.version === 1 && isPlainRecord(parsed.entries)) {
        const entries = Object.entries(parsed.entries)
        const readable = entries.filter(([, blob]) => isEncryptedBlob(blob))
        if (forMutation && entries.length !== readable.length) throw new Error('invalid entries')
        const staged = parsed.staged
        const file: SecretVaultFile = { version: 1, entries: Object.fromEntries(readable) as VaultEntries }
        if (staged === undefined) return file
        if (isPlainRecord(staged) && isConnectorCredentialRevision(staged.revision) && isPlainRecord(staged.entries)
          && Object.values(staged.entries).every(isEncryptedBlob)) {
          return { ...file, staged }
        }
      }
    } catch { /* Never include parse excerpts from the credential file. */ }
    throw new Error('Connector credential file is invalid')
  }

  private async entriesUnderWriteLock(file: SecretVaultFile): Promise<VaultEntries> {
    return file.staged && file.staged.revision === await readConnectorCredentialRevision(this.configPath)
      ? { ...file.entries, ...file.staged.entries }
      : file.entries
  }

  private async readableEntries(): Promise<VaultEntries> {
    try {
      const file = await this.readVault()
      if (!file.staged) return file.entries
      const revision = await readConnectorCredentialRevision(this.configPath)
      if (file.staged.revision === revision) return { ...file.entries, ...file.staged.entries }
      // A newer stage already includes any earlier committed batch in its base entries.
      return (await this.readVault()).entries
    } catch { /* A failed read cannot expose uncommitted credentials. */ }
    return {}
  }

  private withVaultLock<T>(operation: () => Promise<T>): Promise<T> {
    return runOrderedFileOperation(this.vaultPath, path => withConnectorFileLock(path, operation))
  }

  private writeVault(entries: VaultEntries, staged?: SecretVaultFile['staged']): Promise<void> {
    return writeFileAtomic(this.vaultPath, `${JSON.stringify({ version: 1, entries, staged }, null, 2)}\n`, { mode: 0o600 })
  }

  /** The configuration lock excludes new credential stages while a missing configuration is checked. */
  async assertConfigMayBeCreated(): Promise<void> {
    if ((await this.readVault({ forMutation: true })).staged) {
      throw new Error('Connector configuration for staged credentials is missing')
    }
  }

  private updateEntries(prepare: (entries: VaultEntries) => boolean | Promise<boolean>, { create = true } = {}): Promise<void> {
    return runOrderedFileOperation(this.configPath, async path => {
      if (create) await mkdir(dirname(path), { recursive: true })
      else {
        try { await access(this.vaultPath) } catch (error) {
          if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return
          throw new Error('Connector credential file could not be read')
        }
      }
      await withConnectorFileLock(path, () => this.withVaultLock(async () => {
        const file = await this.readVault({ forMutation: true })
        const entries = await this.entriesUnderWriteLock(file)
        if (!await prepare(entries)) return
        await this.writeVault(entries)
      }))
    })
  }

  /** Stage credential edits while the caller holds the configuration write lock. */
  async stageProfileSecrets(connectorId: string, profileId: string, secrets: Record<string, string>, revision: string,
    ensureConfigExists: () => Promise<void>): Promise<() => Promise<void>> {
    await this.withVaultLock(async () => {
      const entries = await this.entriesUnderWriteLock(await this.readVault({ forMutation: true }))
      const staged: VaultEntries = {}
      for (const [field, value] of Object.entries(secrets)) {
        staged[makeRecordKey(connectorId, profileId, field)] = await this.encryptValue(value.trim(), entries)
      }
      await ensureConfigExists()
      await this.writeVault(entries, { revision, entries: staged })
    })
    return () => this.withVaultLock(async () => {
      const file = await this.readVault({ forMutation: true })
      if (file.staged?.revision !== revision || await readConnectorCredentialRevision(this.configPath) !== revision) {
        throw new Error('Connector credential commit did not match its configuration')
      }
      await this.writeVault({ ...file.entries, ...file.staged.entries })
    })
  }

  async setSecret(connectorId: string, profileId: string, fieldKey: string, value: string): Promise<void> {
    const trimmed = value.trim()
    if (!trimmed) return
    const key = makeRecordKey(connectorId, profileId, fieldKey)
    await this.updateEntries(async entries => {
      entries[key] = await this.encryptValue(trimmed, entries)
      return true
    })
  }

  async hasSecret(connectorId: string, profileId: string, fieldKey: string): Promise<boolean> {
    return Boolean((await this.readableEntries())[makeRecordKey(connectorId, profileId, fieldKey)])
  }

  async secretRevision(connectorId: string, profileId: string, fieldKey: string): Promise<string | undefined> {
    const blob = (await this.readableEntries())[makeRecordKey(connectorId, profileId, fieldKey)]
    return blob && createHash('sha256').update(JSON.stringify(blob)).digest('hex')
  }

  async profileRevision(connectorId: string, profileId: string): Promise<string> {
    const prefix = makeRecordKey(connectorId, profileId, '')
    const entries = Object.entries(await this.readableEntries()).filter(([key]) => key.startsWith(prefix))
    return createHash('sha256').update(JSON.stringify(entries)).digest('hex')
  }

  async getSecret(connectorId: string, profileId: string, fieldKey: string): Promise<string | undefined> {
    const blob = (await this.readableEntries())[makeRecordKey(connectorId, profileId, fieldKey)]
    if (!blob) return undefined
    return this.decryptValue(blob)
  }

  async listPresentKeys(connectorId: string, profileId: string): Promise<Record<string, boolean>> {
    const [presence] = await this.listPresentKeysFor([{ connectorId, profileId }])
    return presence
  }

  async listPresentKeysFor(profiles: readonly { connectorId: string; profileId: string }[]): Promise<Record<string, boolean>[]> {
    const keys = Object.keys(await this.readableEntries())
    return profiles.map(({ connectorId, profileId }) => {
      const prefix = `${connectorId}/${profileId || 'default'}/`
      return Object.fromEntries(keys.filter(key => key.startsWith(prefix)).map(key => [key.slice(prefix.length), true]))
    })
  }

  async deleteConnectorSecrets(connectorId: string): Promise<void> {
    const prefix = `${connectorId}/`
    await this.updateEntries(entries => {
      const matches = Object.keys(entries).filter(key => key.startsWith(prefix))
      for (const key of matches) delete entries[key]
      return matches.length > 0
    }, { create: false })
  }

  async resolveTemplates(
    template: Record<string, string>,
    connectorId: string,
    profileId: string,
    nonSecretFields?: Record<string, string>,
  ): Promise<Record<string, string>> {
    const entries = await this.readableEntries()
    let key: Promise<Buffer | undefined> | undefined
    const readKey = () => key ??= this.readKey()
    const resolved: Record<string, string> = {}
    const placeholder = /\$\{credential:connector\/([^/]+)\/([^/]+)\/([^}]+)\}/gu

    for (const [headerOrEnv, rawPattern] of Object.entries(template)) {
      let missing = false
      const parts: string[] = []
      let lastIndex = 0
      placeholder.lastIndex = 0
      for (const match of rawPattern.matchAll(placeholder)) {
        const index = match.index ?? 0
        parts.push(rawPattern.slice(lastIndex, index))
        const [, targetConn, targetProfile, fieldKey] = match
        const blob = entries[makeRecordKey(targetConn || connectorId, targetProfile || profileId, fieldKey)]
        const secretVal = blob && await this.decryptValue(blob, readKey)
        const fallbackNonSecret = nonSecretFields?.[fieldKey]
        const value = secretVal ?? fallbackNonSecret
        if (!value) missing = true
        parts.push(value ?? '')
        lastIndex = index + match[0].length
      }
      parts.push(rawPattern.slice(lastIndex))
      const finalValue = parts.join('')
      if (!missing && finalValue.trim().length > 0) {
        resolved[headerOrEnv] = finalValue
      }
    }
    return resolved
  }
}
