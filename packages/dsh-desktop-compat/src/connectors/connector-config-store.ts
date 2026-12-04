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

export class ConnectorConfigStore {
  private readonly path: string

  constructor(home: string) {
    this.path = resolve(home, 'connectors', 'config.json')
  }

  private async readCommitted(): Promise<ConnectorConfigSnapshot> {
    let raw: string
    try { raw = await readFile(this.path, 'utf8') } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return { version: 1, connectors: {} }
      throw new Error('Connector configuration could not be read')
    }
    try {
      const saved = JSON.parse(raw) as ConnectorConfigSnapshot | null
      if (saved?.version === 1 && isPlainRecord(saved.connectors) && Object.values(saved.connectors).every(isConnectorConfig) &&
        (saved.revisions === undefined || isPlainRecord(saved.revisions) && Object.values(saved.revisions).every(value => typeof value === 'string'))) {
        return {
          version: 1,
          connectors: Object.fromEntries(Object.entries(saved.connectors).map(([id, config]) => [id, sanitizeConfig(config)])),
          revisions: saved.revisions,
        }
      }
    } catch { /* The parse error must not echo any legacy configuration values. */ }
    throw new Error('Connector configuration is invalid')
  }

  snapshot({ afterWrites = false } = {}): Promise<ConnectorConfigSnapshot | undefined> {
    const read = () => this.readCommitted().catch(() => undefined)
    return afterWrites ? runOrderedFileOperation(this.path, read) : read()
  }

  update(id: string, change: (current: ConnectorUserConfig | undefined, revision?: string) => ConnectorUserConfig | undefined | Promise<ConnectorUserConfig | undefined>): Promise<ConnectorConfigSnapshot> {
    return runOrderedFileOperation(this.path, async path => {
      await mkdir(dirname(path), { recursive: true })
      return withConnectorFileLock(path, async () => {
        const snapshot = await this.readCommitted()
        const current = Object.hasOwn(snapshot.connectors, id) ? snapshot.connectors[id] : undefined
        const next = await change(current, snapshot.revisions?.[id])
        if (next === undefined) return snapshot
        snapshot.connectors[id] = sanitizeConfig(next)
        snapshot.revisions = { ...snapshot.revisions, [id]: randomUUID() }
        await writeFileAtomic(path, `${JSON.stringify(snapshot, null, 2)}\n`, { mode: 0o600 })
        return snapshot
      })
    })
  }
}
