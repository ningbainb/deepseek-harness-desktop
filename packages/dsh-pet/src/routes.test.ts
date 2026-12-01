import { Readable } from 'node:stream'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { describe, expect, it, vi } from 'vitest'

import { makePetRoutes } from './routes.ts'
import type { PetService } from './service.ts'

describe('pet state mutations', () => {
  it('requires an authenticated owner before updating the name', async () => {
    const setName = vi.fn(async (name: string) => ({ name }))
    const routes = makePetRoutes({ packageRoot: '.', service: { setName } as unknown as PetService })
    const route = routes.find(entry => entry.path === '/api/pet/set-name')!
    type Peer = Parameters<typeof route.handler>[2]
    const invoke = async (kind?: 'owner' | 'visitor', fetchSite?: string) => {
      const req = Object.assign(Readable.from([Buffer.from(JSON.stringify({ name: 'Ocean' }))]), {
        method: 'POST',
        headers: fetchSite === undefined ? {} : { 'sec-fetch-site': fetchSite },
      }) as unknown as IncomingMessage
      const res = { writeHead: vi.fn(), end: vi.fn() }
      const peer = kind === undefined ? undefined : { principal: { kind } } as Peer
      await route.handler(req, res as unknown as ServerResponse, peer)
      return res.writeHead.mock.calls[0]?.[0]
    }

    expect(await invoke()).toBe(403)
    expect(await invoke('visitor')).toBe(403)
    expect(await invoke('owner', 'cross-site')).toBe(403)
    expect(setName).not.toHaveBeenCalled()
    expect(await invoke('owner', 'same-origin')).toBe(200)
    expect(setName).toHaveBeenCalledExactlyOnceWith('Ocean')
  })
})
