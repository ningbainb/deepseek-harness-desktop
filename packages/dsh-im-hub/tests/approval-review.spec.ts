import type { Context } from '@deepseek-ai/cordis'
import { describe, expect, it, vi } from 'vitest'
import { ApprovalBridge, ImHubManager, defaultAccessPolicy } from '../src/index.ts'
import { defaultSettings } from '../src/core/settings.ts'
import { approvalDestination } from '../src/host/core/approval-destination.ts'
import type { ApprovalOutcome, ApprovalRequestLike } from '../src/core/host-types.ts'

const policy = { ...defaultAccessPolicy(), allowUsers: ['owner'] }
const command = { name: 'bash', callId: 'call', arguments: '{"command":"npm test"}' }
const makeEvent = (type: string, data: Record<string, unknown>) => ({ type, data })
function run(options: { raw?: string; duplicate?: boolean; missingId?: boolean; name?: string; trusted?: boolean; reason?: string } = {}) {
  const call = makeEvent('tool/call', { ...command, name: options.name ?? 'bash', arguments: options.raw ?? command.arguments })
  const events = [call, makeEvent('approval/asked', { id: 'audit', toolName: 'bash', callId: 'call' })]
  if (options.duplicate) events.push(call)
  const request: ApprovalRequestLike = { agent: { id: 'a', followup: vi.fn(), whenIdle: vi.fn(), session: { snapshotEvents: () => events } },
    callId: options.missingId ? undefined : 'call', toolName: 'bash', reason: options.reason }
  let reviewer = options.trusted === false ? undefined : 'owner'
  const sendPrompt = vi.fn(async (_text: string) => {})
  const bridge = new ApprovalBridge({ dualApproval: false, lookupBinding: () => ({ conversationKey: 'chat', reviewerId: reviewer, sendPrompt }) })
  let desktop!: (outcome: ApprovalOutcome) => void
  const next = vi.fn(() => new Promise<ApprovalOutcome>(resolve => { desktop = resolve }))
  return { bridge, request, events, next, sendPrompt, changeReviewer() { reviewer = undefined }, desktop: (v: ApprovalOutcome) => desktop(v) }
}

