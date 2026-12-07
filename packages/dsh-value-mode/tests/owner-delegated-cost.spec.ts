import type { Context } from '@deepseek-ai/cordis'
import { describe, expect, it, vi } from 'vitest'
import { readOwnerDelegatedCost, readOwnerDelegatedTaskCost } from '../src/owner-delegated-cost.ts'

const desktop = { principalId: 'owner', source: 'desktop' }

function fixture() {
  const authority = {
    currentScope: vi.fn((): typeof desktop | undefined => desktop),
    desktopScope: vi.fn((): typeof desktop | undefined => desktop),
    canAccess: vi.fn(() => ({ allowed: true })),
    snapshot: vi.fn(() => ({ sessions: [
      { sessionId: 'owned-session', createdByPrincipalId: 'owner' },
      { sessionId: 'another-owner-session', createdByPrincipalId: 'remote' },
    ] })),
  }
  const context = { get: vi.fn((): typeof authority | undefined => authority) }
  const summary = { requestCount: 1, pricedRequests: 1, unknownRequests: 0, estimates: [{ currency: 'USD', amount: '0.001' }] }
  const summarize = vi.fn(() => summary)
  const read = () => readOwnerDelegatedCost(context as unknown as Context, summarize)
  const readTask = (sessionId: string, messageId: string) =>
    readOwnerDelegatedTaskCost(context as unknown as Context, sessionId, messageId, summarize)
  return { authority, context, read, readTask, summarize, summary }
}

describe('authenticated Desktop delegated estimates', () => {
  it('reads only registered sessions created by the current owner', () => {
    const { authority, read, summarize, summary } = fixture()
    expect(read()).toBe(summary)
    expect(authority.canAccess).toHaveBeenCalledWith(desktop, { kind: 'principal', principalId: 'owner' })
    expect(summarize).toHaveBeenCalledExactlyOnceWith(new Set(['owned-session']))
  })

  it.each([
    ['unscoped', undefined],
    ['remote transport', { principalId: 'owner', source: 'remote' }],
    ['different principal', { principalId: 'remote', source: 'desktop' }],
  ])('does not touch private receipts for a %s request', (_label, scope) => {
    const { authority, read, summarize } = fixture()
    authority.currentScope.mockReturnValue(scope)
    expect(read()).toBeUndefined()
    expect(authority.snapshot).not.toHaveBeenCalled()
    expect(summarize).not.toHaveBeenCalled()
  })

  it('omits estimates when ownership is unavailable or has no matching sessions', () => {
    const { authority, context, read, summarize } = fixture()
    context.get.mockReturnValueOnce(undefined)
    expect(read()).toBeUndefined()
    authority.canAccess.mockReturnValueOnce({ allowed: false })
    expect(read()).toBeUndefined()
    authority.snapshot.mockReturnValueOnce({ sessions: [{ sessionId: 'remote', createdByPrincipalId: 'remote' }] })
    expect(read()).toBeUndefined()
    expect(summarize).not.toHaveBeenCalled()
  })

  it('passes only the registered owner session and the requested input to the ledger', () => {
    const { readTask, summarize, summary } = fixture()
    expect(readTask('unregistered-session', 'accepted-input')).toBeUndefined()
    expect(readTask('another-owner-session', 'accepted-input')).toBeUndefined()
    expect(readTask('owned-session', 'accepted-input')).toBe(summary)
    expect(summarize).toHaveBeenCalledExactlyOnceWith('owned-session', 'accepted-input')
  })

  it('checks Desktop scope and principal access before reading the exact task', () => {
    const { authority, readTask, summarize } = fixture()
    authority.currentScope.mockReturnValueOnce({ principalId: 'owner', source: 'remote' })
    expect(readTask('owned-session', 'accepted-input')).toBeUndefined()
    authority.currentScope.mockReturnValueOnce({ principalId: 'remote', source: 'desktop' })
    expect(readTask('owned-session', 'accepted-input')).toBeUndefined()
    authority.canAccess.mockReturnValueOnce({ allowed: false })
    expect(readTask('owned-session', 'accepted-input')).toBeUndefined()
    expect(authority.snapshot).not.toHaveBeenCalled()
    expect(summarize).not.toHaveBeenCalled()
  })
})
