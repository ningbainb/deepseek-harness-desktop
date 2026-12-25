import { createHash } from 'node:crypto'
import { afterEach, expect, it, vi } from 'vitest'
import { RelayConnectionController } from '../src/relay-connect.ts'

const controllers: RelayConnectionController[] = []
afterEach(() => { controllers.splice(0).forEach(controller => controller.dispose()) })
async function fixture(configure = vi.fn(async (_key: unknown) => {}), lifetime = 300_000) {
  const controller = new RelayConnectionController(configure, lifetime)
  controllers.push(controller)
  const connection = await controller.start()
  const parameters = new URLSearchParams(new URL(connection.url!).hash.slice(1))
  const url = `http://127.0.0.1:${parameters.get('port')}/complete`
  const state = parameters.get('state')!
  const post = (origin = 'https://api.1521003.xyz', candidate = state) => fetch(url, {
    method: 'POST', headers: { origin, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ state: candidate, apiKey: 'test-only-key' }),
  })
  return { controller, configure, post, url, state }
}

it('requires the exact relay origin and unguessable state, then stores once without exposing the Key', async () => {
  const f = await fixture()
  expect((await f.post('https://attacker.invalid')).status).toBe(403)
  expect((await f.post(undefined, '0'.repeat(64))).status).toBe(403)
  expect(f.configure).not.toHaveBeenCalled()
  const response = await f.post()
  expect(response.status).toBe(200)
  const receipt = await response.text()
  expect(receipt).not.toContain('test-only-key')
  expect(receipt).not.toContain(f.state)
  expect(receipt).not.toContain('dsh-community://')
  expect(receipt).toContain('切回刚才打开的 DSH 窗口')
  expect(f.configure).toHaveBeenCalledExactlyOnceWith('test-only-key')
  const returnReceipt = createHash('sha256').update(f.state).digest('hex')
  expect(f.controller.status()).toEqual({ phase: 'connected', returnReceipt })
  expect(f.controller.cancel()).toEqual({ phase: 'connected', returnReceipt })
  expect(receipt).not.toContain(returnReceipt)
  await expect(f.post()).rejects.toThrow()
})

it('returns the same usable browser handoff to overlapping start requests', async () => {
  const controller = new RelayConnectionController(vi.fn())
  controllers.push(controller)
  const [first, second] = await Promise.all([controller.start(), controller.start()])
  expect(first.phase).toBe('pending')
  expect(second).toEqual(first)
  expect(new URL(second.url!).protocol).toBe('https:')
})

it('does not publish a stale URL when the host stops during listener startup', async () => {
  const controller = new RelayConnectionController(vi.fn())
  controllers.push(controller)
  const starting = controller.start()
  controller.dispose()
  expect(await starting).toEqual({ phase: 'idle' })
  expect(controller.status()).toEqual({ phase: 'idle' })
  expect((await controller.start()).phase).toBe('pending')
})

it('rejects concurrent duplicate submissions while the authorized write settles', async () => {
  let finish!: () => void
  const configure = vi.fn(() => new Promise<void>(resolve => { finish = resolve }))
  const f = await fixture(configure)
  const first = f.post()
  await vi.waitFor(() => expect(f.controller.status().phase).toBe('connecting'))
  expect((await f.post()).status).toBe(403)
  expect(f.controller.cancel().phase).toBe('connecting')
  finish()
  expect((await first).status).toBe(200)
  expect(configure).toHaveBeenCalledTimes(1)
})

it('cancels and expires listeners, and a retry gets a fresh state', async () => {
  const f = await fixture()
  expect(f.controller.cancel().phase).toBe('cancelled')
  await expect(f.post()).rejects.toThrow()
  const next = await f.controller.start()
  expect(new URLSearchParams(new URL(next.url!).hash.slice(1)).get('state')).not.toBe(f.state)
  const expired = await fixture(undefined, 40)
  await vi.waitFor(() => expect(expired.controller.status()).toEqual({ phase: 'expired' }))
  await expect(expired.post()).rejects.toThrow()
})

it('reports only stable failure state when configuration fails', async () => {
  const f = await fixture(vi.fn(async () => { throw new Error('private-provider-detail') }))
  const response = await f.post()
  expect(response.status).toBe(400)
  const receipt = await response.text()
  expect(receipt).not.toContain('private-provider-detail')
  expect(receipt).not.toContain('dsh-community://')
  expect(receipt).toContain('切回刚才打开的 DSH 窗口')
  expect(f.controller.status()).toEqual({ phase: 'failed' })
})

it('surfaces safe error codes and actionable bilingual feedback for network and offline failures', async () => {
  const onError = vi.fn()
  const unreachable = new RelayConnectionController(
    vi.fn(async () => { throw Object.assign(new Error('secret-token-leak'), { code: 'relay-unreachable' }) }),
    300_000,
    {
      codeOf: error => (error as { code?: string })?.code,
      onError,
    },
  )
  controllers.push(unreachable)
  const uConn = await unreachable.start()
  const uParams = new URLSearchParams(new URL(uConn.url!).hash.slice(1))
  const uRes = await fetch(`http://127.0.0.1:${uParams.get('port')}/complete`, {
    method: 'POST',
    headers: { origin: 'https://api.1521003.xyz', 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ state: uParams.get('state')!, apiKey: 'test-only-key' }),
  })
  expect(uRes.status).toBe(400)
  const uHtml = await uRes.text()
  expect(uHtml).toContain('代理设置')
  expect(uHtml).not.toContain('secret-token-leak')
  expect(uHtml).not.toContain('test-only-key')
  expect(unreachable.status()).toEqual({ phase: 'failed', errorCode: 'relay-unreachable' })
  expect(onError).toHaveBeenCalledTimes(1)
  expect(onError.mock.calls[0]?.[0]).toBe('relay-unreachable')

  const offline = new RelayConnectionController(
    vi.fn(async () => { throw Object.assign(new Error('offline'), { code: 'offline-mode' }) }),
    300_000,
    { codeOf: error => (error as { code?: string })?.code },
  )
  controllers.push(offline)
  const oConn = await offline.start()
  const oParams = new URLSearchParams(new URL(oConn.url!).hash.slice(1))
  const oRes = await fetch(`http://127.0.0.1:${oParams.get('port')}/complete`, {
    method: 'POST',
    headers: { origin: 'https://api.1521003.xyz', 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ state: oParams.get('state')!, apiKey: 'test-only-key' }),
  })
  expect(oRes.status).toBe(400)
  expect(await oRes.text()).toContain('严格离线模式')
  expect(offline.status()).toEqual({ phase: 'failed', errorCode: 'offline-mode' })

  const unsafe = new RelayConnectionController(
    vi.fn(async () => { throw new Error('boom') }),
    300_000,
    { codeOf: () => 'sk-should-not-leak with spaces!' },
  )
  controllers.push(unsafe)
  const sConn = await unsafe.start()
  const sParams = new URLSearchParams(new URL(sConn.url!).hash.slice(1))
  await fetch(`http://127.0.0.1:${sParams.get('port')}/complete`, {
    method: 'POST',
    headers: { origin: 'https://api.1521003.xyz', 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ state: sParams.get('state')!, apiKey: 'test-only-key' }),
  })
  expect(unsafe.status()).toEqual({ phase: 'failed' })
})
