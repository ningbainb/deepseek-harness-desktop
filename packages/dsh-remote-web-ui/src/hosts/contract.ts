import type { WorkbenchService } from '../workbench/types.ts'

export interface DshHostSummary {
  id: string
  name: string
  kind: 'local' | 'remote'
  endpoint?: string
  platform?: string
  version?: string
  state: 'running' | 'unknown'
  connection: 'connected' | 'transport-unavailable'
  trust: 'local-process' | 'unverified'
  fingerprint?: string
  lastOnlineAt?: number
  capabilities: string[]
}

/** Only a verified, active transport may offer workbench capabilities. */
export interface DshHostAdapter {
  describe(): DshHostSummary
  connect(): DshHostConnection
}

export interface DshHostConnection {
  host: DshHostSummary
  activity?: Pick<WorkbenchService, 'snapshot' | 'wait'>
}

export interface DshHostCatalog {
  currentHostId: string
  hosts: DshHostSummary[]
}

