import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SESSION_FORMAT_VERSION, SessionId, type SessionHeader } from '@deepseek-ai/dsh-session'
import { Session, SdkSession, fixtureSessionData, type SessionData } from './session-sdk-fixture.ts'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { describe, expect, it, vi } from 'vitest'
import {
  DESKTOP_CONVERSATION_IMPORT_PATH,
  createDesktopConversationImportRoute,
  importConversationIntoHost,
} from '../src/conversation-import-route.ts'
import { DESKTOP_WORKSPACE_FILE_OPEN_TOKEN_HEADER } from '../src/workspace-file-open-policy.ts'

const CAPABILITY_TOKEN = 'a'.repeat(43)

function request(body: string, options: { remoteAddress?: string; token?: string } = {}): Record<string | symbol, unknown> {
  const value: Record<string | symbol, unknown> = {
    method: 'POST',
    url: DESKTOP_CONVERSATION_IMPORT_PATH,
    headers: {
      host: '127.0.0.1:43125',
      origin: 'http://127.0.0.1:43125',
      'content-type': 'application/json',
      [DESKTOP_WORKSPACE_FILE_OPEN_TOKEN_HEADER]: options.token ?? CAPABILITY_TOKEN,
    },
    socket: { remoteAddress: options.remoteAddress ?? '127.0.0.1' },
  }
  value[Symbol.asyncIterator] = async function* iterate() { yield Buffer.from(body) }
  return value
}

function response() {
  let status = 0
  let body = ''
  return {
    value: {
      writeHead: (nextStatus: number) => { status = nextStatus },
      end: (nextBody?: unknown) => { body = nextBody === undefined ? '' : String(nextBody) },
    },
    read: () => ({ status, body: JSON.parse(body) }),
  }
}

