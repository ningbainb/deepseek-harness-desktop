import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { PersonalPromptCard, type PersonalPromptCardProps } from '../../dsh-personal-prompt/src/client/PersonalPromptCard.tsx'
import { en } from '../../dsh-personal-prompt/src/client/locales.ts'
import type { PersonalPromptConfig } from '../../dsh-personal-prompt/src/core/config.ts'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

function settingsValue(content: string): PersonalPromptConfig {
  return { version: 1, enabled: true, profiles: [
    { id: 'fixture-preference', name: 'Preference', content, enabled: true, scope: 'global', updatedAt: 1 },
  ] }
}

it('keeps a stale preference draft from overwriting a newer revision and saves after reloading', async () => {
  const initial = settingsValue('Original preference')
  const newer = settingsValue('Preference saved in another window')
  let snapshot = { value: initial, revision: 7, writable: true }
  const subscribers = new Set<() => void>()
  const mutate = vi.fn(async (_ops: unknown, expectedRevision: number) => expectedRevision === snapshot.revision)
  const props = {
    config: initial,
    t: (key: keyof typeof en) => en[key],
    settingsScope: {
      getSnapshot: () => snapshot,
      subscribe(listener: () => void) { subscribers.add(listener); return () => subscribers.delete(listener) },
      mutate,
    },
  } as unknown as PersonalPromptCardProps
  render(<PersonalPromptCard {...props} />)
  const content = screen.getByPlaceholderText(en['settings.contentPlaceholder']) as HTMLTextAreaElement
  const save = screen.getByRole('button', { name: en['settings.save'] }) as HTMLButtonElement

  fireEvent.change(content, { target: { value: 'Unsaved local wording' } })
  expect(save.disabled).toBe(false)
  act(() => {
    snapshot = { value: newer, revision: 8, writable: true }
    for (const subscriber of subscribers) subscriber()
  })
  expect(screen.getByRole('alert').textContent).toBe(en['settings.conflict'])
  expect(content.value).toBe('Unsaved local wording')
  expect(save.disabled).toBe(true)
  fireEvent.click(save)
  expect(mutate).not.toHaveBeenCalled()

  vi.spyOn(window, 'confirm').mockReturnValue(true)
  fireEvent.click(screen.getByRole('button', { name: en['settings.reload'] }))
  expect(content.value).toBe(newer.profiles[0]?.content)
  fireEvent.change(content, { target: { value: 'Edit based on the latest preference' } })
  fireEvent.click(save)
  await waitFor(() => expect(mutate).toHaveBeenCalledTimes(1))
  expect(mutate).toHaveBeenCalledWith(expect.any(Array), 8)
})
