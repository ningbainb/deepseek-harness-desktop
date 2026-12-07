import { EventEmitter } from 'node:events'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { Readable } from 'node:stream'
import { expect, it, vi } from 'vitest'
import type { SkillAutomationCommand, SkillAutomationJob, SkillAutomationResult } from '../src/core/skill-automation.ts'
import { runSkillAutomationWhenIdle } from '../src/host/skill-automation-runtime.ts'
import { makeTaskBoardSkillAutomationRoute } from '../src/host/skill-automation-route.ts'
import type { SkillDistillationEvidence } from '../src/host/skill-opportunities-sqlite.ts'
import type { WebRoute } from '../src/host/v3-routes.ts'

const owner = () => 'local-owner'
const proof = 'a'.repeat(64)
const job: SkillAutomationJob = { taskId: 'task', leaseId: 'fixture-lease', sourceProof: proof, reviewRevision: 1, locale: 'en' }
const state = { enabled: true, revision: 1, locale: 'en' as const, drafts: [] }
const reply = { sources: 2, draft: { name: 'calendar', body: 'Review the attached calendar.', description: 'Export a calendar', baseVersion: 0, sourceProof: proof } }
const evidence: SkillDistillationEvidence = { proof, sequences: [3, 5], runs: ['one', 'two'].map(name => ({
  sessionId: `session-${name}`, requestId: `execution-${name}`, workspaceId: 'workspace', promptDigest: 'b'.repeat(64),
  afterSeq: 0, startedAt: 10, finishedAt: 20,
})) }

function fixture() {
  let available = true
  let enabled = true
  let idle = true
  let due = true
  const allowsIdleWork = vi.fn(async () => idle)
  const source = { read: vi.fn(async () => [{ kind: 'calendar-timed' as const, recovered: false }]) }
  const store = {
    skillAutomation: vi.fn(async (_owner: () => string | undefined, input: SkillAutomationCommand): Promise<SkillAutomationResult> => {
      switch (input.kind) {
        case 'due': return { kind: due ? 'due' : 'idle' }
        case 'claim': case 'validate': return enabled ? { kind: 'job', job } : { kind: 'idle' }
        case 'finish': return { kind: 'finished' }
        case 'state': case 'settings': case 'dismiss': return { kind: 'state', state }
        case 'preview': return { kind: 'preview', reply, reviewRevision: 1 }
      }
    }),
    skillCandidates: vi.fn(),
    skillDistillationEvidence: vi.fn(async () => evidence),
  }
  const context = {
    reviewOwner: owner,
    resolveSource: () => source,
    resolveArtifacts: () => ({ pack: () => new Uint8Array(), format: (input: { name: string; description: string; body: string }) => ({
      path: `${input.name}/SKILL.md`, text: input.body, description: input.description, bodyOffset: 0,
    }) }),
    canReadRun: () => available,
  }
  return { store, context, source, allowsIdleWork, run: () => runSkillAutomationWhenIdle(store, context, allowsIdleWork),
    setAvailable: (value: boolean) => { available = value }, setEnabled: (value: boolean) => { enabled = value },
    setIdle: (value: boolean) => { idle = value }, setDue: (value: boolean) => { due = value } }
}

it('checks the durable queue before consulting the device and leaves active devices untouched', async () => {
  const f = fixture()
  f.setDue(false)
  await f.run()
  expect(f.allowsIdleWork).not.toHaveBeenCalled()
  f.setDue(true)
  f.setIdle(false)
  await f.run()
  expect(f.store.skillAutomation.mock.calls.map(([, command]) => command.kind)).toEqual(['due', 'due'])
  expect(f.source.read).not.toHaveBeenCalled()
})

it('checks the exact lease before SDK reads and finishes the private draft without publishing a skill', async () => {
  const f = fixture()
  f.source.read.mockImplementation(async () => {
    expect(f.store.skillAutomation.mock.calls.at(-1)?.[1].kind).toBe('validate')
    return [{ kind: 'calendar-timed', recovered: false }]
  })
  await f.run()
  expect(f.source.read).toHaveBeenCalledTimes(2)
  expect(f.store.skillCandidates).not.toHaveBeenCalled()
  expect(f.store.skillAutomation.mock.calls.at(-1)?.[1]).toMatchObject({ kind: 'finish', outcome: 'ready', draft: {
    sources: 2, draft: { sourceProof: proof, body: expect.stringContaining('explicit UTC offset') },
  } })
})

it('defers on revoked authorization before reads and on renewed foreground activity before publish', async () => {
  const revoked = fixture()
  revoked.store.skillDistillationEvidence.mockImplementationOnce(async () => {
    revoked.setEnabled(false)
    return evidence
  })
  await revoked.run()
  expect(revoked.source.read).not.toHaveBeenCalled()
  expect(revoked.store.skillAutomation.mock.calls.at(-1)?.[1]).toMatchObject({ kind: 'finish', outcome: 'defer' })
  const busy = fixture()
  busy.source.read.mockImplementation(async () => {
    busy.setIdle(false)
    return [{ kind: 'calendar-timed', recovered: false }]
  })
  await busy.run()
  expect(busy.store.skillAutomation.mock.calls.at(-1)?.[1]).toMatchObject({ kind: 'finish', outcome: 'defer' })
})

async function request(route: WebRoute, { query = '', body, admitted = true }: { query?: string; body?: unknown; admitted?: boolean } = {}) {
  const input = Object.assign(Readable.from(body === undefined ? [] : [JSON.stringify(body)]), {
    url: route.path + query, method: body === undefined ? 'GET' : 'POST', socket: { remoteAddress: '127.0.0.1' },
    headers: { host: 'localhost:31337', origin: 'http://localhost:31337', 'content-type': 'application/json' },
  })
  const response = Object.assign(new EventEmitter(), { writeHead: vi.fn(), end: vi.fn() })
  await route.handler(input as unknown as IncomingMessage, response as unknown as ServerResponse, admitted ? { principal: { kind: 'owner' } } as never : undefined)
  return { status: response.writeHead.mock.calls[0]?.[0], body: JSON.parse(response.end.mock.calls[0]?.[0] ?? 'null') }
}

it('requires the local owner and lets them revoke permission with the scheduler unavailable', async () => {
  const f = fixture()
  const route = makeTaskBoardSkillAutomationRoute(f.store, owner, () => false, f.context.canReadRun)
  expect(await request(route, { admitted: false })).toMatchObject({ status: 403 })
  expect(f.store.skillAutomation).not.toHaveBeenCalled()
  expect(await request(route, { body: { kind: 'claim', leaseId: 'not-public' } })).toMatchObject({ status: 400 })
  const settings = { kind: 'settings', enabled: true, revision: 1, locale: 'en' }
  expect(await request(route, { body: settings })).toMatchObject({ status: 503 })
  expect(await request(route, { body: { ...settings, enabled: false } })).toMatchObject({ status: 200, body: { available: false } })
})

it('returns pending draft text only while its exact approved source runs remain accessible', async () => {
  const f = fixture()
  const route = makeTaskBoardSkillAutomationRoute(f.store, owner, () => false, f.context.canReadRun)
  const query = `?taskId=task&sourceProof=${proof}`
  expect(await request(route, { query })).toEqual({ status: 200, body: reply })
  f.setAvailable(false)
  expect(await request(route, { query })).toMatchObject({ status: 409 })
  expect(f.source.read).not.toHaveBeenCalled()
})
