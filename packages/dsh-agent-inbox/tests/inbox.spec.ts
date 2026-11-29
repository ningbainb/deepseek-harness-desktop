import { describe, expect, it } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import type { WebRoute } from '@deepseek-ai/dsh-host-webserver'
import { apply, argumentCount } from '../src/index.ts'
import { changes, parseStatus, preview } from '../src/host/git.ts'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

function approvalJournal(session: object) {
  const observers: Array<(session: object, event: unknown) => void> = []
  const emit = (type: string, data: object) => {
    for (const listener of observers) listener(session, { type, data: { id: 'audit', ...data } })
  }
  return {
    subscribe: (fn: unknown) => observers.push(fn as (session: object, event: unknown) => void),
    asked: (toolName: string, callId?: string) => emit('approval/asked', { toolName, callId }),
    decided: (outcome: unknown) => { emit('approval/decided', { outcome }); return outcome },
  }
}

describe('approval summary', () => {
  it('exposes only the argument count', () => {
    expect(argumentCount('{"token":"secret","script":"sensitive"}')).toBe(2)
    expect(argumentCount('invalid')).toBeUndefined()
    expect(argumentCount('"secret"')).toBeUndefined()
    expect(argumentCount(' '.repeat(100_000))).toBeUndefined()
  })
})

describe('Git file inventory', () => {
  it('rejects traversal and path aliases before accessing the workspace', async () => {
    const missing = join(tmpdir(), 'dsh-inbox-missing-' + crypto.randomUUID())
    for (const path of ['../outside.txt', 'dir/../file.txt', './file.txt', '.']) {
      expect(await preview(missing, path)).toBeUndefined()
    }
  })

  it('retains whitespace and separates NUL-terminated entries', () => {
    expect(parseStatus(' M a file\0?? line\nbreak\0 D deleted\0')).toEqual([
      { status: ' M', path: 'a file' },
      { status: '??', path: 'line\nbreak' },
      { status: ' D', path: 'deleted' },
    ])
  })
})

it('preserves the official answerer while accepting a local decision at most once', async () => {
  const sessionId = '44793428-2312-4efd-90e0-5c0fda610931'
  const session = { id: sessionId, seq: 0 }
  const journal = approvalJournal(session)
  let id = ''
  const scope = { principalId: 'local-owner', source: 'desktop' }
  let current: typeof scope | undefined = scope
  let onApproval!: (request: { agent: { session: typeof session }; toolName: string; signal: AbortSignal }, next: () => Promise<string>) => Promise<string>
  let route!: WebRoute
  const cleanup: (() => void)[] = []
  apply({
    provide: () => () => {},
    get: (key: string) => key === 'desktopAgentInbox' ? true : undefined,
    on: (event: string, handler: typeof onApproval) => {
      if (event === 'approval/request') onApproval = handler
      if (event === 'session/event') journal.subscribe(handler)
    },
    effect: (callback: () => () => void) => { cleanup.push(callback()) },
    sessions: { list: () => [session] },
    userScope: { desktopScope: () => scope, currentScope: () => current, canAccess: () => ({ allowed: true }) },
    webServer: { register: (row: WebRoute) => { route = row; return () => {} } },
  } as unknown as Context)
  const abort = new AbortController()
  let official!: (answer: string) => void
  const downstream = new Promise<string>(resolve => { official = resolve })
  journal.asked('write')
  const approval = onApproval({ agent: { session }, toolName: 'write', signal: abort.signal }, () => downstream).then(journal.decided)
  async function call(action: string, method = 'GET') {
    let code = 0
    let result: unknown
    await route.handler({
      url: '/api/dsh-agent-inbox/' + action,
      method,
      headers: { 'x-dsh-agent-inbox': '1', 'x-dsh-approval-id': id, 'x-dsh-approval-decision': 'allowed-once' },
      socket: { remoteAddress: '127.0.0.1' },
    } as Parameters<WebRoute['handler']>[0], {
      writeHead(value: number) { code = value },
      end(text: string) { result = JSON.parse(text) },
    } as Parameters<WebRoute['handler']>[1], { principal: { kind: 'owner' } } as Parameters<WebRoute['handler']>[2])
    return { code, result }
  }

  current = undefined
  expect((await call('decision', 'POST')).code).toBe(403)
  current = scope
  const pending = (await call('pending')).result as { id: string; sessionId: string; toolName: string }[]
  expect(pending).toEqual([expect.objectContaining({ sessionId, toolName: 'write' })])
  id = pending[0].id
  expect((await call('decision', 'POST')).code).toBe(200)
  expect(await approval).toBe('allowed-once')
  expect((await call('decision', 'POST')).code).toBe(409)
  official('rejected')
  for (const dispose of cleanup) dispose()
})

