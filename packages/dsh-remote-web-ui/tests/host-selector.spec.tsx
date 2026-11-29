// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { DshHostCatalog, DshHostSummary } from '../src/hosts/contract.ts'
import { DshHostSelector } from '../src/client/DshHostSelector.tsx'
import { en } from '../src/client/locales.ts'
import type { TranslateNS } from '../src/client/slot-contracts.ts'

const t: TranslateNS<'remote'> = (key, values) => en[key].replace(/{(\w+)}/g, (_, name) => String(values?.[name] ?? ''))
const local: DshHostSummary = {
  id: 'local', name: 'Laptop', kind: 'local', state: 'running', connection: 'connected',
  platform: 'win32', version: '5.7.0', trust: 'local-process', capabilities: [],
}
const office: DshHostSummary = {
  id: 'remote-office', name: 'Office', kind: 'remote', state: 'unknown', connection: 'transport-unavailable',
  endpoint: 'https://office.example', trust: 'unverified', capabilities: [],
}
const catalog = (...hosts: DshHostSummary[]): DshHostCatalog => ({ currentHostId: local.id, hosts })

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

it('keeps the icon-only header action named and returns focus to it after Escape', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json(catalog(local))))
  render(<DshHostSelector t={t} />)
  const trigger = screen.getByRole('button', { name: 'DSH hosts' })
  expect(trigger.textContent).toBe('')
  trigger.focus()
  fireEvent.click(trigger)
  const panel = within(screen.getByRole('dialog', { name: 'Manage DSH hosts' }))
  await panel.findByText('Current host')
  expect(panel.getByText('Windows · Runtime 5.7.0')).toBeTruthy()
  expect(trigger.getAttribute('aria-expanded')).toBe('true')
  fireEvent.keyDown(document, { key: 'Escape' })
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(document.activeElement).toBe(trigger)
  expect(trigger.getAttribute('aria-expanded')).toBe('false')
})

it('requires confirmation to remove a bookmark and keeps failed changes visible', async () => {
  const fetch = vi.fn()
    .mockResolvedValueOnce(Response.json(catalog(local, office)))
    .mockResolvedValueOnce(Response.json({ code: 'unavailable' }, { status: 503 }))
    .mockResolvedValueOnce(Response.json(catalog(local)))
  vi.stubGlobal('fetch', fetch)
  render(<DshHostSelector t={t} showLabel />)
  const trigger = screen.getByRole('button', { name: 'DSH hosts' })
  expect(trigger.textContent).toBe('DSH hosts')
  fireEvent.click(trigger)
  const panel = within(screen.getByRole('dialog', { name: 'Manage DSH hosts' }))
  fireEvent.click(await panel.findByRole('button', { name: 'Remove Office' }))
  expect(fetch).toHaveBeenCalledTimes(1)
  const confirm = panel.getByRole('button', { name: 'Confirm removal of Office' })
  fireEvent.click(confirm)
  expect((await panel.findByRole('alert')).textContent).toBe(en['host.error.unavailable'])
  expect(panel.getByText('Office')).toBeTruthy()
  fireEvent.click(confirm)
  await waitFor(() => expect(panel.queryByText('Office')).toBeNull())
  expect(panel.queryByRole('alert')).toBeNull()
  expect(document.activeElement?.textContent).toBe('Register a remote host')
})
