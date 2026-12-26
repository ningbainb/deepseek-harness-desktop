import { expect, it, vi } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import { installModelRetryGuard } from '../src/model-retry-guard.ts'

function fixture() {
  const handlers = new Map()
  installModelRetryGuard({ on(name: string, handle: unknown) { handlers.set(name, handle) } } as unknown as Context)
  const selected = { provider: 'local', model: 'alpha' }
  const original = { ...selected }
  const controller = new AbortController()
  const input = { turn: 1, step: 1, signal: controller.signal, config: original, agent: { model: { current: () => selected } } }
  const request = (step = 1, resolved = step === 1 ? original : selected) => handlers.get('agent/request')({ ...input, step }, async () => resolved)
  const finish = (reason: unknown, next: () => Promise<unknown>) => handlers.get('agent/request-finish')({ ...input, reason }, next)
  const fail = (next: () => Promise<unknown>) => finish({ kind: 'error', failure: { code: 'TIMEOUT' } }, next)
  return { request, fail, finish, selected, controller }
}

it('passes a successful finish through once and never schedules a retry itself', async () => {
  const f = fixture()
  await f.request()
  const next = vi.fn(async () => undefined)
  await expect(f.finish({ kind: 'stop' }, next)).resolves.toBeUndefined()
  expect(next).toHaveBeenCalledTimes(1)
})

it('prevents a cancelled retry from reaching the provider after the countdown', async () => {
  const f = fixture()
  await f.request()
  expect(await f.fail(async () => {
    f.controller.abort()
    return { kind: 'retry' }
  })).toBeUndefined()
})

it('preserves the provider retry decision on an unchanged route', async () => {
  const f = fixture()
  const first = await f.request()
  expect(await f.fail(async () => ({ kind: 'retry' }))).toEqual({ kind: 'retry' })
  expect(await f.request()).toEqual(first)
})

it('stops stale retries during backoff without blocking a new step', async () => {
  const f = fixture()
  await f.request()
  expect(await f.fail(async () => {
    f.selected.model = 'beta'
    return { kind: 'retry' }
  })).toBeUndefined()
  await expect(f.request()).rejects.toThrow('已停止旧模型')
  expect(await f.request(2)).toEqual(f.selected)
})

it('does not retry after switching providers with identical model names', async () => {
  const f = fixture()
  await f.request()
  f.selected.provider = 'other'
  const next = vi.fn(async () => ({ kind: 'retry' }))
  expect(await f.fail(next)).toBeUndefined()
  expect(next).not.toHaveBeenCalled()
})

it('refuses a same-step redirect by retry middleware even when the visible selection is unchanged', async () => {
  const f = fixture()
  await f.request()
  await expect(f.request(1, { provider: 'other', model: 'alpha' })).rejects.toThrow('已停止旧模型')
  await expect(f.request(1, { provider: 'local', model: 'other' })).rejects.toThrow('已停止旧模型')
})

it('wraps the 0.4 beforeResend callback without changing a valid recovery', async () => {
  const f = fixture()
  await f.request()
  const beforeResend = vi.fn(async () => {})
  const decision = await f.finish({ kind: 'stop' }, async () => ({ kind: 'retry', beforeResend }))
  await decision.beforeResend()
  expect(beforeResend).toHaveBeenCalledOnce()
  f.selected.model = 'beta'
  await expect(decision.beforeResend()).rejects.toThrow('已停止旧模型')
  expect(beforeResend).toHaveBeenCalledOnce()
})

it('observes route changes and cancellation while preparing a resend', async () => {
  for (const cancel of [false, true]) {
    const f = fixture()
    await f.request()
    const decision = await f.fail(async () => ({ kind: 'retry', beforeResend: async () => {
      if (cancel) f.controller.abort(new Error('cancelled by user'))
      else f.selected.provider = 'other'
    } }))
    await expect(decision.beforeResend()).rejects.toThrow(cancel ? 'cancelled by user' : '已停止旧模型')
  }
})
