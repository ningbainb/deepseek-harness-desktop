import { generateKeyPairSync, sign } from 'node:crypto'
import { createServer } from 'node:http'
import type { Context } from '@deepseek-ai/cordis'
import type { ChatSnapshot } from '@deepseek-ai/dsh-client-ui-chat/client'
import type { WebRoute } from '@deepseek-ai/dsh-host-webserver'
import { expect, it, vi } from 'vitest'
import { artifactTranscript } from '../src/client/artifact-transcript.ts'
import { readFileOrganizationResult } from '../src/core/file-organizer-undo.ts'
import { fileOrganizerUndoRoute } from '../src/host/file-organizer-routes.ts'

const journalId = '42000000-0000-4000-8000-000000000001'
const path = '/api/dsh-file-organizer'

it('replays only successful committed file organization results, including legacy text envelopes', () => {
  const result = { id: journalId, moved: 3 }
  const settled = { turn: 1, status: 'closed' }
  const open = { turn: 2, status: 'open' }
  const call = (turn: typeof settled, name: string, fields: object) => ({
    kind: 'tool-call', location: { kind: 'step', turn },
    data: { root: { kind: 'tool-result', name, subCalls: [], ...fields } },
  })
  const snapshot = { nodes: new Map<string, unknown>([
    ['tail', { kind: 'turn-tail', location: { kind: 'turn', turn: settled } }],
    ['success', call(settled, 'fs_apply_organize', { content: [{ type: 'text', text: JSON.stringify(result) }] })],
    ['duplicate', call(settled, 'fs_apply_organize', { meta: result })],
    ['running', call(open, 'fs_apply_organize', { meta: result })],
    ['wrong-tool', call(settled, 'fs_plan_organize', { meta: { ...result, id: '42000000-0000-4000-8000-000000000002' } })],
    ['failed', call(settled, 'fs_apply_organize', { meta: { ...result, id: '42000000-0000-4000-8000-000000000003' }, isError: true })],
  ]) } as unknown as ChatSnapshot
  expect([...artifactTranscript(snapshot).fileOrganizations]).toEqual([[1, [result]]])
})

it('keeps the journal and recovery state of a partial organization result', () => {
  const result = { id: journalId, moved: 1, recoveryRequired: true }
  expect(readFileOrganizationResult(result)).toEqual(result)
})

it('requires owner transport and a fresh single-use native proof bound to the selected journal', async () => {
  const key = generateKeyPairSync('ed25519')
  const session = { id: 'session-one' }
  let registeredSession = session
  const moves = [{ from: 'report.pdf', to: 'Documents/report.pdf' }]
  let pending = moves
  const service = {
    inspect: vi.fn(async () => pending),
    restore: vi.fn(async () => { pending = []; return { restored: 1 } }),
  }
  let registeredService: typeof service | undefined
  const ctx = {
    get: () => ({ fileUndo: registeredService }),
    sessions: { get: (id: string) => id === session.id ? registeredSession : undefined },
  } as unknown as Context
  let now = 1000
  const route = fileOrganizerUndoRoute(ctx, key.publicKey, () => now)
  const server = createServer(async (req, response) => {
    const kind = req.headers['x-test-peer'] === 'guest' ? 'guest' : 'owner'
    await route.handler(req, response, { principal: { kind } } as Parameters<WebRoute['handler']>[2])
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  try {
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Expected loopback test listener')
    const request = (action: string, value?: object, guest = false) => fetch(`http://127.0.0.1:${address.port}${path}${action}`, {
      method: value ? 'POST' : 'GET',
      headers: { 'x-dsh-file-organizer': '1', 'content-type': 'application/json', ...(guest ? { 'x-test-peer': 'guest' } : {}) },
      body: value ? JSON.stringify(value) : undefined,
    })
    const status = '/status?' + new URLSearchParams({ sessionId: session.id, journalId })
    expect((await request(status, undefined, true)).status).toBe(403)
    expect((await request(status)).status).toBe(503)
    registeredService = service
    expect(await (await request(status)).json()).toEqual({ pending: 1 })
    expect((await request('/prepare', { sessionId: 'other-session', journalId })).status).toBe(409)
    const prepare = async () => (await request('/prepare', { sessionId: session.id, journalId })).json() as Promise<{ challengeId: string }>
    let prepared = await prepare()
    expect(service.restore).not.toHaveBeenCalled()
    const proof = (kind: string, issuedAt = now) => {
      const body = Buffer.from(JSON.stringify({ kind, issuedAt, challengeId: prepared.challengeId }))
      return body.toString('base64url') + '.' + sign(null, body, key.privateKey).toString('base64url')
    }
    const restore = (approvalProof: string) => request('/restore', { challengeId: prepared.challengeId, approvalProof })
    expect((await restore(proof('checkpoint-restore-approval'))).status).toBe(403)
    const expired = proof('file-organizer-undo-approval')
    now += 15_000
    expect((await restore(expired)).status).toBe(403)
    registeredSession = { ...session }
    expect((await restore(proof('file-organizer-undo-approval'))).status).toBe(409)
    expect(service.restore).not.toHaveBeenCalled()
    registeredSession = session
    prepared = await prepare()
    registeredService = { ...service }
    expect((await restore(proof('file-organizer-undo-approval'))).status).toBe(409)
    registeredService = service
    prepared = await prepare()
    pending = [{ from: 'different.pdf', to: 'Documents/different.pdf' }]
    expect((await restore(proof('file-organizer-undo-approval'))).status).toBe(409)
    expect(service.restore).not.toHaveBeenCalled()
    pending = moves
    prepared = await prepare()
    const accepted = proof('file-organizer-undo-approval')
    expect(await (await restore(accepted)).json()).toEqual({ restored: 1 })
    expect(service.restore).toHaveBeenCalledExactlyOnceWith(session, journalId, expect.any(AbortSignal), moves)
    expect((await restore(accepted)).status).toBe(403)
    expect(await (await request(status)).json()).toEqual({ pending: 0 })
  } finally {
    server.closeAllConnections()
    await new Promise<void>(resolve => server.close(() => resolve()))
  }
})