it('binds mobile review to the device, resource grant and a single pending occurrence', async () => {
  type Workbench = import('../src/workbench/types.ts').WorkbenchService
  const session = { id: 's-test', seq: 1, eventAt: () => ({ type: 'tool/call', data: { callId: 'call1', name: 'read', arguments: '{"file":"README.md"}' }, seq: 0, time: 1 }), requestContext: () => undefined }
  let device = 'phone-a'
  const journal = approvalJournal(session)
  let allowed = true
  let service!: Workbench
  let approve!: (request: unknown, next: () => Promise<unknown>) => Promise<unknown>
  apply({
    get: (key: string) => key === 'desktopAgentInbox' ? true : undefined,
    provide: (_: string, value: Workbench) => { service = value },
    on: (key: string, listener: typeof approve) => {
      if (key === 'approval/request') approve = listener
      if (key === 'session/event') journal.subscribe(listener)
    },
    sessions: { list: () => [session] }, effect: () => {},
    userScope: { currentScope: () => ({ principalId: 'owner', deviceId: device, source: 'remote' }), canAccess: () => ({ allowed }) },
  } as unknown as Context)
  journal.asked('read', 'call1')
  const answer = approve({ agent: {session}, toolName: 'read', callId: 'call1' }, () => new Promise(() => {})).then(journal.decided)
  const row = (await service.snapshot()).rows.find(item => item.status === 'approval')!
  expect(row).not.toHaveProperty('arguments')
  const review = service.detail(row.requestId!)!
  expect(review.arguments).toContain('README.md')
  device = 'phone-b'
  expect(service.decide(row.requestId!, 'allowed-once', review.reviewId)).toBe(false)
  device = 'phone-a'; allowed = false
  expect(service.detail(row.requestId!)).toBeUndefined()
  expect(service.decide(row.requestId!, 'allowed-once', review.reviewId)).toBe(false)
  allowed = true
  expect(await service.decide(row.requestId!, 'allowed-once', review.reviewId)).toBe(true)
  expect(await answer).toBe('allowed-once')
  expect(service.decide(row.requestId!, 'allowed-once', review.reviewId)).toBe(false)
})

it('reports scoped Git changes and loads a literal file diff', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'dsh-inbox-test-')))
  try {
    const git = (...args: string[]) => execFileSync('git', args, { cwd: root, windowsHide: true, stdio: 'ignore' })
    git('init')
    const workspace = join(root, 'workspace')
    await mkdir(workspace)
    await writeFile(join(workspace, 'file name.txt'), 'old\n')
    await writeFile(join(root, 'outside.txt'), 'old\n')
    git('add', '.')
    git('-c', 'user.name=Test', '-c', 'user.email=test@example.org', '-c', 'commit.gpgsign=false', 'commit', '-m', 'fixture')
    await writeFile(join(workspace, 'file name.txt'), 'old\nnew\n')
    await writeFile(join(root, 'outside.txt'), 'changed\n')
    expect((await changes(workspace)).files).toEqual([{ path: 'file name.txt', status: ' M', added: 1, removed: 0 }])
    expect((await preview(workspace, 'file name.txt'))?.text).toContain('+new')
    expect(await preview(workspace, '../outside.txt')).toBeUndefined()
  } finally { await rm(root, { recursive: true, force: true }) }
})
