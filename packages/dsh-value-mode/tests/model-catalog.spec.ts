import { afterEach, expect, it, vi } from 'vitest'
import { createModelCatalogLoader, MODEL_CATALOG_TIMEOUT_MS, ModelCatalogChangedError } from '../src/client/model-catalog.ts'
import { zh } from '../src/client/locales.ts'
import { catalogAdvice, failureAdvice } from '../src/client/catalog-recovery.ts'

const result = (id = 'configured') => ({ ok: true, value: { groups: [{ id, models: [{ id: 'model', name: 'Model' }] }], failures: [] } })
const disposers: (() => void)[] = []
afterEach(() => { disposers.splice(0).forEach(dispose => dispose()); vi.useRealTimers() })

function fixture(request = vi.fn().mockResolvedValue(result()), legacy = false) {
  const models = legacy ? undefined : { catalog: request }
  const session = { modelCatalog: legacy ? request : vi.fn() }
  const listeners = new Map<string, () => void>()
  const subscribe = (name: string, fn: () => void) => { listeners.set(name, fn); return () => { listeners.delete(name) } }
  const ctx = {
    on: subscribe,
    remote: { models, session, $on: subscribe },
    get: (name: string) => name === 'remote.models' ? models
      : { generation: { subscribe: (fn: () => void) => subscribe('generation', fn) } },
    effect: (fn: () => () => void) => { disposers.push(fn()) },
  }
  return { load: createModelCatalogLoader(ctx as never, key => zh[key]), request, listeners, session }
}

it('uses the legacy catalog only when the models service is absent', async () => {
  const legacy = fixture(undefined, true)
  expect(await legacy.load()).toEqual(result().value)
  expect(legacy.session.modelCatalog).toHaveBeenCalledOnce()
  const denied = fixture(vi.fn().mockResolvedValue({ ok: false, error: { message: 'denied' } }))
  await expect(denied.load()).rejects.toThrow('denied')
  expect(denied.request).toHaveBeenCalledOnce()
  expect(denied.session.modelCatalog).not.toHaveBeenCalled()
})

it('refreshes a successful stale catalog immediately and only suggests a compatible same-provider route', async () => {
  const f = fixture()
  await f.load()
  f.request.mockResolvedValue(result('replacement'))
  const refreshed = await f.load.refresh()
  expect(f.request).toHaveBeenCalledTimes(2)
  expect(catalogAdvice({ provider: 'configured', model: 'gone' }, refreshed)).toEqual({ message: 'missingProvider' })
  const same = { provider: 'replacement', model: 'gone' }
  expect(catalogAdvice(same, refreshed).candidate).toEqual({ provider: 'replacement', model: 'model' })
  expect(catalogAdvice({ ...same, reasoningEffort: 'high' }, refreshed).candidate).toBeUndefined()
  expect(failureAdvice('HTTP 503 - insufficient_quota')).toBe('checkBalance')
  expect(failureAdvice('HTTP 403 invalid API key')).toBe('checkCredentials')
  expect(failureAdvice('HTTP 429')).toBe('rateLimited')
})

it('deduplicates concurrent and repeated opens; refreshes after the short reuse window', async () => {
  vi.useFakeTimers()
  const f = fixture()
  const one = f.load(), two = f.load()
  expect(one).toBe(two)
  expect(await one).toEqual(result().value)
  await f.load()
  expect(f.request).toHaveBeenCalledTimes(1)
  await vi.advanceTimersByTimeAsync(30_001)
  await f.load()
  expect(f.request).toHaveBeenCalledTimes(2)
})

it.each(['connection/reset', 'generation', 'llm/adapters-updated', 'settings/document-updated', 'credentials/reference-updated'])('invalidates model reuse on %s', async event => {
  const f = fixture()
  await f.load()
  f.listeners.get(event)!()
  f.request.mockResolvedValue(result('replacement'))
  expect((await f.load()).groups[0].id).toBe('replacement')
  expect(f.request).toHaveBeenCalledTimes(2)
})

