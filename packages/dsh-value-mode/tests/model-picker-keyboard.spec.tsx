/** @vitest-environment jsdom */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { ModelPicker } from '../src/client/ModelPicker.tsx'
import { ValueModeHeroOnboarding } from '../src/client/ValueModeHeroOnboarding.tsx'
import { ValueModeSettingsCard } from '../src/client/ValueModeSettingsCard.tsx'
import type { ValueModeConfig } from '../src/core/config.ts'
import { createModelCatalogLoader, ModelCatalogChangedError } from '../src/client/model-catalog.ts'
import { zh } from '../src/client/locales.ts'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
const roots: Root[] = []
afterEach(() => {
  roots.splice(0).forEach(root => act(() => root.unmount()))
  document.body.innerHTML = ''
  vi.useRealTimers()
})

function mount(container: HTMLElement, onClose = vi.fn()) {
  const root = createRoot(container)
  roots.push(root)
  act(() => root.render(<ModelPicker title="Models" onClose={onClose} onSelect={() => {}} />))
  return root
}

it('checks both roles on demand and restores the exact selection without changing the other role', async () => {
  const root = createRoot(document.body.appendChild(document.createElement('div')))
  roots.push(root)
  const model = { id: 'current', name: 'Current', reasoning: { efforts: [{ id: 'medium', name: 'Medium' }] } }
  const fetchModels = vi.fn().mockResolvedValue({ groups: [{ id: 'p', models: [model] }],
    failures: [{ id: 'other', message: 'HTTP 503 insufficient_quota account=private' }] })
  const expert = { provider: 'p', model: 'current', reasoningEffort: 'retired' }
  let config: ValueModeConfig = { expert, executor: { provider: 'other', model: 'remote' } }
  const render = () => root.render(<ValueModeSettingsCard config={config} onChange={onChange} fetchModels={fetchModels} />)
  const onChange = vi.fn(async (patch: ValueModeConfig) => { config = { ...config, ...patch }; render() })
  await act(async () => render())
  const check = () => document.querySelector<HTMLElement>('[data-dsh-model-check]')!
  expect(fetchModels).not.toHaveBeenCalled()
  await act(async () => check().querySelector('button')!.click())
  expect(check().textContent).toContain(zh.checkBalance)
  expect(check().textContent).not.toContain('private')
  expect(check().querySelector('[data-dsh-model-check-role="executor"] button')).toBeNull()
  expect(onChange).not.toHaveBeenCalled()
  await act(async () => check().querySelector<HTMLButtonElement>('[data-dsh-model-check-role="expert"] button')!.click())
  expect(onChange).toHaveBeenCalledExactlyOnceWith({ expert: { provider: 'p', model: 'current' } })
  await act(async () => [...check().querySelectorAll('button')].find(button => button.textContent === zh.undoModel)!.click())
  expect(onChange).toHaveBeenLastCalledWith({ expert })
  expect(check().textContent).toContain(zh.modelRestored)
})

it('keeps a replacement in the onboarding draft when its inherited expert has disappeared', async () => {
  const root = createRoot(document.body.appendChild(document.createElement('div')))
  roots.push(root)
  const onChange = vi.fn()
  const fetchModels = vi.fn().mockResolvedValue({ groups: [{ id: 'p', models: [{ id: 'new', name: 'New' }] }] })
  const scope = <T,>(value: T) => {
    const snapshot = { status: 'ready' as const, value, user: {}, base: {}, revision: 1, writable: true }
    return { getSnapshot: () => snapshot, subscribe: () => () => {} }
  }
  const config = { executor: { provider: 'p', model: 'new' } }
  await act(async () => root.render(<ValueModeHeroOnboarding config={config} onChange={onChange}
    settingsScope={scope(config)} defaultModelScope={scope({ provider: 'p', model: 'gone' })}
    fetchModels={fetchModels} onClose={() => {}} />))
  await act(async () => [...document.querySelectorAll('button')].find(button => button.textContent === '更换')!.click())
  expect(document.querySelector('[data-dsh-route-advice]')?.textContent).toContain('p / gone')
  await act(async () => document.querySelector<HTMLButtonElement>('[data-dsh-route-advice] button')!.click())
  expect(onChange).not.toHaveBeenCalled()
  await act(async () => [...document.querySelectorAll('button')].find(button => button.textContent === '完成配置并开启')!.click())
  expect(onChange).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ expert: { provider: 'p', model: 'new' } }))
})

