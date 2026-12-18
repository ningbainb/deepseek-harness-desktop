import { expect, it, vi } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import { installModelRetryGuard } from '../src/model-retry-guard.ts'

function fixture() {
  const handlers = new Map()
  installModelRetryGuard({ on(name: string, handle: unknown) { handlers.set(name, handle) } } as unknown as Context)
  const selected = { provider: 'local', model: 'alpha' }
  const original = { ...selected }
  const signal = new AbortController().signal
  const input = { turn: 1, step: 1, signal, provider: original.provider, agent: { model: { current: () => selected } } }
  const request = (step = 1) => handlers.get('agent/request')({ ...input, step }, async () => step === 1 ? original : selected)
  const fail = (next: () => Promise<unknown>) => handlers.get('agent/request-error')(input, next)
  return { request, fail, selected }
}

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
