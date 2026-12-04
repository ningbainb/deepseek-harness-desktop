import { randomUUID } from 'node:crypto'
import { mkdir, readFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { runOrderedFileOperation } from '../ordered-file-operation.mjs'
import { isPlainRecord } from '../plain-record.mjs'
import { withConnectorFileLock } from './connector-file-lock.ts'
import type { ConnectorPersistedConfigFile, ConnectorUserConfig } from './types.ts'

export interface ConnectorConfigSnapshot extends ConnectorPersistedConfigFile {
  revisions?: Record<string, string>
  credentialRevision?: string
}

export type PrepareConnectorCredentials = (next: ConnectorUserConfig, revision: string,
  ensureConfigExists: () => Promise<void>) => Promise<() => Promise<void>>

export function connectorConfigPath(home: string): string {
  return resolve(home, 'connectors', 'config.json')
}

export function isConnectorCredentialRevision(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u.test(value)
}

function isConnectorConfig(config: unknown): boolean {
  return isPlainRecord(config) &&
    ['enabled', 'consentAccepted'].every(key => config[key] === undefined || typeof config[key] === 'boolean') &&
    ['selectedDriverId', 'activeProfileId', 'customBinaryPath', 'pinnedVersion'].every(key => config[key] === undefined || typeof config[key] === 'string') &&
    (config.profiles == null || isPlainRecord(config.profiles) && Object.values(config.profiles).every(isPlainRecord))
}

function sanitizeConfig(config: ConnectorUserConfig): ConnectorUserConfig {
  const profiles = Object.fromEntries(Object.entries(config.profiles ?? {}).map(([id, profile]) => [id, {
    id,
    ...(profile.label ? { label: profile.label } : {}),
    ...(profile.accountLabel ? { accountLabel: profile.accountLabel } : {}),
    ...(profile.nonSecretFields ? { nonSecretFields: { ...profile.nonSecretFields } } : {}),
  }]))
  return {
    enabled: Boolean(config.enabled),
    selectedDriverId: config.selectedDriverId,
    customBinaryPath: config.customBinaryPath,
    activeProfileId: config.activeProfileId || 'default',
    profiles,
    consentAccepted: Boolean(config.consentAccepted),
    ...(config.pinnedVersion ? { pinnedVersion: config.pinnedVersion } : {}),
  }
}

async function readCommittedConfig(path: string): Promise<ConnectorConfigSnapshot | undefined> {
  let raw: string
  try { raw = await readFile(path, 'utf8') } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return undefined
    throw new Error('Connector configuration could not be read')
  }
  try {
    const saved = JSON.parse(raw) as ConnectorConfigSnapshot | null
    if (saved?.version === 1 && isPlainRecord(saved.connectors) && Object.values(saved.connectors).every(isConnectorConfig) &&
      (saved.revisions === undefined || isPlainRecord(saved.revisions) && Object.values(saved.revisions).every(value => typeof value === 'string')) &&
      (saved.credentialRevision === undefined || isConnectorCredentialRevision(saved.credentialRevision))) {
      return {
        version: 1,
        connectors: Object.fromEntries(Object.entries(saved.connectors).map(([id, config]) => [id, sanitizeConfig(config)])),
        revisions: saved.revisions,
        credentialRevision: saved.credentialRevision,
      }
    }
  } catch { /* The parse error must not echo any legacy configuration values. */ }
  throw new Error('Connector configuration is invalid')
}

export async function readConnectorCredentialRevision(path: string): Promise<string | undefined> {
  const stored = await readCommittedConfig(path)
  if (!stored) throw new Error('Connector configuration for staged credentials is missing')
  return stored.credentialRevision
}

export class ConnectorConfigStore {
  private readonly path: string

  constructor(home: string, private readonly checkCanCreate: () => Promise<void>) {
    this.path = connectorConfigPath(home)
  }

  snapshot({ afterWrites = false } = {}): Promise<ConnectorConfigSnapshot | undefined> {
    const read = () => readCommittedConfig(this.path)
      .then(snapshot => snapshot ?? { version: 1 as const, connectors: {} }).catch(() => undefined)
    return afterWrites ? runOrderedFileOperation(this.path, read) : read()
  }

  update(id: string, change: (current: ConnectorUserConfig | undefined, revision?: string) => ConnectorUserConfig | undefined | Promise<ConnectorUserConfig | undefined>,
    prepareCredentials?: PrepareConnectorCredentials): Promise<ConnectorConfigSnapshot> {
    return runOrderedFileOperation(this.path, async path => {
      await mkdir(dirname(path), { recursive: true })
      return withConnectorFileLock(path, async () => {
        const stored = await readCommittedConfig(path)
        const snapshot: ConnectorConfigSnapshot = stored ?? { version: 1, connectors: {} }
        const publish = () => writeFileAtomic(path, `${JSON.stringify(snapshot, null, 2)}\n`, { mode: 0o600 })
        const current = Object.hasOwn(snapshot.connectors, id) ? snapshot.connectors[id] : undefined
        const next = await change(current, snapshot.revisions?.[id])
        if (next === undefined) return snapshot
        if (!stored) await this.checkCanCreate()
        const sanitized = sanitizeConfig(next)
        const revision = randomUUID()
        const finalizeCredentials = await prepareCredentials?.(sanitized, revision, async () => {
          if (!stored) await publish()
        })
        snapshot.connectors[id] = sanitized
        snapshot.revisions = { ...snapshot.revisions, [id]: revision }
        if (finalizeCredentials) snapshot.credentialRevision = revision
        await publish()
        if (finalizeCredentials) {
          try { await finalizeCredentials() } catch {
            try {
              process.emitWarning('Connector credentials are committed and still staged.', { code: 'DSH_CONNECTOR_CREDENTIALS_STAGED' })
            } catch { /* Diagnostics must preserve the committed result. */ }
          }
        }
        return snapshot
      })
    })
  }
}