it('recovers one transient provider directory failure and keeps adapter defaults adaptive', async () => {
  vi.useFakeTimers()
  const onSelect = vi.fn()
  const model = { id: 'm', name: 'M', reasoning: { defaultEffort: 'high', efforts: [
    { id: 'low', name: 'Low' }, { id: 'high', name: 'High' },
  ] } }
  const groups = [{ id: 'configured', name: 'Configured', models: [model] }]
  const fetchModels = vi.fn().mockResolvedValueOnce({ groups, failures: [{ id: 'p', message: 'HTTP 503' }] })
    .mockResolvedValue({ groups, failures: [{ id: 'other', message: 'HTTP 503' }] })
  const root = createRoot(document.body.appendChild(document.createElement('div')))
  roots.push(root)
  await act(async () => root.render(<ModelPicker title="Models" onClose={() => {}} onSelect={onSelect} fetchModels={fetchModels} />))
  expect(document.querySelector('[data-model-id="m"]')?.textContent).toContain('自动推理')
  await act(async () => { await vi.advanceTimersByTimeAsync(1200) })
  await act(async () => { await vi.advanceTimersByTimeAsync(5000) })
  expect(fetchModels).toHaveBeenCalledTimes(2)
  expect(fetchModels).toHaveBeenLastCalledWith('retry')
  await act(async () => { document.querySelector<HTMLButtonElement>('[data-model-id="m"]')!.click() })
  expect(onSelect).toHaveBeenCalledWith({ provider: 'configured', model: 'm' })
})

it('starts a fresh catalog read on manual retry when a revision outlives the picker deadline', async () => {
  vi.useFakeTimers()
  let invalidate!: () => void
  const stalled: Array<(response: unknown) => void> = []
  const modelCatalog = vi.fn().mockImplementation(() => new Promise(resolve => stalled.push(resolve)))
  const subscribe = (event: string, callback: () => void) => {
    if (event === 'settings/document-updated') invalidate = callback
    return () => {}
  }
  const models = { catalog: modelCatalog }
  const ctx = {
    remote: { models, session: {}, $on: subscribe }, on: subscribe,
    get: (name: string) => name === 'remote.models' ? models : { generation: { subscribe: () => () => {} } }, effect: () => {},
  }
  const fetchModels = createModelCatalogLoader(ctx as never, key => zh[key])
  const root = createRoot(document.body.appendChild(document.createElement('div')))
  roots.push(root)
  await act(async () => root.render(<ModelPicker title="Models" onClose={() => {}} onSelect={() => {}} fetchModels={fetchModels} />))
  await act(async () => { await vi.advanceTimersByTimeAsync(3_564); invalidate() })
  expect(modelCatalog).toHaveBeenCalledTimes(2)
  await act(async () => { await vi.advanceTimersByTimeAsync(12_000 - 3_564) })
  expect(document.querySelector('[role="alert"]')?.textContent).toContain('超时')

  const otherReader = fetchModels()
  const response = (id: string) => ({ ok: true, value: { groups: [{ id: 'relay', models: [{ id, name: id }] }] } })
  modelCatalog.mockResolvedValue(response('fresh'))
  const retry = [...document.querySelectorAll('button')].find(button => button.textContent === '重试')!
  await act(async () => retry.click())
  expect(modelCatalog).toHaveBeenCalledTimes(3)
  expect(document.querySelector('[data-model-id="fresh"]')).toBeTruthy()
  expect((await otherReader).groups[0].models[0].id).toBe('fresh')
  await act(async () => { for (const finish of stalled) finish(response('obsolete')) })
  expect(document.querySelector('[data-model-id="obsolete"]')).toBeNull()
  expect((await fetchModels('retry')).groups[0].models[0].id).toBe('fresh')
  expect(modelCatalog).toHaveBeenCalledTimes(3)
})

