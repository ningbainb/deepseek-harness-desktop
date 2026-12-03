import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { isPlainRecord } from '../plain-record.mjs'
import { updateAcpFile } from './acp-files.ts'
import { ANTIGRAVITY_ACP_AGENT, getAcpPreset } from './builtin-presets.ts'
import type { AcpAgentDefinition } from './types.ts'

export const SAFE_AGENT_ID = /^[a-z0-9][a-z0-9_-]{0,47}$/u

interface SavedSession {
  acpSessionId: string
  agentId: string
  cwd: string
  updatedAt?: string
  canonicalAgentId?: boolean
}

async function readDocument(path: string): Promise<Record<string, unknown> | undefined> {
  let raw: string
  try { raw = await readFile(path, 'utf8') } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return undefined
    throw new Error('ACP state file could not be read')
  }
  try {
    const data: unknown = JSON.parse(raw)
    if (isPlainRecord(data) && data.version === 1) return data
  } catch { /* Do not expose legacy state content in diagnostics. */ }
  throw new Error('ACP state file is invalid')
}

function writeDocument(path: string, value: Record<string, unknown>): Promise<void> {
  return writeFileAtomic(path, `${JSON.stringify({ version: 1, ...value }, null, 2)}\n`, { mode: 0o600 })
}

function isCustomAgent(value: unknown): value is AcpAgentDefinition {
  return isPlainRecord(value) && typeof value.id === 'string' && SAFE_AGENT_ID.test(value.id) &&
    value.id !== ANTIGRAVITY_ACP_AGENT.id && typeof value.command === 'string' && Array.isArray(value.args)
}

function isSavedSession(value: unknown): value is SavedSession {
  return isPlainRecord(value) && typeof value.agentId === 'string' &&
    typeof value.cwd === 'string' && typeof value.acpSessionId === 'string'
}

export class AcpStateStore {
  private readonly agentsPath: string
  private readonly sessionsPath: string

  constructor(directory: string) {
    this.agentsPath = resolve(directory, 'agents.json')
    this.sessionsPath = resolve(directory, 'sessions.json')
  }

  private async agentSnapshot() {
    const document = await readDocument(this.agentsPath)
    if (document && !Array.isArray(document.agents)) throw new Error('ACP agent profiles are invalid')
    const rawAgents: unknown[] = Array.isArray(document?.agents) ? document.agents : []
    const agents = new Map<string, AcpAgentDefinition>()
    const aliases = new Map<string, string>()
    if (isPlainRecord(document?.legacyAgentIds)) {
      for (const [from, to] of Object.entries(document.legacyAgentIds)) {
        if (getAcpPreset(from) && from !== ANTIGRAVITY_ACP_AGENT.id && typeof to === 'string' && SAFE_AGENT_ID.test(to) && !getAcpPreset(to)) {
          aliases.set(from, to)
        }
      }
    }
    // Preserve the suffix chosen by the historical reader when a canonical ID is already present.
    const occupied = new Set(rawAgents.flatMap(agent => isPlainRecord(agent) ? [agent.id] : []))
    for (const agent of rawAgents.filter(isCustomAgent)) {
      let id = agent.id
      if (getAcpPreset(id)) {
        id = 'custom-' + id
        for (let suffix = 2; occupied.has(id); suffix++) id = 'custom-' + agent.id + '-' + suffix
        occupied.add(id)
        aliases.set(agent.id, id)
      }
      agents.set(id, { ...agent, id, custom: true })
    }
    return { agents, aliases }
  }

  async listAgents(): Promise<AcpAgentDefinition[]> {
    const snapshot = await this.agentSnapshot().catch(() => undefined)
    return snapshot ? [...snapshot.agents.values()] : []
  }

  private async updateAgents(change: (agents: Map<string, AcpAgentDefinition>) => boolean, existingOnly = false): Promise<boolean> {
    const changed = await updateAcpFile(this.agentsPath, async path => {
      const { agents, aliases } = await this.agentSnapshot()
      if (!change(agents)) return false
      await writeDocument(path, {
        agents: [...agents.values()],
        ...(aliases.size ? { legacyAgentIds: Object.fromEntries(aliases) } : {}),
      })
      return true
    }, { existingOnly })
    return changed ?? false
  }

  async setAgent(agent: AcpAgentDefinition): Promise<void> {
    await this.updateAgents(agents => { agents.set(agent.id, agent); return true })
  }

  removeAgent(id: string): Promise<boolean> {
    return this.updateAgents(agents => agents.delete(id), true)
  }

  private async readSessions(): Promise<Record<string, unknown>> {
    const document = await readDocument(this.sessionsPath)
    if (!document) return {}
    if (!isPlainRecord(document.sessions)) throw new Error('ACP resume records are invalid')
    return document.sessions
  }

  async resumeRecord(scopedKey: string, legacyKey: string): Promise<SavedSession | undefined> {
    const sessions: Record<string, unknown> = await this.readSessions().catch(() => ({}))
    const record = [scopedKey, legacyKey].filter(key => Object.hasOwn(sessions, key)).map(key => sessions[key]).find(isSavedSession)
    if (!record || record.canonicalAgentId === true) return record
    const profiles = await this.agentSnapshot().catch(() => undefined)
    const mappedId = profiles?.aliases.get(record.agentId)
    return mappedId ? { ...record, agentId: mappedId } : record
  }

  saveResumeRecord(key: string, record: SavedSession & { updatedAt: string }): Promise<void> {
    return updateAcpFile(this.sessionsPath, async path => {
      const sessions = await this.readSessions()
      await writeDocument(path, { sessions: { ...sessions, [key]: { ...record, canonicalAgentId: true } } })
    })
  }
}