describe('desktop conversation import route', () => {
  it.each([false, true])('owns the RC1 writer until publication and validates retries (empty seed %s)', async empty => {
    const id = SessionId('import-rc1')
    const source = Session.create(SessionId('external'))
    if (!empty) source.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'Original text' }], source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    const seed = await source.readEvents()
    const calls: string[] = []
    let stored: { header: SessionHeader; events: readonly SessionEvent[] } | undefined
    const create = vi.fn(async (header: SessionHeader, options: { seed: readonly SessionEvent[] }) => {
      const data = await fixtureSessionData.create(header, options)
      vi.spyOn(data, 'flush').mockImplementation(async () => { calls.push('seed') })
      vi.spyOn(data, 'close').mockImplementation(async () => { calls.push('close') })
      return data
    })
    const attachSession = vi.fn(async () => { calls.push('attach') })
    const rename = vi.fn((session: Session, title: string) => {
      calls.push('rename')
      session.append('session/title', { title, messageSeqs: [], source: { kind: 'user' } })
      return { title }
    })
    const ctx = {
      workspaceRegistry: {
        create: async (path: string) => ({ id: stored ? 'different-workspace' : 'workspace', path, attachSession }),
        resolveBySession: (sessionId: SessionId) => stored && stored.header.id === sessionId
          ? { id: 'workspace', path: stored.header.cwd, attachSession } : undefined,
      },
      sessionData: { create },
      sessions: {
        get: () => undefined, messageProjections: [],
        prepare(data: SessionData, options: { mode: 'create' }) {
          expect(options).toEqual({ mode: 'create' })
          calls.push('prepare')
          return SdkSession.fromData(data, options)
        },
        enter: () => { calls.push('enter'); return () => { calls.push('detach') } },
        announce: () => { calls.push('announce') },
        async flush(session: Session) {
          stored = { header: session.header, events: await session.readEvents() }
          calls.push('flush')
        },
      },
      sessionTitle: { get: () => undefined, rename },
      sessionPersistence: {
        stat: () => stored,
        open: async (_id: SessionId, mode: string) => {
          expect(mode).toBe('read')
          return { header: stored!.header, read: () => stored, close: () => { calls.push('reader-close') } }
        },
      },
    }
    const payload = { projectCwd: await realpath(tmpdir()), sessionId: id, title: 'Imported', createdAt: 123, seed }
    const run = () => importConversationIntoHost(ctx as never, payload, true)
    expect(await run()).toMatchObject({ ok: true, sessionId: id, eventCount: seed.length + 2, seedEventCount: seed.length })
    expect(calls).toEqual(['prepare', 'seed', 'enter', 'announce', 'rename', 'flush', 'detach', 'close', 'reader-close', 'attach'])
    expect(stored!.events[seed.length]?.type).toBe('session/end-seed')
    expect(stored!.header.createdAt).toBe(123)
    payload.title = 'Retry must not replace the title'
    expect(await run()).toMatchObject({ ok: true, reused: true, title: 'Imported', workspaceId: 'workspace' })
    expect(create).toHaveBeenCalledOnce()
    expect(rename).toHaveBeenCalledOnce()
    expect(attachSession).toHaveBeenCalledTimes(2)
    if (!empty) {
      expect(await importConversationIntoHost(ctx as never, { ...payload, seed: [] }, true))
        .toMatchObject({ ok: false, error: { code: 'session-conflict' } })
      expect(attachSession).toHaveBeenCalledTimes(2)
    }
  })

  it('rejects an invalid transcript before creating storage and closes data on a failed initial flush', async () => {
    const close = vi.fn(async () => {})
    const enter = vi.fn()
    const create = vi.fn(async (header: SessionHeader, options: { seed: readonly SessionEvent[] }) => {
      const data = await fixtureSessionData.create(header, options)
      vi.spyOn(data, 'flush').mockRejectedValue(new Error('Write failed'))
      vi.spyOn(data, 'close').mockImplementation(close)
      return data
    })
    const attachSession = vi.fn()
    const ctx = {
      workspaceRegistry: { create: async (path: string) => ({ id: 'workspace', path, attachSession }) },
      sessionData: { create },
      sessionPersistence: { stat: () => undefined },
      sessions: { messageProjections: [], get: () => undefined, prepare: SdkSession.fromData, enter },
    }
    const payload = { projectCwd: await realpath(tmpdir()), sessionId: 'import-error', seed: [] }
    const invalid = [{ type: 'session/end-seed', time: 123, seq: 3, data: {} }] as SessionEvent[]
    expect(await importConversationIntoHost(ctx as never, { ...payload, seed: invalid }, true))
      .toMatchObject({ ok: false, error: { code: 'session-import-failed' } })
    expect(create).not.toHaveBeenCalled()
    expect(await importConversationIntoHost(ctx as never, payload, true))
      .toMatchObject({ ok: false, error: { code: 'session-import-failed', message: 'Write failed' } })
    expect(close).toHaveBeenCalledOnce()
    expect(enter).not.toHaveBeenCalled()
    expect(attachSession).not.toHaveBeenCalled()
  })

  it('creates, attaches, flushes, and idempotently reuses an official session seed', async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'dsh-conversation-import-route-')))
    const project = join(root, 'project')
    await mkdir(project)
    const sessions = new Map<string, Session>()
    const create = vi.fn((id: string | undefined, options: { seed: readonly SessionEvent[]; meta: { cwd: string; createdAt?: number } }) => {
      const sessionId = SessionId(id ?? 'import-session-1')
      const session = Session.create(sessionId, options.seed, {
        version: SESSION_FORMAT_VERSION,
        id: sessionId,
        createdAt: options.meta.createdAt ?? Date.now(),
        cwd: options.meta.cwd,
        isSeeded: false,
      })
      sessions.set(String(session.id), session)
      return session
    })
    const attachSession = vi.fn(async () => {})
    const flush = vi.fn(async () => {})
    const titles = new Map<string, { title: string }>()
    const renameTitle = vi.fn((session: Session, title: string) => {
      const snapshot = { title }
      titles.set(String(session.id), snapshot)
      return snapshot
    })
    const sessionTitle = {
      get: (session: Session) => titles.get(String(session.id)),
      rename: renameTitle,
    }
    const workspace = { id: 'workspace-1', title: 'Imported', attachSession }
    const createWorkspace = vi.fn(async (path: string, title: string) => ({
      ...workspace,
      path,
      title,
    }))
    const route = createDesktopConversationImportRoute({
      workspaceRegistry: { create: createWorkspace },
      sessions: { create, get: (id: string) => sessions.get(String(id)), flush },
      sessionTitle,
    } as never, { capabilityToken: CAPABILITY_TOKEN })
    const seed = [{
      type: 'user/message',
      seq: 0,
      time: Date.now(),
      data: createUserMessage({ content: [{ type: 'text', text: 'imported' }], source: { kind: 'user' } }),
      surfaceOp: 'append',
    }]
    const body = JSON.stringify({ projectCwd: project, title: 'Imported', sessionId: 'import-session-1', seed })
    try {
      const first = response()
      await route.handler(request(body) as never, first.value as never)
      expect(first.read().status).toBe(200)
      expect(first.read().body).toMatchObject({ ok: true, workspaceId: 'workspace-1', sessionId: 'import-session-1', seedEventCount: 1, eventCount: 2 })
      expect(create).toHaveBeenCalledTimes(1)
      expect(createWorkspace).toHaveBeenCalledWith(await realpath(project), 'project')
      expect(attachSession).toHaveBeenCalledTimes(1)
      expect(flush).toHaveBeenCalledTimes(1)
      expect(renameTitle).toHaveBeenCalledTimes(1)
      expect(first.read().body.title).toBe('Imported')

      const second = response()
      // Imports accept transcripts larger than the file-open route's 1 MiB limit.
      await route.handler(request(body.padEnd(1024 * 1024 + 1)) as never, second.value as never)
      expect(second.read().status).toBe(200)
      expect(create).toHaveBeenCalledTimes(1)
      expect(attachSession).toHaveBeenCalledTimes(2)
      expect(flush).toHaveBeenCalledTimes(2)
      expect(renameTitle).toHaveBeenCalledTimes(1)

      const oversized = response()
      await route.handler(request(body.padEnd(32 * 1024 * 1024 + 1)) as never, oversized.value as never)
      expect(oversized.read()).toMatchObject({ status: 400, body: { error: { code: 'bad-request' } } })
      expect(attachSession).toHaveBeenCalledTimes(2)

      const denied = response()
      await route.handler(request(body, { remoteAddress: '192.168.1.4' }) as never, denied.value as never)
      expect(denied.read().status).toBe(403)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('publishes a prepared session and detaches it after flushing the imported seed', async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'dsh-conversation-import-route-prepared-')))
    const project = join(root, 'project')
    await mkdir(project)
    const sessions = new Map<string, Session>()
    let detached = 0
    const prepare = vi.fn((id: SessionId | undefined, options: { seed: readonly SessionEvent[]; meta: { cwd: string; createdAt?: number } }) => {
      const sessionId = SessionId(id ?? 'import-session-prepared-1')
      return Session.create(sessionId, options.seed, {
        version: SESSION_FORMAT_VERSION,
        id: sessionId,
        createdAt: options.meta.createdAt ?? Date.now(),
        cwd: options.meta.cwd,
        isSeeded: false,
      })
    })
    const enter = vi.fn((session: Session) => {
      sessions.set(String(session.id), session)
      return () => {
        detached += 1
        sessions.delete(String(session.id))
      }
    })
    const announce = vi.fn()
    const attachSession = vi.fn(async () => {})
    const flush = vi.fn(async () => {})
    const route = createDesktopConversationImportRoute({
      workspaceRegistry: {
        create: vi.fn(async (path: string, title: string) => ({ id: 'workspace-prepared-1', path, title, attachSession })),
      },
      sessions: {
        prepare,
        enter,
        announce,
        get: (id: SessionId) => sessions.get(String(id)),
        flush,
      },
    } as never, { capabilityToken: CAPABILITY_TOKEN })
    const seed = [{
      type: 'user/message',
      seq: 0,
      time: Date.now(),
      data: createUserMessage({ content: [{ type: 'text', text: 'prepared import' }], source: { kind: 'user' } }),
      surfaceOp: 'append',
    }]
    try {
      const result = response()
      await route.handler(request(JSON.stringify({ projectCwd: project, title: 'Prepared', sessionId: 'import-session-prepared-1', seed })) as never, result.value as never)
      expect(result.read().status).toBe(200)
      expect(result.read().body).toMatchObject({ ok: true, sessionId: 'import-session-prepared-1', eventCount: 2 })
      expect(prepare).toHaveBeenCalledTimes(1)
      expect(enter).toHaveBeenCalledTimes(1)
      expect(announce).toHaveBeenCalledTimes(1)
      expect(flush).toHaveBeenCalledTimes(1)
      expect(detached).toBe(1)
      expect(sessions.size).toBe(0)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})
