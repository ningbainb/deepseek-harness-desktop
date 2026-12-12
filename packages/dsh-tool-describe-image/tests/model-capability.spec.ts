import type { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createImageCapabilityProbe } from '../src/model-capability.ts'

afterEach(() => vi.useRealTimers())

function fixture() {
  const state: { pending: unknown; logged: unknown; fallback: unknown; modalities: string[] | undefined } = {
    pending: null,
    logged: { provider: 'text-provider', model: 'text' },
    fallback: { provider: 'default-provider', model: 'default' },
    modalities: ['text', 'image'],
  }
  const session = { requestHeader: () => state.logged === undefined ? undefined : { config: state.logged } }
  const resolveModelInfo = vi.fn(async (_provider: string, _model: string, _signal?: AbortSignal) => ({ inputModalities: state.modalities }))
  const services = {
    agents: { get: (id: string) => id === 'one' ? { session } : undefined },
    sessionProjections: { stateOf: vi.fn(() => ({ pending: state.pending })) },
    agentDefaultModel: { currentSelection: () => state.fallback },
    llm: { resolveModelInfo },
  }
  const ctx = { get: (name: keyof typeof services) => services[name] } as unknown as Context
  return { ctx, probe: createImageCapabilityProbe(ctx), state, resolveModelInfo, services }
}

describe('Host image capabilities', () => {
  it('keeps the draft if credential resolution is still pending at the client deadline', async () => {
    vi.useFakeTimers()
    const { ctx, state } = fixture()
    state.modalities = ['text']
    const send = createImageCapabilityProbe(ctx, { intercept: () => true, prepareVision: () => new Promise(() => {}) })
    const pending = send('one')
    await vi.advanceTimersByTimeAsync(1500)
    expect(await pending).toEqual({ acceptsImages: false, known: true, fallbackReady: false })
    expect(vi.getTimerCount()).toBe(0)
  })

  it('checks the new provider once before downgrading an in-flight image send', async () => {
    const { ctx, state, resolveModelInfo } = fixture()
    const prepareVision = vi.fn(async () => {})
    const send = createImageCapabilityProbe(ctx, { intercept: () => true, prepareVision })
    resolveModelInfo.mockImplementationOnce(async () => {
      state.pending = { provider: 'vision-provider', model: 'text' }
      return { inputModalities: ['text'] }
    })
    expect(await send('one')).toEqual({ acceptsImages: true, known: true })
    expect(resolveModelInfo).toHaveBeenCalledTimes(2)
    expect(resolveModelInfo).toHaveBeenLastCalledWith('vision-provider', 'text', expect.any(AbortSignal))
    expect(prepareVision).not.toHaveBeenCalled()
  })

  it('stops after a second change, including a switch while checking the fallback', async () => {
    const { ctx, state, resolveModelInfo } = fixture()
    state.modalities = ['text']
    const prepareVision = vi.fn(async () => {
      state.pending = { provider: 'second', model: 'text' }
    })
    resolveModelInfo.mockImplementation(async provider => {
      if (provider === 'second') state.pending = { provider: 'third', model: 'vision' }
      return { inputModalities: ['text'] }
    })
    const send = createImageCapabilityProbe(ctx, { intercept: () => true, prepareVision })
    expect(await send('one')).toEqual({ acceptsImages: false, known: false, selectionChanged: true })
    expect(resolveModelInfo).toHaveBeenCalledTimes(2)
    expect(prepareVision).toHaveBeenCalledTimes(1)
  })

  it('shares the original timeout across a switch and still permits ordinary unknown fallback', async () => {
    vi.useFakeTimers()
    const { ctx, state, resolveModelInfo } = fixture()
    const prepareVision = vi.fn(async () => {})
    const send = createImageCapabilityProbe(ctx, { intercept: () => true, prepareVision })
    resolveModelInfo.mockImplementationOnce(() => new Promise(resolve => {
      setTimeout(() => {
        state.pending = { provider: 'second', model: 'vision' }
        resolve({ inputModalities: ['text'] })
      }, 1000)
    })).mockImplementationOnce(() => new Promise(() => {}))
    const pending = send('one')
    await vi.advanceTimersByTimeAsync(1200)
    expect(await pending).toMatchObject({ selectionChanged: true })
    expect(resolveModelInfo.mock.calls[1]?.[2]?.aborted).toBe(true)
    expect(prepareVision).not.toHaveBeenCalled()
    state.modalities = undefined
    expect(await send('one')).toEqual({ known: false, acceptsImages: false, fallbackReady: true })
    expect(prepareVision).toHaveBeenCalledTimes(1)
  })

  it('uses the shared host capability result and ignores a stale result after switching routes', async () => {
    const { probe, services, state, resolveModelInfo } = fixture()
    let resolve!: (info: unknown) => void
    const resolveModel = vi.fn(() => new Promise(done => { resolve = done }))
    Object.assign(services, { contextBudget: { resolveModel } })
    const stale = probe('one')
    state.pending = { provider: 'target', model: 'other' }
    resolve({ inputModalities: ['image'] })
    expect(await stale).toEqual({ known: false, acceptsImages: false })
    const active = probe('one')
    resolve({ inputModalities: ['text', 'image'] })
    expect(await active).toEqual({ known: true, acceptsImages: true })
    expect(resolveModel).toHaveBeenLastCalledWith('target', 'other')
    expect(resolveModelInfo).not.toHaveBeenCalled()
  })

  it('uses the pending model switch ahead of the old request and changes immediately', async () => {
    const { probe, state, resolveModelInfo } = fixture()
    state.pending = { provider: 'vision-provider', model: 'vision' }
    expect(await probe('one')).toEqual({ acceptsImages: true, known: true })
    expect(resolveModelInfo).toHaveBeenLastCalledWith('vision-provider', 'vision', expect.any(AbortSignal))
    state.pending = { provider: 'text-provider', model: 'text' }
    state.modalities = ['text']
    expect(await probe('one')).toEqual({ acceptsImages: false, known: true })
    expect(resolveModelInfo).toHaveBeenLastCalledWith('text-provider', 'text', expect.any(AbortSignal))
  })

  it('uses the session request then the default for a fresh session', async () => {
    const { probe, state, resolveModelInfo } = fixture()
    await probe('one')
    expect(resolveModelInfo).toHaveBeenLastCalledWith('text-provider', 'text', expect.any(AbortSignal))
    state.logged = undefined
    await probe('one')
    expect(resolveModelInfo).toHaveBeenLastCalledWith('default-provider', 'default', expect.any(AbortSignal))
  })

  it('returns only an unknown verdict for missing sessions, unknown modalities and adapter errors', async () => {
    const { probe, state, resolveModelInfo } = fixture()
    expect(await probe('missing')).toEqual({ acceptsImages: false, known: false })
    expect(resolveModelInfo).not.toHaveBeenCalled()
    state.modalities = undefined
    expect(await probe('one')).toEqual({ acceptsImages: false, known: false })
    resolveModelInfo.mockRejectedValueOnce(new Error('private adapter details'))
    expect(await probe('one')).toEqual({ acceptsImages: false, known: false })
  })

  it('bounds and aborts a hung model-metadata resolver', async () => {
    vi.useFakeTimers()
    const { probe, resolveModelInfo } = fixture()
    resolveModelInfo.mockImplementationOnce(() => new Promise(() => {}))
    const pending = probe('one')
    await vi.advanceTimersByTimeAsync(1200)
    expect(await pending).toEqual({ acceptsImages: false, known: false })
    expect(resolveModelInfo.mock.calls[0]?.[2]?.aborted).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
  })
})
