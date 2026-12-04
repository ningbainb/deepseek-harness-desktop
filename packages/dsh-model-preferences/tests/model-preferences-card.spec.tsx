/** @vitest-environment jsdom */

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ModelPreferencesCard } from '../src/client/ModelPreferencesCard.tsx'
import { DEFAULT_MODEL_PREFERENCES, type ModelPreferencesConfig } from '../src/core/config.ts'

function fixture() {
  let snapshot = { value: DEFAULT_MODEL_PREFERENCES, revision: 1, writable: true }
  const listeners = new Set<() => void>()
  const mutate = vi.fn(async () => true)
  const settingsScope = {
    getSnapshot: () => snapshot,
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    mutate,
  }
  render(<ModelPreferencesCard {...{
    config: DEFAULT_MODEL_PREFERENCES,
    settingsScope,
    loadCatalog: async () => ({ groups: [{ id: 'remote', name: 'Remote Provider', models: [] }], failures: [] }),
    renderSlot: () => null,
    t: (key: string) => key,
  } as never} />)
  return {
    mutate,
    update(patch: Partial<ModelPreferencesConfig>) {
      act(() => {
        snapshot = { ...snapshot, value: { ...snapshot.value, ...patch }, revision: snapshot.revision + 1 }
        for (const listener of listeners) listener()
      })
    },
  }
}

function pinModel(model = 'new-model') {
  fireEvent.change(screen.getByRole('textbox', { name: 'settings.modelInputProvider' }), { target: { value: 'local' } })
  fireEvent.change(screen.getByRole('textbox', { name: 'settings.modelInputName' }), { target: { value: model } })
  fireEvent.click(screen.getByRole('button', { name: 'settings.add' }))
}

afterEach(() => cleanup())

it('saves a pin without overwriting newer recent choices or provider preferences', async () => {
  const f = fixture()
  pinModel()
  f.update({ recentModels: [{ provider: 'local', model: 'recent' }], disabledProviders: ['remote'] })

  expect(screen.queryByText('settings.conflict')).toBeNull()
  expect((await screen.findByRole('button', { name: 'settings.enable' })).getAttribute('aria-pressed')).toBe('false')
  fireEvent.click(screen.getByRole('button', { name: 'settings.save' }))
  await waitFor(() => expect(f.mutate).toHaveBeenCalledExactlyOnceWith([
    { op: 'set', path: ['pinnedModels'], value: [{ provider: 'local', model: 'new-model' }] },
  ], 2))
})

it('retries a refused save with edits made before and during the request', async () => {
  const f = fixture()
  const receipt = Promise.withResolvers<boolean>()
  f.mutate.mockReturnValueOnce(receipt.promise)
  pinModel()
  fireEvent.click(screen.getByRole('button', { name: 'settings.save' }))
  pinModel('later-model')
  await act(async () => receipt.resolve(false))
  expect(screen.getByRole('alert').textContent).toBe('settings.conflict')
  expect(screen.getByText('local / new-model')).toBeTruthy()
  expect(screen.getByText('local / later-model')).toBeTruthy()

  fireEvent.click(screen.getByRole('button', { name: 'settings.save' }))
  expect(f.mutate).toHaveBeenNthCalledWith(2, [{
    op: 'set', path: ['pinnedModels'], value: [{ provider: 'local', model: 'new-model' }, { provider: 'local', model: 'later-model' }],
  }], 1)
})

it('keeps the original baseline for fields first edited during a refused save', async () => {
  const f = fixture()
  const receipt = Promise.withResolvers<void>()
  f.mutate.mockImplementationOnce(async () => {
    await receipt.promise
    f.update({ disabledProviders: ['other'] })
    return false
  })
  pinModel()
  fireEvent.click(screen.getByRole('button', { name: 'settings.save' }))
  fireEvent.click(await screen.findByRole('button', { name: 'settings.disable' }))
  await act(async () => receipt.resolve())

  pinModel('later-model')
  expect(screen.getByRole('alert').textContent).toBe('settings.conflict')
})

it('accepts an already committed edit without another settings write', async () => {
  const f = fixture()
  pinModel()
  f.update({ pinnedModels: [{ provider: 'local', model: 'new-model' }] })
  expect(screen.queryByRole('alert')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'settings.save' }))
  await screen.findByText('settings.saved')
  expect(f.mutate).not.toHaveBeenCalled()
})

it('keeps the existing overwrite choice scoped to the overlapping field', async () => {
  const f = fixture()
  pinModel()
  f.update({ pinnedModels: [{ provider: 'remote', model: 'other-pin' }], recentModels: [{ provider: 'remote', model: 'recent' }] })

  expect(screen.getByRole('alert').textContent).toBe('settings.conflict')
  fireEvent.click(screen.getByRole('button', { name: 'settings.save' }))
  await waitFor(() => expect(f.mutate).toHaveBeenCalledExactlyOnceWith([
    { op: 'set', path: ['pinnedModels'], value: [{ provider: 'local', model: 'new-model' }] },
  ], 2))
})

it('continues clearing all preference fields on an explicit restore to defaults', async () => {
  const f = fixture()
  f.update({ pinnedModels: [{ provider: 'remote', model: 'old-pin' }], recentModels: [{ provider: 'remote', model: 'recent' }] })
  fireEvent.click(screen.getByRole('button', { name: 'settings.reset' }))
  await waitFor(() => expect(f.mutate).toHaveBeenCalledExactlyOnceWith([
    { op: 'set', path: ['pinnedModels'], value: [] },
    { op: 'set', path: ['providerOrder'], value: [] },
    { op: 'set', path: ['disabledProviders'], value: [] },
    { op: 'set', path: ['recentModels'], value: [] },
  ], 2))
})

it('keeps an edit that reverses the initial edit while its receipt is pending', async () => {
  const f = fixture()
  const receipt = Promise.withResolvers<void>()
  f.mutate.mockImplementationOnce(async () => {
    await receipt.promise
    f.update({ pinnedModels: [{ provider: 'local', model: 'new-model' }] })
    return true
  })
  pinModel()
  fireEvent.click(screen.getByRole('button', { name: 'settings.save' }))
  fireEvent.click(screen.getByRole('button', { name: 'settings.unpin' }))
  await act(async () => receipt.resolve())

  expect(screen.queryByText('local / new-model')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'settings.save' }))
  expect(f.mutate).toHaveBeenNthCalledWith(2, [{ op: 'set', path: ['pinnedModels'], value: [] }], 2)
})

it('does not carry reset intent into edits made while the reset is pending', async () => {
  const f = fixture()
  const receipt = Promise.withResolvers<void>()
  f.update({ recentModels: [{ provider: 'remote', model: 'old-recent' }] })
  f.mutate.mockImplementationOnce(async () => {
    await receipt.promise
    f.update(DEFAULT_MODEL_PREFERENCES)
    return true
  })
  fireEvent.click(screen.getByRole('button', { name: 'settings.reset' }))
  pinModel()
  await act(async () => receipt.resolve())
  f.update({ recentModels: [{ provider: 'remote', model: 'new-recent' }] })

  expect(screen.queryByRole('alert')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'settings.save' }))
  expect(f.mutate).toHaveBeenNthCalledWith(2, [
    { op: 'set', path: ['pinnedModels'], value: [{ provider: 'local', model: 'new-model' }] },
  ], 4)
})
