// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { SkillCandidateEvaluation } from '../src/client/board/SkillCandidateEvaluation.tsx'
import type { SkillCandidate } from '../src/core/skill-candidates.ts'

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let root: Root | undefined
afterEach(async () => {
  await act(async () => { root?.unmount() })
  root = undefined
  document.body.replaceChildren()
  document.documentElement.lang = ''
  vi.unstubAllGlobals()
})

it.each([
  ['zh', '评测请求剩余 1 / 48 次', '此评测需要 2 次请求，当前剩余 1 次。'],
  ['en', '1 of 48 evaluation requests available', 'This evaluation needs 2 requests. You have 1 available.'],
])('shows the owner allowance and budget denial in %s', async (language, available, denied) => {
  document.documentElement.lang = language
  const budget = { limit: 48, remaining: 1, windowMs: 86_400_000 }
  vi.stubGlobal('fetch', async (url: string, options?: RequestInit) => {
    if (options?.method === 'POST') {
      return Response.json({ code: 'skill-evaluation-budget-exhausted', budget: { ...budget, requested: 2 } }, { status: 429 })
    }
    if (url.endsWith('catalog=providers')) return Response.json({ providers: ['provider'] })
    if (url.endsWith('provider=provider')) return Response.json({ models: ['model'] })
    return Response.json({ reports: [], hasMore: false, budget })
  })
  const candidate: SkillCandidate = { taskId: 'task', name: 'check-totals', version: 1, latestVersion: 1, createdAt: 1,
    description: 'Check totals', reason: 'Use a known check', digest: 'a'.repeat(64), sourceCount: 0,
    manifest: 'Check the totals.', body: 'Check the totals.', sources: [] }
  const onEvaluated = vi.fn()
  root = createRoot(document.body.appendChild(document.createElement('div')))
  await act(async () => { root!.render(<SkillCandidateEvaluation candidate={candidate} onEvaluated={onEvaluated} />) })
  const select = async (position: number, value: string) => {
    const control = document.querySelectorAll('select')[position]!
    await act(async () => {
      control.value = value
      control.dispatchEvent(new Event('change', { bubbles: true }))
    })
  }
  await select(0, 'provider')
  await select(1, 'model')
  await act(async () => {
    const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
    for (const control of document.querySelectorAll('textarea')) {
      setValue.call(control, 'Check the expected total.')
      control.dispatchEvent(new Event('input', { bubbles: true }))
    }
  })
  await act(async () => { document.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click() })
  await act(async () => { document.querySelector<HTMLButtonElement>('button[type="submit"]')!.click() })
  expect(document.body.textContent).toContain(available)
  expect(document.querySelector('[role="alert"]')?.textContent).toBe(denied)
  expect(onEvaluated).not.toHaveBeenCalled()
})

const comparisonCandidate: SkillCandidate = { taskId: 'task', name: 'check-totals', version: 3, latestVersion: 3, createdAt: 1,
  description: 'Check totals', reason: 'Use a known check', digest: 'a'.repeat(64), sourceCount: 0,
  manifest: 'Check the totals.', body: 'Check the totals.', sources: [] }

function action(label: string): HTMLButtonElement {
  const button = Array.from(document.querySelectorAll('button')).find(control => control.textContent === label)
  if (!button) throw new Error(`Missing button: ${label}`)
  return button
}

async function fillCases(values: string[]): Promise<void> {
  await act(async () => {
    const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
    document.querySelectorAll('textarea').forEach((control, index) => {
      setValue.call(control, values[index])
      control.dispatchEvent(new Event('input', { bubbles: true }))
    })
  })
}

it('can freeze cases without a configured provider after the owner approves', async () => {
  document.documentElement.lang = 'en'
  const candidate = { ...comparisonCandidate, version: 1, digest: 'b'.repeat(64) }
  const holdout = { baselineVersion: candidate.version, baselineDigest: candidate.digest, frozenAfterVersion: 3, frozenAt: 100, caseCount: 1 }
  const posts: unknown[] = []
  vi.stubGlobal('fetch', async (url: string, options?: RequestInit) => {
    if (options?.method === 'POST') {
      posts.push(JSON.parse(String(options.body)))
      return Response.json({ holdout })
    }
    if (url.endsWith('catalog=providers')) return Response.json({ code: 'skill-evaluation-unavailable' }, { status: 503 })
    return Response.json({ reports: [], hasMore: false, ...(posts.length === 1 ? { holdout } : {}) })
  })
  const onEvaluated = vi.fn()
  root = createRoot(document.body.appendChild(document.createElement('div')))
  await act(async () => { root!.render(<SkillCandidateEvaluation candidate={candidate} onEvaluated={onEvaluated} />) })
  await act(async () => { action('Freeze cases for a later version').click() })
  await fillCases(['Use row A', 'Private reference A'])
  expect(action('Freeze this suite').disabled).toBe(true)
  await act(async () => { document.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click() })
  await act(async () => { action('Freeze this suite').click() })
  expect(posts).toEqual([{ kind: 'freeze-holdout', name: candidate.name, baselineVersion: candidate.version,
    baselineDigest: candidate.digest, cases: [{ input: 'Use row A', expected: 'Private reference A' }], approved: true }])
  expect(document.body.textContent).toContain('Eligible comparisons start after v3')
  expect(document.querySelector('textarea')).toBeNull()
  expect(onEvaluated).not.toHaveBeenCalled()
})

it('lets a later candidate select an older frozen baseline and requires the original case count', async () => {
  document.documentElement.lang = 'en'
  const eligibleHoldouts = [{ baselineVersion: 1, baselineDigest: 'b'.repeat(64), frozenAfterVersion: 2, frozenAt: 100, caseCount: 2 }]
  const posts: unknown[] = []
  vi.stubGlobal('fetch', async (url: string, options?: RequestInit) => {
    if (options?.method === 'POST') {
      posts.push(JSON.parse(String(options.body)))
      return Response.json({ code: 'skill-evaluation-holdout-conflict' }, { status: 409 })
    }
    if (url.endsWith('catalog=providers')) return Response.json({ providers: ['provider'] })
    if (url.endsWith('provider=provider')) return Response.json({ models: ['model'] })
    return Response.json({ reports: [], hasMore: false, eligibleHoldouts })
  })
  root = createRoot(document.body.appendChild(document.createElement('div')))
  await act(async () => { root!.render(<SkillCandidateEvaluation candidate={comparisonCandidate} onEvaluated={() => {}} />) })
  const choose = async (index: number, value: string) => {
    await act(async () => {
      const select = document.querySelectorAll('select')[index]!
      select.value = value
      select.dispatchEvent(new Event('change', { bubbles: true }))
    })
  }
  await choose(0, 'provider')
  await choose(1, 'model')
  expect(Array.from(document.querySelectorAll('select')[2]!.options, option => option.value)).toContain('1')
  await choose(2, '1')
  await act(async () => { document.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click() })
  await fillCases(['Use row A', 'Private reference A'])
  expect(action('Start paired evaluation').disabled).toBe(true)
  await act(async () => { action('Add case').click() })
  await fillCases(['Use row A', 'Private reference A', 'Use row B', 'Private reference B'])
  await act(async () => { document.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')[1]!.click() })
  await act(async () => { action('Start paired evaluation').click() })
  expect(posts).toEqual([expect.objectContaining({ holdout: true, baselineVersion: 1, version: 3, approved: true,
    cases: [{ input: 'Use row A', expected: 'Private reference A' }, { input: 'Use row B', expected: 'Private reference B' }],
  })])
  expect(document.querySelector('[role="alert"]')?.textContent).toContain('the original cases')
})
