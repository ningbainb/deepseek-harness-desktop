import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DshHostRegistry, localHostAdapter } from '../src/hosts/registry.ts'
import { localWorkbenchHostId } from '../src/workbench/local-host.ts'
import type { WorkbenchService, WorkbenchSnapshot } from '../src/workbench/types.ts'

let dir: string
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'dsh-host-catalog-')) })
afterEach(() => rmSync(dir, { recursive: true, force: true }))
const catalog = () => new DshHostRegistry(localHostAdapter(() => undefined, () => true), dir)

describe('DSH host catalog', () => {
  it('binds live local projections and the caller cancellation signal only when the service is present', async () => {
    let service: WorkbenchService | undefined
    let pairingEnabled = true
    const store = new DshHostRegistry(localHostAdapter(() => service, () => pairingEnabled), dir)
    const id = store.list().currentHostId
    expect(store.connect(id).activity).toBeUndefined()
    const snapshot: WorkbenchSnapshot = {
      host: { id, kind: 'local', name: 'Local', platform: process.platform, capabilities: ['activity'] },
      rows: [], cursor: 'local-1', more: false,
    }
    const wait = vi.fn(async () => null)
    service = { snapshot: async () => snapshot, wait, detail: () => undefined, decide: () => false }
    const connection = store.connect(id)
    expect(connection.host.capabilities).toContain('activity')
    expect(await connection.activity?.snapshot()).toBe(snapshot)
    const { signal } = new AbortController()
    expect(await connection.activity?.wait(snapshot.cursor, signal)).toBeNull()
    expect(wait).toHaveBeenCalledWith(snapshot.cursor, signal)
    pairingEnabled = false
    expect(store.connect(id).host.capabilities).not.toContain('mobile-pairing')
  })
  it('uses the activity namespace, lists actual capabilities and isolates offline registrations', () => {
    const store = catalog()
    expect(store.list()).toMatchObject({ currentHostId: localWorkbenchHostId(), hosts: [{ kind: 'local', capabilities: ['mobile-pairing'], trust: 'local-process' }] })
    const record = store.register('Office', 'https://EXAMPLE.test:443/').hosts[1]
    expect(record).toMatchObject({ kind: 'remote', state: 'unknown', connection: 'transport-unavailable', capabilities: [], trust: 'unverified' })
    expect(record.fingerprint).toBeUndefined()
    expect(record.lastOnlineAt).toBeUndefined()
    expect(store.register('Office renamed', 'https://example.test').hosts).toHaveLength(2)
    expect(catalog().list().hosts[1].id).toBe(record.id)
    expect(() => store.connect(record.id)).toThrow('unsupported-transport')
    expect(store.connect(localWorkbenchHostId())).toMatchObject({ host: { kind: 'local' } })
    expect(store.remove(record.id).hosts).toHaveLength(1)
    expect(store.remove(record.id).hosts).toHaveLength(1)
  })
  it('rejects credentials, SSH definitions, private URL components and path-like IDs', () => {
    const store = catalog()
    for (const value of ['ssh://server', 'http://server', 'https://user:pass@server', 'https://server/secret', 'https://server/?token=x', 'https://server/#token']) {
      expect(() => store.register('host', value)).toThrow('invalid')
    }
    expect(() => store.remove('../local')).toThrow('invalid')
    expect(store.list().hosts).toHaveLength(1)
  })
})
