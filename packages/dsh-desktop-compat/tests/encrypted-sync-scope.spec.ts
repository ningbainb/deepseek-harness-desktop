import { createServer } from 'node:http'
import type { Context } from '@deepseek-ai/cordis'
import { expect, it, vi } from 'vitest'
import { ENCRYPTED_SYNC_SCOPE_PATH, registerEncryptedSyncScopeRoute } from '../src/encrypted-sync-scope.ts'
import {
  DESKTOP_WORKSPACE_FILE_OPEN_TOKEN_ENV,
  DESKTOP_WORKSPACE_FILE_OPEN_TOKEN_HEADER,
} from '../src/workspace-file-open-policy.ts'

it('issues a sync scope only to authenticated Desktop with an owner-created current conversation', async () => {
  const token = 'a'.repeat(43)
  const owner = { source: 'desktop', principalId: 'owner' }
  const session = { id: 'session', header: {} }
  const workspace = { id: 'workspace', path: '/fixture/workspace', sessionIds: [session.id] }
  let createdByPrincipalId = owner.principalId
  let route: ((...args: never[]) => unknown) | undefined
  const ctx = {
    webServer: { register(input: { handler: typeof route }) { route = input.handler; return () => {} } },
    sessions: { get: (id: string) => id === session.id ? session : undefined },
    workspaceRegistry: { list: () => [workspace], archivedSessionIds: [] },
    get: () => ({
      availabilityState: () => 'ready', desktopScope: () => owner, localPrincipal: () => ({ id: owner.principalId }),
      visibleSessions: () => [{ sessionId: session.id, createdByPrincipalId }], canAccess: () => ({ allowed: true }),
    }),
  }
  vi.stubEnv(DESKTOP_WORKSPACE_FILE_OPEN_TOKEN_ENV, token)
  try { registerEncryptedSyncScopeRoute(ctx as unknown as Context) }
  finally { vi.unstubAllEnvs() }
  const server = createServer((request, response) => { void route?.(request as never, response as never) })
  await new Promise<void>(resolve => { server.listen(0, '127.0.0.1', resolve) })
  try {
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Fixture authority did not bind.')
    const endpoint = new URL(ENCRYPTED_SYNC_SCOPE_PATH, 'http://127.0.0.1:' + address.port)
    const send = (body: object, capability?: string) => fetch(endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(capability ? { [DESKTOP_WORKSPACE_FILE_OPEN_TOKEN_HEADER]: capability } : {}) },
      body: JSON.stringify(body),
    })
    expect((await send({ sessionId: session.id })).status).toBe(403)
    expect((await send({ sessionId: 'other-session' }, token)).status).toBe(403)
    expect((await send({ sessionId: session.id, credentials: {} }, token)).status).toBe(403)
    const approved = await send({ sessionId: session.id }, token)
    expect(approved.status).toBe(200)
    expect(await approved.json()).toEqual({ ok: true, owner: 'owner', workspaceId: 'workspace', playScope: expect.stringMatching(/^[a-f0-9]{64}$/u) })
    createdByPrincipalId = 'remote-principal'
    expect((await send({ sessionId: session.id }, token)).status).toBe(403)
  } finally {
    await new Promise<void>(resolve => { server.close(() => resolve()) })
  }
})
