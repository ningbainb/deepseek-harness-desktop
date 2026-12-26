import { expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { ApprovalService, type ApprovalRequest, type ApprovalOutcome } from '../src/host/sdk-adapter.ts'
import { apply } from '../src/index.ts'
import type { WorkbenchService } from '../src/workbench/types.ts'
import type { Session, SessionEvent } from '../src/host/sdk-adapter.ts'

// Run the installed SDK request/decide methods. The fixture supplies its open-turn
// projection, journal sink and waterfall, with native as an independent outer answerer.
function fixture() {
  const events = [{ type: 'tool/call', data: { callId: 'c', name: 'read', arguments: '{"path":"a"}' }, seq: 0, time: 1 }] as SessionEvent[]
  const observers: ((session: Session, event: SessionEvent) => void)[] = []
  const session = {
    id: 'session-a', get seq() { return events.length }, eventAt: (seq: number) => events[seq], requestContext: () => undefined,
    append(type: string, data: unknown) {
      const event = { type, data, seq: events.length, time: Date.now() } as SessionEvent
      events.push(event)
      for (const listener of observers) listener(session as unknown as Session, event)
    },
  }
  let workbench!: WorkbenchService
  let inbox!: (req: ApprovalRequest, next: () => Promise<ApprovalOutcome>) => Promise<ApprovalOutcome>
  apply({
    get: (key: string) => key === 'desktopWorkbench' ? true : undefined,
    provide: (_: string, service: WorkbenchService) => { workbench = service },
    on(key: string, fn: never) {
      if (key === 'session/event') observers.push(fn)
      if (key === 'approval/request') inbox = fn
    },
    sessions: { list: () => [session] }, effect: () => {},
    userScope: { currentScope: () => ({ deviceId: 'phone', source: 'remote' }), canAccess: () => ({ allowed: true }) },
  } as unknown as Context)
  let answerNative!: (outcome: ApprovalOutcome) => void
  const native = new Promise<ApprovalOutcome>(resolve => { answerNative = resolve })
  const dispatch = new Context()
  const paused: string[] = []
  const resumed: string[] = []
  dispatch.on('agent/paused', ({ id }) => { paused.push(id) })
  dispatch.on('agent/resumed', ({ id }) => { resumed.push(id) })
  dispatch.on('approval/request', req => Promise.race([native, inbox(req, () => new Promise(() => {}))]))
  const sdk = Object.create(ApprovalService.prototype, {
    approvalProjectionHandle: { value: { stateOf: () => ({ turnOpen: true }) } },
    config: { value: { policy: 'ask' } },
    ctx: { value: dispatch },
  }) as ApprovalService
  const request = { agent: { session }, toolName: 'read', callId: 'c' } as unknown as ApprovalRequest
  return { sdk, request, native: answerNative, workbench, events, paused, resumed }
}

it.each(['IM', 'phone', 'native', 'concurrent'])('admits only one decision when %s answers and retires every other surface', async winner => {
  const f = fixture()
  const pending = f.sdk.request(f.request)
  await Promise.resolve()
  const row = (await f.workbench.snapshot()).rows.find(r => r.status === 'approval')!
  const detail = f.workbench.detail(row.requestId!)!
  const seen: ApprovalOutcome[] = []
  const stop = f.workbench.approvals!.observe(f.request, outcome => seen.push(outcome))
  const im = () => f.workbench.approvals!.claim(f.request, 'rejected')
  const phone = () => f.workbench.decide(row.requestId!, 'allowed-once', detail.reviewId)
  let outcome: ApprovalOutcome
  if (winner === 'native') {
    f.native('rejected')
    outcome = await pending
    expect([im(), phone()]).toEqual([false, false])
  } else {
    const [first, second] = winner === 'phone' ? [phone, im] : [im, phone]
    const accepted = winner === 'concurrent'
      ? await Promise.all([Promise.resolve().then(first), Promise.resolve().then(second)])
      : await Promise.all([first(), second()])
    expect(accepted).toEqual([true, false])
    outcome = await pending
  }
  expect(outcome).toBe(winner === 'phone' ? 'allowed-once' : 'rejected')
  expect(seen).toEqual([outcome])
  expect((await f.workbench.snapshot()).rows.filter(r => r.status === 'approval')).toEqual([])
  const asked = f.events.filter(e => e.type === 'approval/asked')
  const decided = f.events.filter(e => e.type === 'approval/decided')
  expect(asked).toHaveLength(1)
  expect(f.paused).toHaveLength(1)
  expect(f.resumed).toEqual(f.paused)
  expect(decided.map(e => e.data)).toEqual([{ id: asked[0]!.data.id, outcome }])
  stop()
})

it('reports the actual SDK journal result when native and a reviewed phone respond in the same turn', async () => {
  const f = fixture()
  const answer = f.sdk.request(f.request)
  await Promise.resolve()
  const row = (await f.workbench.snapshot()).rows.find(r => r.status === 'approval')!
  const detail = f.workbench.detail(row.requestId!)!
  f.native('rejected')
  const accepted = f.workbench.decide(row.requestId!, 'allowed-once', detail.reviewId)
  expect(await answer).toBe('rejected')
  expect(await accepted).toBe(false)
  expect(f.events.filter(event => event.type === 'approval/decided')).toHaveLength(1)
})

it('leaves concurrent indistinguishable asks for native and never grants either through the wrong occurrence', async () => {
  const f = fixture()
  const first = f.sdk.request(f.request)
  const second = f.sdk.request({ ...f.request })
  await Promise.resolve()
  expect(f.workbench.approvals!.canReview(f.request)).toBe(false)
  expect(f.workbench.approvals!.claim(f.request, 'allowed-once')).toBe(false)
  expect((await f.workbench.snapshot()).rows.some(r => r.status === 'approval')).toBe(false)
  f.native('rejected')
  expect(await Promise.all([first, second])).toEqual(['rejected', 'rejected'])
})