it('closes with Escape and restores focus to the trigger', () => {
  const trigger = document.createElement('button')
  document.body.append(trigger)
  trigger.focus()
  const onClose = vi.fn()
  const container = document.createElement('div')
  document.body.append(container)
  const root = mount(container, onClose)
  const dialog = document.querySelector('[role="dialog"]')!
  expect(dialog.contains(document.activeElement)).toBe(true)
  act(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
  expect(onClose).toHaveBeenCalledOnce()
  act(() => root.unmount())
  roots.splice(roots.indexOf(root), 1)
  expect(document.activeElement).toBe(trigger)
  trigger.remove()
})

it('keeps Dock dialogs inside their form and theme boundary', () => {
  const pane = document.createElement('main')
  pane.dataset.dshDockSettings = 'value-mode'
  document.body.append(pane)
  mount(pane)
  expect(pane.contains(document.querySelector('[role="dialog"]'))).toBe(true)
})

it('settles a stalled public loader, retries successfully and ignores the older completion', async () => {
  vi.useFakeTimers()
  let finishOld!: (value: unknown) => void
  const fetchModels = vi.fn().mockImplementationOnce(() => new Promise(resolve => { finishOld = resolve }))
    .mockResolvedValue({ groups: [{ id: 'relay', models: [{ id: 'new-model', name: 'New Model' }] }] })
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container); roots.push(root)
  await act(async () => root.render(<ModelPicker title="Models" onClose={() => {}} onSelect={() => {}} fetchModels={fetchModels} />))
  await act(async () => { await vi.advanceTimersByTimeAsync(12_000) })
  expect(document.querySelector('[role="alert"]')?.textContent).toContain('超时')
  expect(document.body.textContent).not.toContain('加载已配置模型列表中')
  const retry = [...document.querySelectorAll('button')].find(button => button.textContent === '重试')!
  await act(async () => retry.click())
  expect(document.querySelector('[data-model-id="new-model"]')).toBeTruthy()
  await act(async () => finishOld({ groups: [{ id: 'old', models: [{ id: 'old-model', name: 'Old Model' }] }] }))
  expect(document.querySelector('[data-model-id="old-model"]')).toBeNull()
  expect(document.querySelector('[data-model-id="new-model"]')).toBeTruthy()
  expect(vi.getTimerCount()).toBe(0)
})

it('turns a synchronous loader exception into a recoverable alert', async () => {
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container); roots.push(root)
  await act(async () => root.render(<ModelPicker title="Models" onClose={() => {}} onSelect={() => {}} fetchModels={() => { throw new Error('not ready') }} />))
  expect(document.querySelector('[role="alert"]')?.textContent).toContain('not ready')
  expect(document.body.textContent).not.toContain('加载已配置模型列表中')
})

it('refreshes an invalidated advisory read without requiring the user to reopen the picker', async () => {
  vi.useFakeTimers()
  const fetchModels = vi.fn().mockRejectedValueOnce(new ModelCatalogChangedError('changed'))
    .mockResolvedValue({ groups: [{ id: 'current', models: [{ id: 'current-model', name: 'Current Model' }] }] })
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container); roots.push(root)
  await act(async () => root.render(<ModelPicker title="Models" onClose={() => {}} onSelect={() => {}} fetchModels={fetchModels} />))
  expect(fetchModels).toHaveBeenCalledTimes(2)
  expect(document.querySelector('[data-model-id="current-model"]')).toBeTruthy()
  expect(document.querySelector('[role="alert"]')).toBeNull()
  await act(async () => { await vi.advanceTimersByTimeAsync(0) })
  expect(vi.getTimerCount()).toBe(0)
})

it('bounds repeated catalog invalidations and retains an explicit retry', async () => {
  const fetchModels = vi.fn().mockRejectedValue(new ModelCatalogChangedError('changed'))
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container); roots.push(root)
  await act(async () => root.render(<ModelPicker title="Models" onClose={() => {}} onSelect={() => {}} fetchModels={fetchModels} />))
  expect(fetchModels).toHaveBeenCalledTimes(3)
  expect(document.querySelector('[role="alert"]')?.textContent).toContain('changed')
  fetchModels.mockResolvedValue({ groups: [{ id: 'current', models: [{ id: 'recovered-model', name: 'Recovered Model' }] }] })
  const retry = [...document.querySelectorAll('button')].find(button => button.textContent === '重试')!
  await act(async () => retry.click())
  expect(fetchModels).toHaveBeenCalledTimes(4)
  expect(document.querySelector('[data-model-id="recovered-model"]')).toBeTruthy()
})

