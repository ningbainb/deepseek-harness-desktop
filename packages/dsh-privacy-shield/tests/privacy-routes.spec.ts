import { Readable } from 'node:stream'
import { describe, expect, it, vi } from 'vitest'
import { apply } from '../src/index.ts'
import type { Context } from '@deepseek-ai/cordis'
import { privacyRoute } from '../src/core/types.ts'

function fixture(current: string | undefined = 'desktop', port = 0) {
  const service = { state: vi.fn(() => ({ effectivePolicy: { ui: { showDockBadge: true } } })), update: vi.fn(), repairApplication: vi.fn(), record: vi.fn() }
  const register = vi.fn()
  const host = {
    desktopPrivacyShield: service, provide: vi.fn(), on: vi.fn(), inject: vi.fn(),
    effect: (setup: () => () => void) => setup(), webServer: { port, register },
    userScope: { currentScope: () => current && { source: current, principalId: 'owner' }, desktopScope: () => ({source:'desktop',principalId:'owner'}),
      availabilityState: () => 'ready' },
  }
  apply(host as unknown as Context)
  const request = async (method: string, action: string, text?: string, header = '1', kind = 'owner') => {
    const req = Object.assign(Readable.from(text ? [text] : []), { url: privacyRoute + '/' + action, method, headers: { 'x-dsh-privacy-shield': header }, socket: { remoteAddress: '127.0.0.1' } })
    const res = { writeHead: vi.fn(), end: vi.fn() }
    await register.mock.calls[0][0].handler(req, res, { principal: { kind } })
    return { status: res.writeHead.mock.calls[0][0], body: JSON.parse(res.end.mock.calls[0][0]) }
  }
  return { request, service, register }
}

describe('desktop privacy bridge', () => {
  it('does not mount on the HTTP listener', () => expect(fixture('desktop', 8080).register).not.toHaveBeenCalled())
  it('requires local ownership, scoped pipe provenance and an explicit request header', async () => {
    for (const [source, header, kind] of [['remote','1','owner'],['','1','owner'],['desktop','','owner'],['desktop','1','guest']]) {
      const f = fixture(source)
      expect((await f.request('POST','clear-audit',undefined,header,kind)).status).toBe(403)
      expect(f.service.state).not.toHaveBeenCalled()
    }
  })
  it('rejects malformed or oversized input without changing any policy', async () => {
    const f = fixture()
    for (const body of ['{','[]','"abc"',JSON.stringify({ value:'x'.repeat(33000) })]) {
      expect((await f.request('PUT','config',body)).status).toBe(400)
    }
    expect(f.service.update).not.toHaveBeenCalled()
  })
  it('limits repair to the authenticated desktop owner and returns the resulting state', async () => {
    for (const [source, header, kind] of [['remote','1','owner'],['','1','owner'],['desktop','','owner'],['desktop','1','guest']]) {
      const f = fixture(source)
      expect((await f.request('POST', 'repair-application', undefined, header, kind)).status).toBe(403)
      expect(f.service.repairApplication).not.toHaveBeenCalled()
    }
    const f = fixture()
    expect((await f.request('POST', 'repair-application')).body).toEqual(f.service.state())
    expect(f.service.repairApplication).toHaveBeenCalledOnce()
  })
  it('returns committed state and admits only enumerated DLP audit decisions', async () => {
    const f = fixture()
    expect((await f.request('PUT','config','{"ui":{"showDockBadge":true}}')).body).toEqual(f.service.state())
    expect(f.service.update).toHaveBeenCalledWith({ ui: {showDockBadge:true} })
    expect((await f.request('POST','dlp-event','{"decision":"unrecognized text"}')).status).toBe(400)
    expect(f.service.record).not.toHaveBeenCalled()
    expect((await f.request('POST','dlp-event','{"decision":"cancelled"}')).status).toBe(200)
    expect(f.service.record).toHaveBeenCalledWith('dlp','prompted','composer','cancelled')
  })
})