it('bounds a hanging read, permits retry and ignores the late obsolete result', async () => {
  vi.useFakeTimers()
  let finish!: (value: unknown) => void
  const request = vi.fn().mockImplementationOnce(() => new Promise(resolve => { finish = resolve })).mockResolvedValue(result('retry'))
  const f = fixture(request)
  const first = expect(f.load()).rejects.toThrow(zh.catalogTimeout)
  await vi.advanceTimersByTimeAsync(MODEL_CATALOG_TIMEOUT_MS)
  await first
  expect((await f.load()).groups[0].id).toBe('retry')
  finish(result('old'))
  await Promise.resolve()
  expect((await f.load()).groups[0].id).toBe('retry')
  expect(vi.getTimerCount()).toBe(0)
})

it('retries an in-flight read when the runtime generation changes, then releases subscriptions', async () => {
  const request = vi.fn().mockImplementationOnce(() => new Promise(() => {})).mockResolvedValue(result('new-host'))
  const f = fixture(request)
  const read = f.load()
  await Promise.resolve()
  f.listeners.get('generation')!()
  expect((await read).groups[0].id).toBe('new-host')
  expect(f.request).toHaveBeenCalledTimes(2)
  expect((await f.load()).groups[0].id).toBe('new-host')
  disposers.splice(0).forEach(dispose => dispose())
  expect(f.listeners.size).toBe(0)
  await expect(f.load()).rejects.toThrow(zh.catalogUnavailable)
})

it('bounds repeated startup invalidations and leaves explicit retry available', async () => {
  const request = vi.fn().mockImplementation(() => new Promise(() => {}))
  const f = fixture(request)
  const staleRead = expect(f.load()).rejects.toThrow(zh.catalogChanged)
  for (let count = 1; count <= 3; count++) {
    await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(count))
    f.listeners.get('settings/document-updated')!()
  }
  await staleRead
  expect(f.request).toHaveBeenCalledTimes(3)
  request.mockResolvedValue(result('manual-retry'))
  expect((await f.load()).groups[0].id).toBe('manual-retry')
})

it('preserves provider-local failures and retries whole-request failures', async () => {
  const failure = { id: 'offline', name: 'Offline', message: 'not available' }
  const request = vi.fn().mockResolvedValueOnce({ ok: false, error: { message: 'denied' } })
    .mockResolvedValue({ ok: true, value: { groups: result().value.groups, failures: [failure] } })
  const f = fixture(request)
  await expect(f.load()).rejects.toThrow('denied')
  expect((await f.load()).failures).toEqual([failure])
  expect(f.request).toHaveBeenCalledTimes(2)
})

it('evicts a partial response on retry and the exact catalog on an SDK model update', async () => {
  const f = fixture()
  f.request.mockResolvedValueOnce({ ok: true, value: {
    groups: result().value.groups, failures: [{ id: 'other', message: 'HTTP 503' }],
  } }).mockResolvedValue(result('back'))
  expect((await f.load()).failures).toHaveLength(1)
  expect((await f.load('retry')).groups[0].id).toBe('back')
  f.listeners.get('llm/models-updated')!()
  await f.load()
  expect(f.request).toHaveBeenCalledTimes(3)
})

it('identifies invalidated reads separately from provider and transport failures', async () => {
  const catalog = fixture(vi.fn().mockImplementation(() => new Promise(() => {})))
  const stale = expect(catalog.load()).rejects.toBeInstanceOf(ModelCatalogChangedError)
  for (let requestCount = 1; requestCount <= 3; requestCount++) {
    await vi.waitFor(() => expect(catalog.request).toHaveBeenCalledTimes(requestCount))
    catalog.listeners.get('settings/document-updated')!()
  }
  await stale
  expect(catalog.request).toHaveBeenCalledTimes(3)
})