it('keeps the original picker deadline across automatic refreshes and ignores late results', async () => {
  vi.useFakeTimers()
  let finish!: (value: unknown) => void
  const fetchModels = vi.fn().mockImplementationOnce(() => new Promise((_resolve, reject) => {
    setTimeout(() => reject(new ModelCatalogChangedError('changed')), 6_000)
  }))
    .mockImplementation(() => new Promise(resolve => { finish = resolve }))
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container); roots.push(root)
  await act(async () => root.render(<ModelPicker title="Models" onClose={() => {}} onSelect={() => {}} fetchModels={fetchModels} />))
  await act(async () => { await vi.advanceTimersByTimeAsync(6_000) })
  expect(fetchModels).toHaveBeenCalledTimes(2)
  await act(async () => { await vi.advanceTimersByTimeAsync(5_999) })
  expect(document.querySelector('[role="alert"]')).toBeNull()
  await act(async () => { await vi.advanceTimersByTimeAsync(1) })
  expect(document.querySelector('[role="alert"]')?.textContent).toContain('超时')
  expect(document.body.textContent).not.toContain('加载已配置模型列表中')
  await act(async () => finish({ groups: [{ id: 'obsolete', models: [{ id: 'obsolete-model', name: 'Obsolete Model' }] }] }))
  expect(document.querySelector('[data-model-id="obsolete-model"]')).toBeNull()
  expect(vi.getTimerCount()).toBe(0)
})

it('shows the empty state when the only catalog entry requires bai sign-in', async () => {
  const fetchModels = vi.fn().mockResolvedValue({
    groups: [{ id: 'project-relay', name: 'bai', models: [{ id: '__bai_login_required__', name: 'Sign in' }] }],
  })
  const container = document.body.appendChild(document.createElement('div'))
  const root = createRoot(container)
  roots.push(root)
  await act(async () => root.render(<ModelPicker title="Models" onClose={() => {}} onSelect={() => {}} fetchModels={fetchModels} />))
  expect(document.body.textContent).toContain('暂无已配置的模型')
  expect(document.querySelector('[data-model-id="__bai_login_required__"]')).toBeNull()
})

it('keeps rows stable during refresh bursts and does not renew the loading deadline', async () => {
  vi.useFakeTimers()
  const fetchModels = vi.fn().mockResolvedValueOnce({ groups: [{ id: 'p', models: [{ id: 'a', name: 'First' }] }] })
    .mockImplementation(() => new Promise(() => {}))
  const root = createRoot(document.body.appendChild(document.createElement('div')))
  roots.push(root)
  const draw = () => root.render(<ModelPicker title="Models" onClose={() => {}} onCatalog={() => {}} onSelect={() => {}} fetchModels={fetchModels} />)
  await act(async () => draw())
  const row = document.querySelector<HTMLButtonElement>('[data-model-id="a"]')!
  expect(row).toBeTruthy()
  await act(async () => draw())
  expect(fetchModels).toHaveBeenCalledTimes(1)
  const refresh = () => window.dispatchEvent(new Event('dsh-relay-models-updated'))
  await act(async () => { refresh(); await vi.advanceTimersByTimeAsync(200) })
  expect(document.querySelector('[data-model-id="a"]')).toBe(row)
  expect(row.disabled).toBe(true)
  expect(document.body.textContent).not.toContain('加载已配置模型列表中')
  for (let i = 0; i < 3; i++) {
    await act(async () => { await vi.advanceTimersByTimeAsync(3000); refresh() })
  }
  await act(async () => { await vi.advanceTimersByTimeAsync(3000) })
  expect(document.querySelector('[role="alert"]')?.textContent).toContain('超时')
})
