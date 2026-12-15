import { expect, it, vi } from 'vitest'
import { searchRoutes } from '../src/host/routes.ts'

it('requires the local search header and owner before consulting the desktop scope', async () => {
  const desktopRequestScope = vi.fn()
  const [route] = searchRoutes({ desktopRequestScope } as never)
  for (const [header, principal, expected] of [
    [undefined, 'owner', 403],
    ['1', 'guest', 403],
    ['1', 'owner', 405],
  ] as const) {
    const request = {
      method: 'GET', socket: { remoteAddress: '127.0.0.1' },
      headers: { host: 'localhost:3000', 'x-dsh-local-search': header },
    }
    const response = { writeHead: vi.fn(), end: vi.fn() }
    await route.handler(request as never, response as never, { principal: { kind: principal } } as never)
    expect(response.writeHead.mock.calls[0]?.[0]).toBe(expected)
  }
  expect(desktopRequestScope).not.toHaveBeenCalled()
})

it('limits desktop knowledge lookups to explicit owner workspace queries', async () => {
  const scope = { principalId: 'alpha', source: 'desktop' }
  const searchDesktopKnowledge = vi.fn(async () => [{ path: 'notes.md' }])
  const [route] = searchRoutes({ desktopRequestScope: () => scope, searchDesktopKnowledge } as never)
  async function post(body: unknown, principal = 'owner') {
    const request = {
      method: 'POST', url: '/api/dsh-local-search/knowledge', socket: { remoteAddress: '127.0.0.1' },
      headers: { host: 'localhost:3000', 'x-dsh-local-search': '1', 'content-type': 'application/json' },
      async *[Symbol.asyncIterator]() { yield Buffer.from(JSON.stringify(body)) },
    }
    const response = { writeHead: vi.fn(), end: vi.fn() }
    await route.handler(request as never, response as never, { principal: { kind: principal } } as never)
    return { status: response.writeHead.mock.calls[0]?.[0], body: JSON.parse(response.end.mock.calls[0]?.[0]) }
  }
  const query = { workspaceId: 'workspace', query: 'project timeline' }
  expect((await post(query, 'guest')).status).toBe(403)
  for (const invalid of [{ query: 'timeline' }, { ...query, query: ' ' }, { ...query, limit: 13 }, { ...query, limit: 0 }]) {
    expect((await post(invalid)).status).toBe(400)
  }
  expect(searchDesktopKnowledge).not.toHaveBeenCalled()
  expect(await post(query)).toEqual({ status: 200, body: { ok: true, sourceIsUntrusted: true, hits: [{ path: 'notes.md' }] } })
  expect(searchDesktopKnowledge).toHaveBeenCalledWith(scope, 'workspace', 'project timeline', 8)
})
