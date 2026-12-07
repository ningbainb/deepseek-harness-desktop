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
