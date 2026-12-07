import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { LocalGrowthSummary } from '../src/client/LocalGrowthSummary.tsx'
import { localGrowthCopy } from '../src/client/locales.ts'

const skillGrowthPath = '/api/dsh-task-board/v3/skill-releases?growth=1'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function openSummary(locale: 'en' | 'zh' = 'en') {
  const copy = localGrowthCopy[locale]
  render(<LocalGrowthSummary t={key => copy[key]} />)
  fireEvent.click(screen.getByText(copy.dockGrowthTitle, { selector: 'summary' }))
}

function skillResponse(payload: unknown) {
  vi.stubGlobal('fetch', async (path: string) => path === skillGrowthPath
    ? Response.json(payload)
    : new Response(null, { status: 404 }))
}

it('shows current skill releases and verified reviews separately from recovery history', async () => {
  skillResponse({
    current: [
      { name: 'release-notes', version: 4, status: 'stable', accepted: 2, needsWork: 0, calls: 98 },
      { name: 'audit-source', version: 1, status: 'trial' },
    ],
    recovery: [
      { name: 'audit-source', fromVersion: 2, toVersion: 1, occurredAt: Date.UTC(2026, 11, 7, 9, 5) },
      { name: 'issue-triage', fromVersion: 3, toVersion: null, occurredAt: Date.UTC(2026, 11, 7, 8, 3) },
    ],
  })

  openSummary()
  const skills = within(await screen.findByRole('region', { name: 'Skill activity' }))
  const active = within(skills.getByText('Stable v4').closest('li')!)
  expect(active.getByText('release-notes')).toBeTruthy()
  expect(active.getByText('Accepted reviews').nextElementSibling?.textContent).toBe('2')
  expect(active.getByText('Reviews needing revision').nextElementSibling?.textContent).toBe('0')
  expect(skills.queryByText('98')).toBeNull()
  const trial = within(skills.getByText('In trial v1').closest('li')!)
  expect(trial.getByText('audit-source')).toBeTruthy()
  expect(trial.queryByText('Accepted reviews')).toBeNull()

  const history = within(skills.getByRole('region', { name: 'Recent recoveries and pauses' }))
  const restored = within(history.getByText('Restored v1 from v2').closest('li')!)
  expect(restored.getByText('audit-source')).toBeTruthy()
  expect(restored.getByText(/\d/u, { selector: 'time' }).getAttribute('datetime')).toBe('2026-12-07T09:05:00.000Z')
  const paused = within(history.getByText('Paused v3').closest('li')!)
  expect(paused.getByText('issue-triage')).toBeTruthy()
  expect(paused.getByText(/\d/u, { selector: 'time' }).getAttribute('datetime')).toBe('2026-12-07T08:03:00.000Z')
})

it('omits invalid skill rows and renders valid rows with Chinese copy', async () => {
  skillResponse({
    current: [
      { name: 'invalid/name', version: 1, status: 'trial' },
      { name: 'invalid-status', version: 1, status: 'paused' },
      { name: 'invalid-count', version: 1, status: 'trial', accepted: -1 },
      { name: 'plan-check', version: 2, status: 'trial', accepted: 1, needsWork: 1 },
    ],
    recovery: [
      { name: 'invalid-time', fromVersion: 2, toVersion: 1, occurredAt: Number.MAX_SAFE_INTEGER },
      { name: 'invalid-version', fromVersion: 0, toVersion: null, occurredAt: Date.UTC(2026, 11, 7) },
    ],
  })

  openSummary('zh')
  const skills = within(await screen.findByRole('region', { name: '技能动态' }))
  expect(skills.getByText('plan-check')).toBeTruthy()
  expect(skills.getByText('试用中 v2')).toBeTruthy()
  expect(skills.getByText('验收通过').nextElementSibling?.textContent).toBe('1')
  expect(skills.queryByText(/^invalid/u)).toBeNull()
  expect(skills.queryByRole('region', { name: '近期恢复与暂停' })).toBeNull()
})

it('clears skill activity on an empty refresh and ignores an earlier response after refresh', async () => {
  let finishStaleRead!: (response: Response) => void
  const stale = new Promise<Response>(resolve => { finishStaleRead = resolve })
  const signals: AbortSignal[] = []
  vi.stubGlobal('fetch', async (path: string, { signal }: RequestInit) => {
    if (path !== skillGrowthPath) return new Response(null, { status: 404 })
    signals.push(signal!)
    if (signals.length === 1) return stale
    return Response.json({ current: signals.length === 2 ? [{ name: 'fresh', version: 1, status: 'trial' }] : [], recovery: [] })
  })

  openSummary()
  const refresh = await screen.findByRole('button', { name: 'Refresh growth summary' })
  fireEvent.click(refresh)
  expect(await screen.findByText('fresh')).toBeTruthy()
  expect(signals[0]?.aborted).toBe(true)
  await act(async () => {
    finishStaleRead(Response.json({ current: [{ name: 'stale', version: 1, status: 'trial' }], recovery: [] }))
    await stale
  })
  expect(screen.queryByText('stale')).toBeNull()
  expect(screen.getByText('fresh')).toBeTruthy()
  await act(async () => { fireEvent.click(refresh) })
  expect(screen.queryByRole('region', { name: 'Skill activity' })).toBeNull()
})