describe('IM review and the Host decision', () => {
  it('submits a standalone decision once without reporting an SDK receipt', async () => {
    const { bridge, request, next } = run()
    const outcome = bridge.handleRequest(request, next)
    const [{ id }] = bridge.pendingForConversation('chat')
    expect(await bridge.resolveByIdConfirmed(id, 'rejected')).toBe(false)
    expect(await outcome).toBe('rejected')
    expect(bridge.resolveById(id, 'allowed-once')).toBe(false)
  })

  it('retains the claim when the Host cannot tell whether it consumed the decision', async () => {
    const { bridge, request, next } = run()
    const claim = vi.fn(() => { throw new Error('Host acknowledgement lost') })
    const stop = bridge.install({ get: () => ({ approvals: { claim, observe: () => () => {} } }), on: () => () => {} } as unknown as Context)
    const outcome = bridge.handleRequest(request, next)
    const [{ id }] = bridge.pendingForConversation('chat')
    expect(await bridge.submitById(id, 'rejected')).toBe('unconfirmed')
    expect(bridge.resolveFromIm('chat', id, 'rejected', 'owner', policy).ok).toBe(false)
    expect(await bridge.resolveByIdConfirmed(id, 'rejected')).toBe(false)
    expect(claim).toHaveBeenCalledTimes(1)
    stop()
    await outcome
  })

  it.each(['match', 'mismatch', 'error'] as const)('waits for the Host receipt and refuses a second claim (%s)', async receipt => {
    const { bridge, request, next } = run()
    const journal = Promise.withResolvers<boolean>()
    const claim = vi.fn(() => true)
    const confirm = vi.fn(() => journal.promise)
    const approvals = { claim, confirm, observe: () => () => {} }
    const stop = bridge.install({ get: () => ({ approvals }), on: () => () => {} } as unknown as Context)
    const outcome = bridge.handleRequest(request, next)
    await new Promise<void>(resolve => setImmediate(resolve))
    const [{ id }] = bridge.pendingForConversation('chat')
    const submission = bridge.submitById(id, 'allowed-once')
    expect(confirm).toHaveBeenCalledWith(request, 'allowed-once')
    expect(bridge.resolveFromIm('chat', id, 'rejected', 'owner', policy).ok).toBe(false)
    expect(bridge.resolveById(id, 'allowed-once')).toBe(false)
    if (receipt === 'error') journal.reject(new Error('Host disconnected'))
    else journal.resolve(receipt === 'match')
    expect(await submission).toBe(receipt === 'match' ? 'confirmed' : 'submitted')
    expect(claim).toHaveBeenCalledTimes(1)
    stop()
    await outcome
  })

  it('limits approval delivery to configured recipients, fixed HTTPS endpoints and explicit allowlists', () => {
    const settings = defaultSettings()
    settings.enabled = settings.channels.webhook.enabled = true
    Object.assign(settings.channels.webhook, { signingSecret: 'local-test-only', outboundUrl: 'https://configured.invalid/messages', access: policy })
    const bound = { audience: { chatType: 'direct' as const, senderId: 'owner' } }
    expect(approvalDestination(settings, 'webhook', 'chat', bound).reviewerId).toBe('owner')
    expect(approvalDestination(settings, 'webhook', 'chat', { ...bound, lastReplyContext: { replyUrl: 'https://other.invalid' } }).notify).toBe(false)
    settings.channels.webhook.access = { ...policy, allowUsers: ['*', 'owner'] }
    expect(approvalDestination(settings, 'webhook', 'chat', bound).reviewerId).toBeUndefined()
    settings.channels.dingtalk.enabled = true
    expect(approvalDestination(settings, 'dingtalk', 'chat', { ...bound, lastReplyContext: { sessionWebhook: 'https://other.invalid' } }).notify).toBe(false)
  })

  it('sends no configured credentials to an inbound override for an approval or rejection reply', async () => {
    const settings = defaultSettings()
    settings.enabled = settings.channels.webhook.enabled = true
    Object.assign(settings.channels.webhook, { signingSecret: 'local-test-only', outboundUrl: 'https://configured.invalid/messages',
      outboundHeaders: { authorization: 'local-fixture' }, access: policy })
    const network = vi.fn(async () => new Response('ok'))
    const manager = new ImHubManager({ initialSettings: settings, fetchImpl: network })
    try {
      for (const text of ['/approve test', '/reject test']) {
        await manager.handleInbound({ text, channel: 'webhook', chatType: 'direct', senderId: 'owner', conversationId: 'chat',
          messageId: text, receivedAt: 1, replyContext: { replyUrl: 'https://other.invalid' } })
      }
      expect(network).not.toHaveBeenCalled()
    } finally { await manager.dispose() }
  })

  it.each([
    { raw: '{"command":"npm test","password":"private-fixture"}' }, { raw: '{"command":"npm test","command":"git status"}' },
    { raw: '{"command":"' + 'a'.repeat(410) + '"}' }, { raw: '{"command":"curl https://test.invalid/private-fixture"}' },
    { raw: 'private-fixture' }, { missingId: true }, { name: 'something_else' }, { duplicate: true },
    { trusted: false }, { reason: 'private-fixture' },
  ])('routes incomplete, ambiguous or private details to the original session', async options => {
    const { bridge, request, next, sendPrompt, desktop } = run(options)
    const result = bridge.handleRequest(request, next)
    const [{ id }] = bridge.pendingForConversation('chat')
    const message = sendPrompt.mock.calls[0][0]
    expect(message).toContain('original session')
    expect(message).toContain('/reject')
    expect(message).not.toMatch(/\/approve|npm test|private-fixture|https?:|aaaaa/u)
    expect(next).toHaveBeenCalledTimes(1)
    expect(bridge.resolveFromIm('chat', id, 'allowed-once', 'owner', policy).ok).toBe(false)
    expect(bridge.resolveById(id, 'allowed-once')).toBe(false)
    desktop('allowed-once')
    expect(await result).toBe('allowed-once')
    expect(bridge.resolveById(id, 'rejected')).toBe(false)
  })

  it('rechecks the channel, exact call and current audit state before accepting', async () => {
    const { bridge, request, events, next, sendPrompt, changeReviewer } = run()
    const result = bridge.handleRequest(request, next)
    const [{ id }] = bridge.pendingForConversation('chat')
    await new Promise<void>(resolve => setImmediate(resolve))
    expect(sendPrompt.mock.calls[0][0]).toContain('{"command":"npm test"}')
    expect(bridge.resolveFromIm('chat', id, 'allowed-once', 'owner', { ...policy, mode: 'open' }).ok).toBe(false)
    events.push(makeEvent('approval/asked', { id: 'second', callId: 'call', toolName: 'bash' }))
    expect(bridge.resolveFromIm('chat', id, 'allowed-once', 'owner', policy).ok).toBe(false)
    events.pop()
    changeReviewer()
    expect(bridge.resolveById(id, 'allowed-once')).toBe(false)
    expect(next).toHaveBeenCalledTimes(1)
    expect(bridge.resolveFromIm('chat', id, 'rejected', 'owner', policy).ok).toBe(true)
    expect(await result).toBe('rejected')
  })

  it('shares the exact request with the Host arbiter and withdraws an externally decided request', async () => {
    const { bridge, request, next } = run()
    let peer!: (outcome: ApprovalOutcome) => void
    const claim = vi.fn(() => false)
    const observe = vi.fn((_request: object, notify: typeof peer) => { peer = notify; return () => {} })
    const stop = bridge.install({ get: () => ({ approvals: { claim, observe } }), on: () => () => {} } as unknown as Context)
    const result = bridge.handleRequest(request, next)
    await new Promise<void>(resolve => setImmediate(resolve))
    const [{ id }] = bridge.pendingForConversation('chat')
    expect(observe.mock.calls[0][0]).toBe(request)
    expect(bridge.resolveFromIm('chat', id, 'allowed-once', 'owner', policy).ok).toBe(false)
    expect(claim).toHaveBeenCalledWith(request, 'allowed-once')
    peer('rejected')
    expect(await result).toBe('rejected')
    expect(bridge.pendingCount()).toBe(0)
    expect(bridge.resolveById(id, 'allowed-once')).toBe(false)
    stop()
  })
})
