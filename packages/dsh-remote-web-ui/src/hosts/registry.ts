import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { homedir, hostname, platform } from 'node:os'
import { join } from 'node:path'
import { localWorkbenchHostId } from '../workbench/local-host.ts'
import type { DshHostAdapter, DshHostCatalog, DshHostConnection, DshHostSummary } from './contract.ts'
import type { WorkbenchService } from '../workbench/types.ts'

export class HostRegistrationError extends Error {
  constructor(readonly code: 'invalid' | 'capacity' | 'unsupported-transport' | 'missing') { super(code) }
}

function remoteAddress(value: unknown): string {
  if (typeof value !== 'string' || value.length > 512) throw new HostRegistrationError('invalid')
  let url: URL
  try { url = new URL(value) } catch { throw new HostRegistrationError('invalid') }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || url.pathname !== '/') {
    throw new HostRegistrationError('invalid')
  }
  return url.origin
}

const remoteId = (endpoint: string) => 'remote-' + createHash('sha256').update(endpoint).digest('hex').slice(0, 32)

export function localHostAdapter(workbench: () => WorkbenchService | undefined, pairingEnabled: () => boolean): DshHostAdapter {
  const id = localWorkbenchHostId()
  const describe = (service = workbench()): DshHostSummary => ({
    id, name: hostname(), kind: 'local', platform: platform(), version: process.env.DSH_DESKTOP_EMBEDDED_RUNTIME_VERSION,
    state: 'running', connection: 'connected', trust: 'local-process', lastOnlineAt: Date.now(),
    capabilities: [...(pairingEnabled() ? ['mobile-pairing'] : []), ...(service ? ['activity', 'approvals'] : [])],
  })
  return {
    describe,
    connect() {
      const service = workbench()
      const host = describe(service)
      if (!service) return { host }
      return {
        host,
        activity: { snapshot: () => service.snapshot(), wait: (cursor, signal) => service.wait(cursor, signal) },
      }
    },
  }
}

/** Only remote bookmarks are durable; connection and trust come from live adapters. */
export class DshHostRegistry {
  private readonly directory: string
  constructor(private readonly local: DshHostAdapter, root = process.env.DSH_HOME ?? join(homedir(), '.dsh')) {
    this.directory = join(root, 'workbench-hosts', local.describe().id)
  }

  private files(): string[] {
    if (!existsSync(this.directory)) return []
    return readdirSync(this.directory).filter(name => /^remote-[a-f0-9]{32}\.json$/u.test(name)).sort()
  }

  list(): DshHostCatalog {
    const local = this.local.describe()
    const remote = this.files().map((file): DshHostSummary => {
      const data: unknown = JSON.parse(readFileSync(join(this.directory, file), 'utf8'))
      if (typeof data !== 'object' || !data || !('endpoint' in data) || !('name' in data) || typeof data.name !== 'string') {
        throw new Error('Invalid host registration')
      }
      const endpoint = remoteAddress(data.endpoint)
      const id = remoteId(endpoint)
      if (file !== id + '.json') throw new Error('Host registration address mismatch')
      return { id, name: data.name, kind: 'remote', endpoint, state: 'unknown', connection: 'transport-unavailable', trust: 'unverified', capabilities: [] }
    })
    return { currentHostId: local.id, hosts: [local, ...remote] }
  }

  register(name: unknown, address: unknown): DshHostCatalog {
    if (typeof name !== 'string' || !name.trim() || name.trim().length > 80 || /[\x00-\x1f\x7f]/u.test(name)) throw new HostRegistrationError('invalid')
    const endpoint = remoteAddress(address)
    const file = join(this.directory, remoteId(endpoint) + '.json')
    if (!existsSync(file) && this.files().length >= 64) throw new HostRegistrationError('capacity')
    mkdirSync(this.directory, { recursive: true, mode: 0o700 })
    const tmp = join(this.directory, randomUUID() + '.tmp')
    writeFileSync(tmp, JSON.stringify({ name: name.trim(), endpoint }), { flag: 'wx', mode: 0o600 })
    try { renameSync(tmp, file) } finally { if (existsSync(tmp)) unlinkSync(tmp) }
    return this.list()
  }

  remove(id: unknown): DshHostCatalog {
    if (typeof id !== 'string' || !/^remote-[a-f0-9]{32}$/u.test(id)) throw new HostRegistrationError('invalid')
    const file = join(this.directory, id + '.json')
    try { unlinkSync(file) } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error }
    return this.list()
  }

  connect(id: unknown): DshHostConnection {
    if (id === this.local.describe().id) return this.local.connect()
    if (this.list().hosts.some(item => item.id === id)) throw new HostRegistrationError('unsupported-transport')
    throw new HostRegistrationError('missing')
  }
}
